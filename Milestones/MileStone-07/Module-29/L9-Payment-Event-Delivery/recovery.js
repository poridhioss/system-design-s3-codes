import { setTimeout as sleep } from 'node:timers/promises'
import { pool } from './db.js'
import { dispatch } from './relay.js'
import { processOne, scan } from './merchant.js'

// This run-scoped supervisor can run in a terminal with the browser closed.
// Each side observes only its own work. No cross-schema decision or payment creation.
async function pump(run, side, work) {
  const table = side === 'provider' ? 'issuer29_bmt.outbox' : 'inbox'
  const done = side === 'provider' ? 'delivered_at' : 'processed_at'
  const steps = []
  for (let i = 0; i < 12; i++) {
    const result = await work()
    steps.push(result)
    if (result.status !== 'idle') continue
    const {
      rows: [row]
    } = await pool.query(
      `SELECT ceil(extract(epoch FROM (min(due)-clock_timestamp()))*1000)::int AS wait
    FROM ${table} WHERE run=$1 AND ${done} IS NULL AND NOT parked`,
      [run]
    )
    if (row.wait === null || row.wait > 16000) break
    await sleep(Math.max(20, row.wait + 1))
  }
  return steps
}
export async function recover(run, address) {
  const publisher = await pump(run, 'provider', () => dispatch(run, address))
  const merchant = await pump(run, 'merchant', () => processOne(run))
  // One bounded fallback pass. Never synthesize an inbox receipt.
  const fallback = await scan(run)
  return { publisher, merchant, fallback }
}
