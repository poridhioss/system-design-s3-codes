import { transaction, Problem } from './db.js'

// Pagination stays inside one read-only snapshot. Only observed merchant facts leave this view.
export async function page(c, run, sql, size = 2) {
  const rows = []
  for (;;) {
    const batch = await c.query(sql + (size === 1 ? ' LIMIT 1 OFFSET $2' : ' LIMIT 2 OFFSET $2'), [
      run,
      rows.length
    ])
    rows.push(...batch.rows)
    if (batch.rowCount < size) return rows
  }
}

export async function merchantView(c, run) {
  const {
    rows: [order]
  } = await c.query('SELECT * FROM orders WHERE run=$1', [run])
  if (!order) throw new Problem('Unknown checkout', 404)
  const attempts = await page(
    c,
    run,
    'SELECT id,provider_id,state,submitted FROM attempts WHERE run=$1 ORDER BY length(id),id'
  )
  const observations = await page(
    c,
    run,
    'SELECT attempt,verdict,evidence FROM observations WHERE run=$1 ORDER BY seq',
    1
  )
  const captures = await page(c, run, 'SELECT * FROM captures WHERE run=$1 ORDER BY id')
  const {
    rows: [decision]
  } = await c.query('SELECT * FROM releases WHERE run=$1', [run])
  return { order, attempts, observations, captures, decision: decision ?? null }
}

export function snapshot(work) {
  return transaction(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return work(c)
  })
}
export const history = (run) => snapshot((c) => merchantView(c, run))

export async function reveal(run, id) {
  return snapshot(async (c) => {
    const {
      rows: [row]
    } = await c.query(
      `SELECT history FROM scenarios s
      WHERE run=$1 AND attempt=$2 AND EXISTS (
        SELECT 1 FROM observations WHERE run=$1 AND attempt=$2 AND seq>s.cutoff)`,
      [run, id]
    )
    if (!row) throw new Problem('Inquire about this submission first', 409)
    return row
  })
}
