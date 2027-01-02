import { Problem } from './db.js'

export async function one(c, sql, params) {
  return (await c.query(sql, params)).rows[0]
}

export async function observe(c, run, audience, source, fact, details = {}, at = null) {
  await c.query(
    'INSERT INTO observations(run,audience,source,fact,details,occurred) VALUES($1,$2,$3,$4,$5,coalesce($6,clock_timestamp()))',
    [run, audience, source, fact, details, at]
  )
}

// A journal row represents two equal and opposite legs of one local posting.
export async function post(c, run, payment, effect, debit, credit, amount) {
  const table = effect === 'credit' ? 'i29_receiver.journal' : 'i29_sender.journal'
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Problem('Invalid poisha')
  const { rowCount } = await c.query(
    `INSERT INTO ${table} VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [run, payment, effect, debit, credit, amount]
  )
  if (!rowCount) {
    const prior = await one(c, `SELECT * FROM ${table} WHERE run=$1 AND payment=$2 AND effect=$3`, [
      run,
      payment,
      effect
    ])
    if (prior.amount !== amount || prior.debit !== debit || prior.credit !== credit)
      throw new Problem('Posting conflict', 409)
    return false
  }
  if (effect !== 'credit') {
    const delta = effect === 'return' ? amount : -amount
    const change = await c.query(
      'UPDATE i29_sender.wallet SET balance=balance+$2 WHERE run=$1 AND balance+$2>=0',
      [run, delta]
    )
    if (!change.rowCount) throw new Problem('Insufficient balance', 409)
  }
  return true
}

// Every next step is durable in the same commit as the fact that requires it.
export async function enqueue(c, run, payment, step, data = {}) {
  await c.query(
    'INSERT INTO jobs(run,payment,step,data) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
    [run, payment, step, data]
  )
}
