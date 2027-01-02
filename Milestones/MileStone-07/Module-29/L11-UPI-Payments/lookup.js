import { pool } from './db.js'
import { setTimeout as wait } from 'node:timers/promises'
import { next } from './inquiry.js'

// A participant endpoint in this model can reconcile the original network reference.
// Only its status leaves the lookup. Absence of credit alone never means failure.
export async function lookupStatus(c, run, reference) {
  const { rows } = await c.query(
    `SELECT CASE WHEN j.payment IS NOT NULL THEN 'credited'
 WHEN p.phase IN ('declined','rejected','reversed') THEN 'failed' ELSE 'pending' END AS status
 FROM payments p LEFT JOIN journal j ON p.run=j.run AND p.payment=j.payment
 AND j.owner='beneficiary' AND j.effect='sale'
 WHERE p.run=$1 AND p.network=$2`,
    [run, reference]
  )
  return rows[0]?.status ?? 'unknown'
}

// One process only. Durable cross-request decisions live in the inquiries table.
export function reader({ share = true, delay = 0, timeout = 1000 } = {}) {
  const pending = new Map()
  let calls = 0
  async function downstream(run, reference) {
    calls++
    const controller = new AbortController()
    const deadline = setTimeout(() => controller.abort(), timeout)
    try {
      await wait(delay, null, { signal: controller.signal })
      return await lookupStatus(pool, run, reference)
    } catch (e) {
      if (e.name === 'AbortError') return 'timeout'
      throw e
    } finally {
      clearTimeout(deadline)
    }
  }
  function read(run, reference) {
    const key = JSON.stringify([run, reference])
    const state = next({
      original: reference,
      reference,
      status: 'pending',
      permitted: true,
      outstanding: share && pending.has(key)
    })
    if (state === 'join') return pending.get(key)
    if (state !== 'check') throw Error('Invalid lookup')
    const request = downstream(run, reference).finally(() => pending.delete(key))
    if (share) pending.set(key, request)
    return request
  }
  return { read, count: () => calls }
}
