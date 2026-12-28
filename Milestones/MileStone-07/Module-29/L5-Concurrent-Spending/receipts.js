import { randomUUID } from 'node:crypto'
import { pool, Problem, transaction } from './db.js'
import { terms } from './records.js'

export const lifetime = 24 // exercise hours
export function scope(run, key, payer = 'MINA') {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(key))
    throw new Problem('Supply an Idempotency-Key of 1 to 64 letters, digits, underscores or hyphens')
  return [run,payer.toLowerCase(),'transfer',key]
}

export async function purchase(run, order, client = pool) {
  if (typeof order !== 'string' || order.length > 36) throw new Problem('Check order')
  const {rows:[row]} = await client.query(
    'SELECT * FROM purchases WHERE run=$1 AND order_id=$2', [run,order])
  if (!row) throw new Problem('Unknown purchase',404)
  return {order, payer:row.payer, recipient:row.recipient, currency:'BDT',
    amount:Number(row.amount), fee:Number(row.fee)}
}

export async function claim(client, identity) {
  const id = randomUUID()
  const result = await client.query(`INSERT INTO claims VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(run,caller,operation,request_key) DO NOTHING`, [...identity,id])
  return result.rowCount ? id : null
}

export async function recover(client, identity, wanted) {
  // A new statement sees the winner that the INSERT may have waited for.
  const {rows:[row]} = await client.query(`SELECT r.payment,r.id,b.body
    FROM claims c JOIN receipts r USING(run,id) LEFT JOIN bodies b USING(run,id)
    WHERE c.run=$1 AND caller=$2 AND operation=$3 AND request_key=$4`, identity)
  if (!row) throw new Problem('No committed receipt visible. Keep the original key.',404)
  if (wanted) {
    const saved = await terms(client,identity[0],row.payment)
    if (saved.order_id !== wanted.order ||
        ['payer','recipient','amount','currency','fee'].some(k => saved[k] !== wanted[k]))
      throw new Problem('Key already used with different terms',409)
  }
  return row.body ? {state:'replayed', receipt:row.body}
    : {state:'expired', id:row.id, payment:row.payment}
}

export async function complete(client, result, id, order) {
  const {run,payment} = result
  const receipt = {...result, id, ...order}
  await client.query('INSERT INTO receipts SELECT run,$2,$3,hours FROM runs WHERE run=$1',
    [run,id,payment])
  await client.query('INSERT INTO bodies VALUES($1,$2,$3)', [run,id,receipt])
  return {state:'created', receipt}
}

export function advance(run, hours) {
  if (!Number.isInteger(hours) || hours < 0 || hours > 1440)
    throw new Problem('Advance by 0 to 1440 whole hours')
  return transaction(async client => {
    const {rows:[clock]} = await client.query(
      'UPDATE runs SET hours=hours+$2 WHERE run=$1 RETURNING hours', [run,hours])
    if (!clock) throw new Problem('Unknown run',404)
    const {rowCount} = await client.query(`DELETE FROM bodies b USING receipts r
      WHERE b.run=$1 AND (b.run,b.id)=(r.run,r.id) AND r.issued <= $2`,
      [run,clock.hours-lifetime])
    return {...clock,removed:rowCount}
  })
}
