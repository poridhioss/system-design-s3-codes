import { randomUUID } from 'node:crypto'
import { pool, Problem } from './db.js'

// A single provider account and consumer per run. SQL identifiers are fixed here.
function source(side) {
  if (side === 'provider') return ['issuer29_bmt.outbox', 'delivered_at']
  if (side === 'merchant') return ['inbox', 'processed_at']
  throw new Problem('Unknown service')
}
export async function claim(run, side, lease = 15000) {
  const [table, end] = source(side)
  // The implicit transaction ends before any HTTP call.
  const { rows } = await pool.query(
    `WITH candidate AS (
  SELECT event_id FROM ${table} WHERE run=$1 AND ${end} IS NULL AND NOT parked
  AND due<=clock_timestamp() ORDER BY due,event_id LIMIT 1 FOR UPDATE SKIP LOCKED
 ) UPDATE ${table} q SET token=$2,tries=tries+1,
 due=clock_timestamp()+$3*interval '1 millisecond'
 FROM candidate WHERE q.run=$1 AND q.event_id=candidate.event_id
 RETURNING q.run,q.event_id,q.body,q.token,q.tries`,
    [run, randomUUID(), lease]
  )
  return rows[0]
}
export const key = (j) => [j.run, j.event_id, j.token]
export async function retry(side, j, reason, permanent = false, random = Math.random) {
  const [table, end] = source(side)
  const delay = Math.round(
    Math.min(8000, 250 * 2 ** Math.min(j.tries - 1, 5)) * (0.5 + random() / 2)
  )
  const parked = permanent || j.tries >= 4
  const result = await pool.query(
    `UPDATE ${table} SET token=null,error=$4,parked=$5,
 due=clock_timestamp()+$6*interval '1 millisecond'
 WHERE run=$1 AND event_id=$2 AND token=$3 AND ${end} IS NULL`,
    [...key(j), reason, parked, delay]
  )
  return result.rowCount
    ? { status: parked ? 'parked' : 'retry', reason, delayMs: parked ? null : delay }
    : { status: 'stale' }
}
export async function redrive(run, side, event) {
  const [table, end] = source(side)
  const r = await pool.query(
    `UPDATE ${table} SET parked=false,tries=0,due=now()
 WHERE run=$1 AND event_id=$2 AND parked AND ${end} IS NULL`,
    [run, event]
  )
  if (!r.rowCount) throw new Problem('No parked work for that event', 409)
  return { status: 'queued' }
}
