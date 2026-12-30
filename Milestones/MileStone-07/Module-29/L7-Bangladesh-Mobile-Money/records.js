import { randomUUID } from 'node:crypto'
import { Problem } from './db.js'

export function requireAmount(amount, fee = 0) {
  if (
    !Number.isSafeInteger(amount) ||
    amount < 1 ||
    !Number.isSafeInteger(fee) ||
    fee < 0 ||
    fee >= amount
  )
    throw new Problem('Invalid whole poisha')
}

export async function terms(client, run, payment) {
  const {
    rows: [row]
  } = await client.query('SELECT * FROM instructions WHERE run=$1 AND payment=$2', [run, payment])
  if (!row) throw new Problem('Unknown instruction', 404)
  return { ...row, amount: Number(row.amount), fee: Number(row.fee) }
}

export async function startJournal(client, run, payment) {
  const id = randomUUID()
  await client.query(`INSERT INTO journals(run,id,payment,currency) VALUES($1,$2,$3,'BDT')`, [
    run,
    id,
    payment
  ])
  return id
}

export function addEntry(client, run, journal, { account, side, amount, currency }) {
  return client.query(
    `INSERT INTO entries(run,journal,account_id,side,amount,currency)
    VALUES($1,$2,$3,$4,$5,$6)`,
    [run, journal, account, side, amount, currency]
  )
}

export function seal(client, run, id) {
  return client.query('UPDATE journals SET sealed=true WHERE run=$1 AND id=$2', [run, id])
}
