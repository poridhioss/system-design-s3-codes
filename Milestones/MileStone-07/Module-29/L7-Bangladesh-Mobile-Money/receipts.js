import { randomUUID } from 'node:crypto'
import { Problem } from './db.js'

export async function claim(c, x, actor, key) {
  const args = [x.run, actor, x.kind, key, x.id]
  const insert = await c.query(
    'INSERT INTO claims VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
    args
  )
  if (!insert.rowCount) {
    const { rowCount } = await c.query(
      `SELECT 1 FROM claims WHERE run=$1 AND actor=$2
      AND operation=$3 AND key=$4 AND exchange=$5`,
      args
    )
    if (!rowCount) throw new Problem('Key used for another exchange', 409)
  }
}

export async function recover(c, run, id) {
  const {
    rows: [row]
  } = await c.query(
    `SELECT r.id,r.payment,b.body FROM receipts r
    LEFT JOIN bodies b USING(run,exchange) WHERE r.run=$1 AND r.exchange=$2`,
    [run, id]
  )
  if (row)
    return {
      result: row.body ? 'replayed' : 'expired',
      receipt: row.body ?? { id: row.id, payment: row.payment }
    }
}

export async function complete(c, x, posted, tick) {
  const receipt = {
    id: randomUUID(),
    exchange: x.id,
    ...posted,
    kind: x.kind,
    customer: x.customer,
    drawer: x.drawer,
    amount: x.amount,
    fee: 0,
    currency: 'BDT'
  }
  await c.query('INSERT INTO receipts VALUES($1,$2,$3,$4,$5)', [
    x.run,
    x.id,
    receipt.id,
    posted.payment,
    tick
  ])
  await c.query('INSERT INTO bodies VALUES($1,$2,$3)', [x.run, x.id, receipt])
  return { result: 'created', receipt }
}
