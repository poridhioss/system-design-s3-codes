import { pathToFileURL } from 'node:url'
import { fresh } from './fixtures.js'
import { request, act } from './payment.js'
import { capture } from './observations.js'
import { audit } from './audit.js'
import { pool } from './db.js'
import { shift } from './shift.js'

export async function prepare(
  run,
  kind = 'out',
  amount = 50000,
  customer = kind === 'out' ? 'SISTER' : 'CUSTOMER',
  drawer = 'A'
) {
  const actor = kind === 'out' ? customer : 'AGENT'
  const { exchange: id } = await request(run, { actor, kind, customer, drawer, amount })
  const command = (action, who = 'AGENT', key, hooks) =>
    act(run, id, action, { actor: who, key }, hooks)
  await command('authorize', kind === 'buy' ? 'DIST' : actor)
  return { id, command, post: (key = id, hooks) => command('post', actor, key, hooks) }
}

// Synthetic negative control uses a throwaway run. Never expose it over HTTP.
export async function race(mode) {
  const run = await fresh(mode === 'independent' ? 'independent' : 'race')
  const a = await pool.connect()
  let b, pending
  try {
    b = await pool.connect()
    const reads = []
    for (const [c, id] of [
      [a, 'A'],
      [b, mode === 'independent' ? 'B' : 'A']
    ]) {
      await c.query('BEGIN')
      reads.push(
        (await c.query('SELECT cash-held AS free FROM drawers WHERE run=$1 AND id=$2', [run, id]))
          .rows[0].free
      )
    }
    const sql =
      mode === 'stale'
        ? 'UPDATE drawers SET held=50000 WHERE run=$1 AND id=$2 RETURNING held'
        : 'UPDATE drawers SET held=held+50000 WHERE run=$1 AND id=$2 AND cash-held>=50000 RETURNING held'
    const first = await a.query(sql, [run, 'A'])
    pending = b.query(sql, [run, mode === 'independent' ? 'B' : 'A']).catch((error) => ({ error }))
    let blocked = false
    for (let i = 0; i < 40; i++) {
      const result = await a.query('SELECT $1=ANY(pg_blocking_pids($2)) AS waiting', [
        a.processID,
        b.processID
      ])
      blocked = result.rows[0].waiting
      if (blocked || mode === 'independent') break
    }
    await a.query(mode === 'rollback' ? 'ROLLBACK' : 'COMMIT')
    const second = await pending
    if (second.error) throw second.error
    await b.query('COMMIT')
    const { rows } = await a.query(
      "SELECT id,held FROM drawers WHERE run=$1 AND id IN ('A','B') ORDER BY id",
      [run]
    )
    return { mode, reads, blocked, first: first.rowCount, second: second.rowCount, rows }
  } finally {
    for (const c of [a, b])
      if (c) {
        try {
          await c.query('ROLLBACK')
          c.release()
        } catch {
          c.release(true)
        }
      }
  }
}

async function demo() {
  const run = await fresh()
  const start = await capture(run)
  console.log({ run })
  const out = await prepare(run)
  try {
    await out.command('reserve')
  } catch (e) {
    if (e.message !== 'Insufficient notes') throw e
    console.log(e.message)
  }
  const deposit = await prepare(run, 'in')
  await deposit.command('reserve')
  await deposit.command('accept')
  await deposit.post()
  await out.command('reserve')
  console.log(await out.post(), await out.post('new-key'))
  await out.command('report')
  console.log(audit(start, await capture(run)))
  for (const mode of ['stale', 'guard', 'rollback', 'independent']) console.log(await race(mode))
  for (const orders of ['IOIOIO', 'IIIOOO']) console.log(orders, shift({ orders }).served)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  try {
    await demo()
  } finally {
    await pool.end()
  }
