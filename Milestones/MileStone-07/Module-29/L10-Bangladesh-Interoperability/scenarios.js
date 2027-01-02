import { randomUUID, randomInt } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Problem, transaction } from './db.js'
import { one, observe } from './ledger.js'
import { admit, reverse, decide } from './issuer.js'
import { route, relay } from './switch.js'
import { receive, history, answer, alert } from './acquirer.js'
import { respond } from './inquiry.js'
import { allocate } from './allocation.js'
import { report, instruction } from './transfer.js'
import { advanceCycle } from './settlement.js'

export function check(ok, message = 'Invalid input') {
  if (!ok) throw new Problem(message)
}
export function fields(body, keys) {
  check(
    body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      Object.keys(body).every((k) => keys.includes(k))
  )
}
export function config(options = {}) {
  fields(options, ['kind', 'destination', 'fault', 'qr', 'amount'])
  const {
    kind = 'qr',
    destination = 'external',
    fault = 'normal',
    qr = 'static',
    amount = 12000
  } = options
  check(
    ['qr', 'transfer'].includes(kind) && ['same', 'external', 'unavailable'].includes(destination)
  )
  check(
    Number.isInteger(amount) &&
      amount > 0 &&
      amount <= 100000 &&
      ['static', 'dynamic', 'bound'].includes(qr)
  )
  if (kind === 'transfer') {
    check(
      ['normal', 'mistake'].includes(fault) &&
        destination !== 'same' &&
        !('qr' in options || 'amount' in options)
    )
    return { kind, destination, fault, amount: 50000 }
  }
  check(
    [
      'normal',
      'alert',
      'lost',
      'second',
      'failure',
      'silent-credit',
      'silent-empty',
      'blind',
      'mismatch'
    ].includes(fault)
  )
  if (destination !== 'external') check(['normal', 'alert', 'mismatch'].includes(fault))
  return { kind, destination, fault, qr, amount }
}

async function seed(c, options) {
  const cfg = config(options)
  const run = randomUUID(),
    secret = randomUUID()
  cfg.blind = cfg.fault === 'blind'
  if (cfg.blind) cfg.fault = randomInt(2) ? 'silent-credit' : 'silent-empty'
  cfg.binding = cfg.qr === 'bound' ? randomUUID() : null
  await c.query('INSERT INTO runs(id,secret,config) VALUES($1,$2,$3)', [run, secret, cfg])
  await c.query('INSERT INTO i29_sender.wallet(run) VALUES($1)', [run])
  if (cfg.kind === 'qr')
    await c.query(
      `INSERT INTO i29_shop.bills VALUES
 ($1,'B1','M10',$2,'BDT',NULL),($1,'B2','M10',$2,'BDT',$3)`,
      [run, cfg.amount, cfg.binding]
    )
  const { binding, ...preview } = instruction(cfg, cfg.binding)
  await observe(c, run, 'payer', 'app', 'preview', {
    ...preview,
    kind: cfg.kind,
    destination: cfg.destination,
    qr: cfg.qr
  })
  return { run, secret }
}
export const fresh = (options = {}) => transaction((c) => seed(c, options))

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
export async function authorize(c, auth, lock = '') {
  const { run, secret } = auth
  const row =
    uuid.test(run) &&
    uuid.test(secret) &&
    (await one(c, 'SELECT config,decision,active FROM runs WHERE id=$1 AND secret=$2 ' + lock, [
      run,
      secret
    ]))
  if (!row) throw new Problem('Unknown run', 404)
  return row
}

const handlers = {
  route,
  receive,
  relay,
  history,
  reply: respond,
  ask1: answer,
  ask2: answer,
  answer1: respond,
  answer2: respond,
  reverse: (c, j) => reverse(c, j.run, j.payment)
}

// One durable simulator turn. Each transaction commits before the next participant runs.
export async function tick(auth, hooks = {}) {
  return transaction(async (c) => {
    const { config: cfg, active } = await authorize(c, auth, 'FOR SHARE')
    if (!active) return null
    const job = await one(
      c,
      'SELECT * FROM jobs WHERE run=$1 AND done IS NULL ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED',
      [auth.run]
    )
    if (!job) return null
    await handlers[job.step](c, job, cfg)
    await c.query('UPDATE jobs SET done=clock_timestamp() WHERE id=$1', [job.id])
    await hooks.beforeCommit?.(job)
    return job.step
  })
}
export async function drain(auth) {
  for (let i = 0; i < 32; i++) if (!(await tick(auth))) return
  throw new Error('Unexpected work cycle')
}

const actions = {
  begin: [],
  pay: [],
  resume: [],
  second: [],
  notify: [],
  refund: [],
  allocate: ['bill', 'reference'],
  report: ['reason'],
  decide: ['choice', 'evidence'],
  calculate: ['altered'],
  submit: [],
  settle: [],
  reset: ['options']
}
function validate(body) {
  check(typeof body?.action === 'string' && Object.hasOwn(actions, body.action))
  fields(body, ['key', 'action', ...actions[body.action]])
  check(typeof body.key === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(body.key))
  if (body.action === 'allocate')
    check(['B1', 'B2'].includes(body.bill) && ['C1', 'C2'].includes(body.reference))
  if (body.action === 'decide') {
    check(['success', 'failed', 'unknown'].includes(body.choice))
    check(['confirmation', 'reversal', 'silence', 'debit', 'alert'].includes(body.evidence))
  }
  if (body.action === 'calculate') check(typeof body.altered === 'boolean')
  if (body.action === 'report') check(['mistake', 'silent', 'substitution'].includes(body.reason))
  if (body.action === 'reset') config(body.options)
}

async function apply(c, auth, cfg, b, hooks) {
  const { run } = auth
  switch (b.action) {
    case 'begin':
    case 'pay':
      return admit(c, run, 'P1', cfg)
    case 'resume':
      return { status: 'resumed' }
    case 'second': {
      const original = await one(
        c,
        "SELECT outcome FROM i29_sender.payments WHERE run=$1 AND payment='P1'",
        [run]
      )
      if (cfg.kind !== 'qr' || original?.outcome !== 'success')
        throw new Problem('Original success required', 409)
      return admit(c, run, 'P2', cfg)
    }
    case 'refund': {
      if (cfg.kind !== 'qr' || cfg.destination !== 'external')
        throw new Problem('Off-us merchant credit required', 409)
      const credit = await one(
        c,
        "SELECT terms FROM i29_shop.credits WHERE run=$1 AND reference='C1' FOR UPDATE",
        [run]
      )
      if (!credit) throw new Problem('No verified merchant credit', 409)
      const request = {
        refund: 'F1',
        reference: 'C1',
        amount: credit.terms.amount,
        status: 'requested'
      }
      const saved = await c.query(
        "INSERT INTO i29_shop.refunds VALUES($1,'C1','F1',$2) ON CONFLICT DO NOTHING",
        [run, request.amount]
      )
      if (saved.rowCount) await observe(c, run, 'merchant', 'merchant', 'refund requested', request)
      return request
    }
    case 'allocate':
      return allocate(c, run, b.bill, b.reference, b.key, hooks)
    case 'report':
      return report(c, run, cfg, b.reason)
    case 'notify': {
      if (cfg.fault !== 'alert') throw new Problem('No held notification', 409)
      const record = await one(
        c,
        `SELECT occurred FROM observations WHERE run=$1 AND audience='merchant' AND fact='history credit' AND details->>'reference'='C1'`,
        [run]
      )
      if (!record) throw new Problem('No notification ready', 409)
      const marker = await c.query(
        "INSERT INTO jobs(run,payment,step,data,done) VALUES($1,'P1','notify','{}',now()) ON CONFLICT DO NOTHING",
        [run]
      )
      if (marker.rowCount) await alert(c, run, 'C1', record.occurred)
      return { status: 'delivered' }
    }
    case 'decide': {
      const p = await one(
        c,
        "SELECT outcome FROM i29_sender.payments WHERE run=$1 AND payment='P1'",
        [run]
      )
      const evidence = { indeterminate: 'silence', success: 'confirmation', failed: 'reversal' }[
        p?.outcome
      ]
      if (
        p?.outcome === 'failed' &&
        !(await one(
          c,
          "SELECT 1 FROM i29_sender.journal WHERE run=$1 AND payment='P1' AND effect='return'",
          [run]
        ))
      )
        throw new Problem('Check the reversal journal', 409)
      const correct =
        evidence &&
        b.evidence === evidence &&
        b.choice === (p.outcome === 'indeterminate' ? 'unknown' : p.outcome)
      if (!correct) throw new Problem('Recheck the issuer observations', 409)
      const decision = { choice: b.choice, evidence: b.evidence }
      await c.query('UPDATE runs SET decision=$2 WHERE id=$1', [run, decision])
      return decision
    }
    case 'reset': {
      const { kind, amount, destination, qr, fault, blind } = cfg
      const prior =
        kind === 'qr'
          ? { kind, amount, destination, qr, fault: blind ? 'blind' : fault }
          : { kind, destination, fault }
      const next = await seed(c, b.options ?? prior)
      await c.query('UPDATE runs SET active=false WHERE id=$1', [run])
      return next
    }
    default:
      return advanceCycle(c, run, b.action, b.altered)
  }
}

export async function command(auth, body, hooks = {}) {
  validate(body)
  const exclusive = ['decide', 'reset'].includes(body.action)
  const result = await transaction(async (c) => {
    const row = await authorize(c, auth, exclusive ? 'FOR UPDATE' : 'FOR SHARE')
    if (
      row.config.blind &&
      !row.decision &&
      !['pay', 'resume', 'decide', 'reset'].includes(body.action)
    )
      throw new Problem('Record an issuer decision first', 403)
    const args = [auth.run, body.key]
    const added = await c.query(
      'INSERT INTO commands(run,key,args) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [...args, body]
    )
    if (!added.rowCount) {
      const saved = await one(c, 'SELECT args,result FROM commands WHERE run=$1 AND key=$2', args)
      if (!isDeepStrictEqual(saved.args, body))
        throw new Problem('Command terms conflict. Review original.', 409)
      if (!row.active && body.action !== 'reset') throw new Problem('Retired run', 409)
      return saved.result
    }
    if (!row.active) throw new Problem('Retired run', 409)
    const output = await apply(c, auth, row.config, body, hooks)
    await c.query('UPDATE commands SET result=$3 WHERE run=$1 AND key=$2', [...args, output])
    return output
  })
  if (!hooks.pause && ['pay', 'resume', 'second'].includes(body.action)) await drain(auth)
  return result
}

// Internal fault probe. No participant endpoint accepts a fabricated outcome.
export const late = (auth, outcome) =>
  transaction(async (c) => {
    const row = await authorize(c, auth, 'FOR SHARE')
    check(row.active && ['success', 'failed'].includes(outcome))
    return decide(c, auth.run, 'P1', outcome, outcome === 'failed')
  })
