import { randomUUID } from 'node:crypto'
import { pool, transaction, Problem } from './db.js'
import { fund, openSession, advance } from './provider.js'
import { coordinator } from './connector.js'
import { verify } from './verification.js'

const connector = coordinator()
const terms = { merchant: 'BMT', id: 'M42', amount: 50000, currency: 'BDT', seat: '7A' }
const rank = ['unknown', 'created', 'processing', 'authorized', 'failed', 'captured']

async function lock(c, run) {
  const {
    rows: [order]
  } = await c.query('SELECT * FROM orders WHERE run=$1 FOR UPDATE', [run])
  if (!order) throw new Problem('Order not found', 404)
  return order
}

async function attempt(c, run, id) {
  const {
    rows: [a]
  } = await c.query('SELECT * FROM attempts WHERE run=$1 AND id=$2', [run, id])
  if (!a) throw new Problem('Attempt not found', 404)
  return a
}

export async function fresh(merchantLookup = true) {
  if (typeof merchantLookup !== 'boolean') throw new Problem('Choose lookup support')
  const run = randomUUID()
  await fund(run)
  await transaction(async (c) => {
    await c.query(
      `INSERT INTO orders(run,merchant,id,amount,currency,seat,merchant_lookup)
      VALUES($1,'BMT','M42',50000,'BDT','7A',$2)`,
      [run, merchantLookup]
    )
    await c.query("INSERT INTO attempts(run,id,request_key) VALUES($1,'P17','first')", [run])
  })
  return run
}

export async function admit(run, key, input = terms) {
  if (typeof key !== 'string' || !/^[\w-]{1,48}$/.test(key))
    throw new Problem('Invalid request key')
  if (
    !input ||
    Object.keys(input).length !== Object.keys(terms).length ||
    Object.keys(terms).some((k) => input[k] !== terms[k])
  )
    throw new Problem('Terms changed', 409)
  return transaction(async (c) => {
    const o = await lock(c, run)
    const {
      rows: [prior]
    } = await c.query('SELECT id FROM attempts WHERE run=$1 AND request_key=$2', [run, key])
    if (prior) return prior.id
    const {
      rows: [summary]
    } = await c.query(
      `SELECT count(*)::int AS n,bool_and(state='failed') AS safe
      FROM attempts WHERE run=$1`,
      [run]
    )
    if (o.review || o.state !== 'pending' || !o.eligible || !summary.safe)
      throw new Problem('Resolve earlier attempts first', 409)
    const id = 'P' + (17 + summary.n)
    await c.query('INSERT INTO attempts(run,id,request_key) VALUES($1,$2,$3)', [run, id, key])
    return id
  })
}

// Persist intent before openSession. A lost creation reply leaves provider_id absent.
export async function prepare(run, id, loseReply = false) {
  const admitted = await transaction(async (c) => {
    await lock(c, run)
    const current = await attempt(c, run, id)
    if (current.opening || current.provider_id) return current
    await c.query('UPDATE attempts SET opening=true WHERE run=$1 AND id=$2', [run, id])
    return current
  })
  if (admitted.opening || admitted.provider_id) return admitted.provider_id
  const ref = await openSession(run, id)
  if (loseReply) return null
  await transaction(async (c) => {
    await lock(c, run)
    await c.query(
      'UPDATE attempts SET provider_id=$3 WHERE run=$1 AND id=$2 AND provider_id IS NULL',
      [run, id, ref]
    )
  })
  return ref
}

export const histories = {
  before: 'created',
  transit: 'captured',
  after: 'captured',
  pending: 'processing',
  decline: 'failed',
  hold: 'authorized'
}

export async function submit(run, id, history, hooks = {}) {
  if (typeof history !== 'string' || !Object.hasOwn(histories, history))
    throw new Problem('Unknown history')
  const sent = await transaction(async (c) => {
    const o = await lock(c, run)
    const a = await attempt(c, run, id)
    if (a.submitted) return false
    if (!a.provider_id || o.review || o.state !== 'pending' || a.state === 'failed')
      throw new Problem('Cannot submit this attempt', 409)
    await c.query('UPDATE attempts SET submitted=true WHERE run=$1 AND id=$2', [run, id])
    return true
  })
  if (sent) {
    await hooks.beforeSend?.()
    if (history === 'before' || history === 'transit') await hooks.disconnect?.()
    if (history !== 'before') await advance(run, id, histories[history])
    // A revealed schedule must describe a completed simulation, never an intended outcome.
    await pool.query(
      `INSERT INTO scenarios
      SELECT $1,$2,$3,coalesce(max(seq),0) FROM observations WHERE run=$1 AND attempt=$2`,
      [run, id, history]
    )
    await hooks.afterProvider?.()
    if (history !== 'before' && history !== 'transit') await hooks.disconnect?.()
  }
  return { order: 'M42', attempt: id, browser: 'timeout' }
}

export async function inquiry(run, id, { by = 'provider', fault = 'none', hooks = {} } = {}) {
  const a = await attempt(pool, run, id)
  if (!['provider', 'merchant'].includes(by)) throw new Problem('Unknown inquiry method')
  const {
    rows: [contract]
  } = await pool.query('SELECT merchant_lookup FROM orders WHERE run=$1', [run])
  const evidence =
    by === 'merchant' && !contract.merchant_lookup
      ? { error: 'unsupported lookup' }
      : by === 'provider' && !a.provider_id
        ? { error: 'missing provider ID' }
        : await connector.inquire({
            run,
            attempt: id,
            ref: by === 'provider' ? a.provider_id : null
          })
  const changes = {
    none: {},
    amount: { amount: 49999 },
    order: { order: 'M43' },
    currency: { currency: 'USD' },
    account: { account: 'gateway/OTHER' },
    merchant: { merchant: 'OTHER' },
    attempt: { attempt: 'P99' },
    reference: { ref: 'G99' },
    timeout: { error: 'timeout' },
    missing: { error: 'no match' }
  }
  if (typeof fault !== 'string' || !Object.hasOwn(changes, fault))
    throw new Problem('Unknown evidence fixture')
  if (fault === 'reference' && !a.provider_id) throw new Problem('Bind a provider reference first')
  const result = changes[fault].error ? changes[fault] : { ...evidence, ...changes[fault] }
  await hooks.observed?.(result)
  return transaction(async (c) => {
    const o = await lock(c, run)
    const current = await attempt(c, run, id)
    const verdict = verify(o, current, result)
    await c.query('INSERT INTO observations(run,attempt,verdict,evidence) VALUES($1,$2,$3,$4)', [
      run,
      id,
      verdict,
      result
    ])
    let review = o.review || verdict === 'review'
    let state = current.state
    if (verdict === 'captured') {
      const inserted = await c.query(
        `INSERT INTO captures VALUES($1,$2,$3,$4,$5)
        ON CONFLICT DO NOTHING`,
        [run, result.account, result.capture, id, result.amount]
      )
      const {
        rows: [other]
      } = await c.query(
        `SELECT 1 FROM captures WHERE run=$1
        AND (account<>$2 OR id<>$3 OR attempt<>$4) LIMIT 1`,
        [run, result.account, result.capture, id]
      )
      if (other || state === 'failed' || (o.state === 'released' && inserted.rowCount))
        review = true
    }
    if (verdict === 'failed' && state === 'captured') review = true
    if (rank.indexOf(verdict) > rank.indexOf(state)) state = verdict
    if (rank.indexOf(verdict) > 0)
      await c.query(
        `UPDATE attempts SET state=$3,provider_id=coalesce(provider_id,$4)
        WHERE run=$1 AND id=$2`,
        [run, id, state, result.ref]
      )
    if (review) await c.query('UPDATE orders SET review=true WHERE run=$1', [run])
    await hooks.beforeCommit?.()
    return { verdict, state, review, evidence: result }
  })
}
