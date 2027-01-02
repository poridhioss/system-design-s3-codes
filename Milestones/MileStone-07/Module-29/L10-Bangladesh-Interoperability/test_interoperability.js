import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { app } from './server.js'
import { pool, setup, transaction } from './db.js'
import { command, fresh, drain, tick, late } from './scenarios.js'
import { view } from './evidence.js'
import { post } from './ledger.js'
import { reverse, admit } from './issuer.js'
import { receive } from './acquirer.js'
import { verify } from './allocation.js'
import { next } from './inquiry.js'
import { compare } from './settlement.js'

const send = (a, action, options = {}, hooks) =>
  command(a, { key: randomUUID(), action, ...options }, hooks)
const pay = async (options = {}) => {
  const a = await fresh(options)
  await send(a, 'pay')
  return a
}
const balances = async (a) => (await view(a, 'payer')).balance
const issuer = (a) => view(a, 'issuer')
const shop = (a) => view(a, 'merchant')
const vote = (a, choice, evidence) => send(a, 'decide', { choice, evidence })
const facts = (v) => v.trace.map((t) => [t.source, t.fact, t.details])
const count = async (a, table) =>
  (await pool.query('SELECT count(*)::int n FROM ' + table + ' WHERE run=$1', [a.run])).rows[0].n
const bind = { bill: 'B2', reference: 'C1' }

function barrier() {
  const ids = new Set()
  let release
  const wait = new Promise((resolve) => {
    release = resolve
  })
  return async (pid) => {
    ids.add(pid)
    if (ids.size === 2) release()
    await wait
  }
}
before(setup, { timeout: 30000 })
after(() => pool.end(), { timeout: 10000 })

describe('Independent commits and status inquiry', { timeout: 90000 }, () => {
  for (const [fault, outcome, attempts, credits] of [
    ['normal', 'success', 0, 1],
    ['alert', 'success', 0, 1],
    ['lost', 'success', 1, 1],
    ['second', 'success', 2, 1],
    ['failure', 'failed', 1, 0],
    ['silent-credit', 'indeterminate', 2, 1],
    ['silent-empty', 'indeterminate', 2, 0]
  ]) {
    it(fault + ' produces the expected local evidence', async () => {
      const a = await pay({ fault })
      const v = await issuer(a)
      assert.equal(v.payments[0].outcome, outcome)
      assert.deepEqual(
        v.trace.filter((t) => t.fact === 'TSI').map((t) => t.details.attempt),
        [1, 2].slice(0, attempts)
      )
      assert.equal(v.trace.filter((t) => t.details.code === '85').length, attempts ? 1 : 0)
      assert.equal((await shop(a)).credits.length, credits)
      assert.equal(await balances(a), outcome === 'failed' ? 100000 : 88000)
      assert.equal(await count(a, 'i29_receiver.journal'), credits)
      assert.equal(await count(a, 'i29_sender.journal'), outcome === 'failed' ? 2 : 1)
    })
  }

  it('delayed notification leaves history intact and cannot duplicate a credit', async () => {
    const a = await pay({ fault: 'alert' })
    assert.equal((await shop(a)).trace.length, 1)
    await send(a, 'notify')
    await send(a, 'notify')
    const s = await shop(a)
    assert.equal(s.credits.length, 1)
    assert.equal(s.trace.length, 2)
    assert.equal(s.trace[0].occurred.getTime(), s.trace[1].occurred.getTime())
  })

  it('same institution bypasses the simulated switch', async () => {
    const a = await pay({ destination: 'same' })
    assert.equal(await count(a, 'i29_network.routes'), 0)
    assert.equal((await shop(a)).credits.length, 1)
  })
  it('hidden outcomes produce identical issuer facts', async () => {
    const a = await pay({ fault: 'silent-empty' }),
      b = await pay({ fault: 'silent-credit' })
    assert.deepEqual(facts(await issuer(a)), facts(await issuer(b)))
    assert.notEqual(await count(a, 'i29_receiver.journal'), await count(b, 'i29_receiver.journal'))
    await assert.rejects(() => transaction((c) => reverse(c, a.run, 'P1')), /confirmed/)
    await assert.rejects(() => vote(b, 'failed', 'silence'))
    await vote(b, 'unknown', 'silence')
    assert.equal((await view(b, 'audit')).journal.length, 2)
  })
  it('blind challenge blocks side channels until an evidence-backed decision', async () => {
    const a = await pay({ fault: 'blind' })
    for (const role of ['merchant', 'acquirer', 'switch', 'audit'])
      await assert.rejects(() => view(a, role), { status: 403 })
    await assert.rejects(() => send(a, 'allocate', bind), { status: 403 })
    await assert.rejects(() => vote(a, 'unknown', 'debit'))
    await vote(a, 'unknown', 'silence')
    assert.ok(await shop(a))
  })
  it('missing status fields never imply failure', () => {
    assert.throws(() => next({}), /Incomplete/)
  })
  it('late duplicate and conflict preserve the original outcome', async () => {
    const a = await pay()
    assert.equal(await late(a, 'success'), 'duplicate')
    assert.equal(await late(a, 'failed'), 'review')
    assert.equal((await issuer(a)).payments[0].review, true)
    assert.equal(await balances(a), 88000)
  })
  it('two reversal workers and a durable retry restore only one debit', async () => {
    const a = await fresh({ fault: 'failure' })
    await send(a, 'pay', {}, { pause: true })
    for (let i = 0; i < 10; i++) if ((await tick(a)) === 'answer1') break
    await assert.rejects(() => vote(a, 'failed', 'reversal'), /journal/)
    assert.equal(await balances(a), 88000)
    const ready = barrier()
    const worker = () =>
      transaction(async (c) => {
        await ready(c.processID)
        return reverse(c, a.run, 'P1')
      })
    assert.deepEqual((await Promise.all([worker(), worker()])).sort(), [false, true])
    await drain(a)
    assert.equal(await balances(a), 100000)
    assert.equal(await count(a, 'i29_sender.journal'), 2)
  })
  it('interrupted receiver transaction rolls back both posting and next obligation', async () => {
    const a = await fresh()
    await send(a, 'pay', {}, { pause: true })
    assert.equal(await tick(a), 'route')
    await assert.rejects(
      () =>
        tick(a, {
          beforeCommit() {
            throw Error('abort')
          }
        }),
      /abort/
    )
    assert.equal(await count(a, 'i29_receiver.journal'), 0)
    assert.equal((await issuer(a)).payments[0].outcome, 'pending')
    await send(a, 'resume')
    assert.equal((await shop(a)).credits.length, 1)
  })
  it('fresh process resumes after a committed credit and lost response', async () => {
    const a = await fresh({ fault: 'lost' })
    await send(a, 'pay', {}, { pause: true })
    await tick(a)
    assert.equal(await tick(a), 'receive')
    assert.equal(await count(a, 'i29_receiver.journal'), 1)
    assert.equal((await shop(a)).credits.length, 0)
    const proc = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import {drain} from './scenarios.js';import {pool} from './db.js';await drain(JSON.parse(process.env.RUN));await pool.end()"
      ],
      { env: { ...process.env, RUN: JSON.stringify(a) }, cwd: new URL('.', import.meta.url) }
    )
    assert.equal((await once(proc, 'exit'))[0], 0)
    assert.equal((await issuer(a)).payments[0].outcome, 'success')
    assert.equal(await count(a, 'i29_receiver.journal'), 1)
  })
})

describe('Correlation, posting and concurrency', { timeout: 90000 }, () => {
  it('concurrent retries replay a durable command and reject changed terms', async () => {
    const a = await fresh()
    const b = { key: 'once', action: 'pay' }
    const results = await Promise.all([command(a, b), command(a, b)])
    assert.deepEqual(results[0], results[1])
    await assert.rejects(() => command(a, { ...b, action: 'resume' }), /conflict/)
    assert.equal((await send(a, 'pay')).status, 'duplicate')
    assert.equal(await balances(a), 88000)
    assert.equal(await count(a, 'i29_receiver.journal'), 1)
  })
  it('receiver replay rejects conflicting terms and leaves the first posting', async () => {
    const a = await pay()
    const { terms } = (
      await pool.query('SELECT terms FROM i29_receiver.results WHERE run=$1', [a.run])
    ).rows[0]
    const repeat = (data) =>
      transaction((c) =>
        receive(c, { run: a.run, payment: 'P1', data }, { kind: 'qr', fault: 'normal' })
      )
    await repeat(terms)
    await assert.rejects(() => repeat({ ...terms, amount: 1 }), /conflict/)
    assert.equal(await count(a, 'i29_receiver.journal'), 1)
  })
  it('issuer marks changed original terms for review', async () => {
    const a = await pay()
    assert.equal(
      (await transaction((c) => admit(c, a.run, 'P1', { amount: 999, kind: 'qr' }))).status,
      'review'
    )
    assert.equal((await issuer(a)).payments[0].review, true)
  })
  it('insufficient balance leaves no partial second journal', async () => {
    const a = await pay({ amount: 60000 })
    await assert.rejects(() => send(a, 'second'), /Insufficient/)
    assert.equal(await balances(a), 40000)
    assert.equal(await count(a, 'i29_sender.payments'), 1)
  })
  it('posting guard rejects fractional poisha and conflicting journal replay', async () => {
    const a = await pay()
    for (const amount of [0.5, 1])
      await assert.rejects(() =>
        transaction((c) => post(c, a.run, 'P1', 'debit', 'wallet', 'outgoing', amount))
      )
    assert.equal(await balances(a), 88000)
  })
  for (const qr of ['static', 'dynamic'])
    it(qr + ' amount alone leaves both bills possible', async () => {
      const a = await pay({ qr })
      assert.equal((await shop(a)).bills.length, 2)
      assert.equal((await send(a, 'allocate', bind)).status, 'unassigned')
    })
  it('only a verified merchant, currency, amount and binding match', () => {
    const bill = { binding: 'K', currency: 'BDT', merchant: 'M10', amount: 12000 }
    const terms = { binding: 'K', currency: 'BDT', recipient: 'M10', amount: 12000 }
    for (const k of Object.keys(terms))
      assert.equal(verify(bill, { ...terms, [k]: 'wrong' }), 'review')
    assert.equal(verify(bill, null), 'unknown')
    assert.equal(verify(bill, terms), 'matched')
  })
  it('two cashier connections race for one bill and one credit', async () => {
    const a = await pay({ qr: 'bound' })
    assert.equal((await send(a, 'allocate', { ...bind, bill: 'B1' })).status, 'review')
    const ready = barrier()
    const worker = () => send(a, 'allocate', bind, { ready })
    const results = await Promise.all([worker(), worker()])
    assert.deepEqual(results.map((x) => x.status).sort(), ['allocated', 'already allocated'])
    assert.equal(await count(a, 'i29_shop.allocations'), 1)
    assert.equal((await shop(a)).bills[1].reference, 'C1')
  })
  it('failed allocation rolls back and fresh credit survives reuse of the bill', async () => {
    const a = await pay({ qr: 'bound' })
    await assert.rejects(() =>
      send(a, 'allocate', bind, {
        beforeCommit() {
          throw Error('stop')
        }
      })
    )
    assert.equal(await count(a, 'i29_shop.allocations'), 0)
    await send(a, 'allocate', bind)
    await send(a, 'second')
    assert.equal((await send(a, 'allocate', { ...bind, reference: 'C2' })).status, 'review')
    assert.equal((await shop(a)).credits.length, 2)
    assert.equal(await balances(a), 76000)
  })
})

describe('Recipient, dispute and settlement', { timeout: 60000 }, () => {
  it('wrong merchant and unsupported destination stop before debit', async () => {
    for (const cfg of [{ fault: 'mismatch' }, { kind: 'transfer', destination: 'unavailable' }]) {
      const a = await pay(cfg)
      assert.equal(await balances(a), 100000)
      assert.equal(await count(a, 'i29_sender.journal'), 0)
    }
  })
  it('separate fee and wrong destination report leave the original transfer posted', async () => {
    const a = await pay({ kind: 'transfer', fault: 'mistake' })
    const p = await view(a, 'payer')
    assert.equal(p.trace[0].details.fee, 425)
    assert.equal(p.balance, 49575)
    assert.equal(
      (await send(a, 'report', { reason: 'mistake' })).action,
      'contact receiving institution'
    )
    assert.equal(await balances(a), 49575)
    assert.equal((await view(a, 'acquirer')).trace[0].details.amount, 50000)
    await assert.rejects(() => send(a, 'report', { reason: 'silent' }))
  })
  it('normal beneficiary and suspect QR have different reporting paths', async () => {
    const a = await pay({ kind: 'transfer' })
    assert.equal((await view(a, 'payer')).trace[0].details.recipient, 'account-27')
    await assert.rejects(() => send(a, 'report', { reason: 'substitution' }))
    const b = await pay()
    await send(b, 'report', { reason: 'substitution' })
    assert.equal(await balances(b), 88000)
  })
  it('customer dispute triggers chargeback with no automatic refund', async () => {
    const a = await pay({ fault: 'silent-empty' })
    assert.equal((await issuer(a)).cases.length, 0)
    const result = await send(a, 'report', { reason: 'silent' })
    assert.equal(result.action, 'issuer chargeback')
    assert.equal(await balances(a), 88000)
    await assert.rejects(() => send(a, 'report', { reason: 'silent' }))
  })
  it('a merchant refund request blocks new allocation and leaves the payer balance unchanged', async () => {
    const a = await pay({ qr: 'bound' })
    const request = await send(a, 'refund')
    assert.equal(request.reference, 'C1')
    assert.equal(request.status, 'requested')
    await send(a, 'refund')
    assert.equal(await count(a, 'i29_shop.refunds'), 1)
    assert.equal((await send(a, 'allocate', bind)).status, 'review')
    assert.equal(await balances(a), 88000)
    const failed = await pay({ fault: 'failure' })
    await assert.rejects(() => send(failed, 'refund'), /credit/)
  })
  it('matching net cannot clear mismatched lines', async () => {
    assert.equal(compare(false).net, 25000)
    const a = await fresh()
    const r = await send(a, 'calculate', { altered: true })
    assert.deepEqual(r.differences, [1, 2])
    assert.equal(r.gross, 155000)
    assert.equal(r.net, r.expectedNet)
    await assert.rejects(() => send(a, 'submit'))
  })
  it('computed, submitted and posted are separate observations', async () => {
    const a = await fresh()
    await send(a, 'calculate', { altered: false })
    await assert.rejects(() => send(a, 'settle'))
    await send(a, 'submit')
    await send(a, 'settle')
    assert.deepEqual(
      (await view(a, 'settlement')).trace.map((x) => x.fact),
      ['calculated', 'submitted', 'settled']
    )
  })
})

describe('HTTP access and reset', { timeout: 60000 }, () => {
  let server, base
  before(async () => {
    server = app().listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = 'http://127.0.0.1:' + server.address().port
  })
  after(() => new Promise((resolve) => server.close(resolve)))

  async function call(path, auth, body, role, status = 200) {
    const headers = { 'content-type': 'application/json' }
    if (auth) headers.authorization = 'Bearer ' + auth.secret
    if (role) headers['x-lab-role'] = role
    const res = await fetch(base + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await res.json()
    assert.equal(res.status, status, JSON.stringify(data.error))
    return data
  }
  it('blocks unknown runs, mismatched secrets, restricted roles and premature audit', async () => {
    assert.ok((await call('/health')).ready)
    const a = await call('/runs', null, { qr: 'bound', fault: 'lost' })
    const path = '/runs/' + a.run
    await call(path + '/audit', a, null, null, 403)
    await call(path + '/views/issuer', { secret: randomUUID() }, null, null, 404)
    await call(path + '/views/config', a, null, null, 404)
    await call(path + '/views/audit', a, null, null, 404)
    await call(path + '/actions', a, { key: 'a', action: 'pay' }, 'merchant', 403)
    await call(path + '/actions', a, { key: 'a', action: 'pay' }, 'payer')
    const m = await call(path + '/views/merchant', a)
    assert.equal(m.credits[0].bound_bill, 'B2')
    assert.doesNotMatch(JSON.stringify(m), /secret|binding|rrn|stan|TSI|balance|fault|config/)
    await call(
      path + '/actions',
      a,
      { key: 'b', action: 'decide', choice: 'success', evidence: 'confirmation' },
      'issuer'
    )
    const audit = await call(path + '/audit', a)
    assert.ok(audit.trace.length > m.trace.length)
    assert.equal(audit.journal.length, 2)
    assert.equal(
      audit.jobs.every((j) => j.done),
      true
    )
    assert.doesNotMatch(JSON.stringify(audit), /secret|binding/)
  })
  it('rejects unrecognized fields, invalid combinations, oversize input and malformed types', async () => {
    for (const options of [
      { amount: 0 },
      { amount: 1.2 },
      { fault: 'lost', destination: 'same' },
      { amount: 12000, kind: 'transfer' },
      { fault: 'mistake' },
      { qr: 'unknown' },
      { privileged: true }
    ])
      await call('/runs', null, options, null, 400)
    await call('/runs', null, { extra: 'x'.repeat(2049) }, null, 413)
    const a = await fresh()
    const path = '/runs/' + a.run + '/actions'
    await call(path, a, { key: 'x', action: 'pay', outcome: 'success' }, 'payer', 400)
    await call(path, a, { key: 3, action: 'pay' }, 'payer', 400)
    await call(
      path,
      a,
      { key: 'x', action: 'allocate', bill: 'B2', reference: 'C3' },
      'merchant',
      400
    )
  })
  it('reset retires pending work, preserves evidence, replays the same response and restores the fixture', async () => {
    const a = await fresh({ qr: 'bound', amount: 13000 })
    await send(a, 'begin')
    const reset = { action: 'reset', key: 'new' }
    const b = await command(a, reset)
    assert.deepEqual(await command(a, reset), b)
    assert.notEqual(a.run, b.run)
    assert.equal((await issuer(a)).active, false)
    assert.equal(await balances(a), 87000)
    assert.equal(await tick(a), null)
    await assert.rejects(() => send(a, 'resume'), /Retired/)
    assert.equal(await balances(b), 100000)
    for (const t of ['jobs', 'i29_shop.allocations', 'i29_sender.cases'])
      assert.equal(await count(b, t), 0)
    await send(b, 'pay')
    assert.equal((await shop(b)).credits[0].bound_bill, 'B2')
    assert.equal(await balances(b), 87000)
  })
})
