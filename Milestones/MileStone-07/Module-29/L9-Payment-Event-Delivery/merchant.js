import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { pool, transaction, connectionFailed } from './db.js'
import { fund, openSession, lookup, advance } from './provider.js'
import { claim, retry } from './queue.js'
import { apply } from './consumer.js'

export async function fresh({ missing = false, merchantLookup = true } = {}) {
  const run = randomUUID()
  await fund(run)
  await transaction(async (c) => {
    await c.query(
      "INSERT INTO orders(run,merchant,id,amount,currency,merchant_lookup,seat) VALUES($1,'BMT','M42',50000,'BDT',$2,'7A')",
      [run, merchantLookup]
    )
    await c.query(
      "INSERT INTO attempts(run,id,request_key,submitted) VALUES($1,'P17','first',true)",
      [run]
    )
  })
  const ref = await openSession(run, 'P17')
  if (!missing)
    await pool.query("UPDATE attempts SET provider_id=$2 WHERE run=$1 AND id='P17'", [run, ref])
  return run
}
export async function second(run) {
  // Deliberately bypass normal admission in this fault fixture only.
  await transaction(async (c) => {
    await c.query('SELECT id FROM orders WHERE run=$1 FOR UPDATE', [run])
    await c.query(
      "INSERT INTO attempts(run,id,request_key,submitted) VALUES($1,'P18','anomaly',true) ON CONFLICT DO NOTHING",
      [run]
    )
  })
  const ref = await openSession(run, 'P18')
  await pool.query("UPDATE attempts SET provider_id=$2 WHERE run=$1 AND id='P18'", [run, ref])
  await advance(run, 'P18', 'captured')
}
async function investigate(run, id, job, { fault, delay = 0, hooks } = {}) {
  const {
    rows: [a]
  } = await pool.query(
    `SELECT provider_id,merchant_lookup FROM attempts a JOIN orders o USING(run)
 WHERE a.run=$1 AND a.id=$2`,
    [run, id]
  )
  if (!a) return { status: 'pending', outcome: 'no attempt' }
  // The notice can supply a candidate reference, never a verdict.
  const ref = a.provider_id || job?.body.ref
  if (delay) await sleep(delay)
  const evidence =
    fault === 'timeout'
      ? { error: 'timeout' }
      : !ref && !a.merchant_lookup
        ? { error: 'lookup unavailable' }
        : await lookup(run, id, ref)
  if (fault === 'amount' && !evidence.error) evidence.amount--
  await hooks?.observed?.(evidence)
  return apply(run, id, evidence, job, hooks)
}
export async function processOne(run, options = {}) {
  const job = await claim(run, 'merchant', options.lease)
  if (!job) return { status: 'idle' }
  let result
  try {
    result = await investigate(run, job.body.attempt, job, options)
  } catch (e) {
    if (connectionFailed(e) || ['57014', '55P03', '40001', '40P01'].includes(e.code))
      return retry('merchant', job, 'temporary database error')
    throw e
  }
  return result.status === 'pending' ? retry('merchant', job, result.outcome) : result
}
export async function scan(run, options = {}) {
  const { rows } = await pool.query(
    `SELECT id FROM attempts WHERE run=$1 AND state NOT IN ('captured','failed')
 ORDER BY id LIMIT 2`,
    [run]
  )
  const results = []
  for (const { id } of rows) results.push(await investigate(run, id, null, options))
  return results
}
