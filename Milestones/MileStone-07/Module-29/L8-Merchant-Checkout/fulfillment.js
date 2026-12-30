import { randomUUID } from 'node:crypto'
import { transaction, Problem } from './db.js'

// A local authorization to issue one ticket. The commit must finish before returning.
export function release(run, worker = 'desk', hooks = {}) {
  return transaction(async (c) => {
    await hooks.connected?.(c.processID)
    const won = await c.query(
      `UPDATE orders SET state='released'
      WHERE run=$1 AND state='pending' AND eligible AND NOT review
      RETURNING id`,
      [run]
    )
    if (!won.rowCount) {
      const {
        rows: [saved]
      } = await c.query('SELECT * FROM releases WHERE run=$1', [run])
      if (!saved) throw new Problem('Order unavailable for release', 409)
      return { created: false, decision: saved }
    }
    // All merchant mutations serialize on this order. Recheck in the next snapshot.
    const { rows } = await c.query(
      `SELECT a.state,c.id,c.account FROM attempts a
      LEFT JOIN captures c ON c.run=a.run AND c.attempt=a.id
      WHERE a.run=$1 AND a.state<>'failed' LIMIT 2`,
      [run]
    )
    const [payment] = rows
    if (rows.length !== 1 || payment.state !== 'captured' || !payment.id)
      throw new Problem('One verified capture required', 409)
    const {
      rows: [decision]
    } = await c.query('INSERT INTO releases VALUES($1,$2,$3,$4,$5) RETURNING *', [
      run,
      randomUUID(),
      payment.account,
      payment.id,
      worker
    ])
    await hooks.beforeCommit?.(c.processID)
    return { created: true, decision }
  })
}
