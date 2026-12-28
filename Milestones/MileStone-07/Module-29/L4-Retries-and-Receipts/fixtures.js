import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { pool, Problem, transaction } from './db.js'
import { requireAmount, startJournal, addEntry, seal } from './records.js'

const accounts = [
  ['CASH','Backing cash','asset'], ['MINA','Mina','liability'],
  ['OP-1042','Rangpur Express','liability'], ['OP-1402','Rangpur Express','liability'],
  ['FEE','Fee income','revenue']
]

export async function save(client, run, payment, payer, recipient, amount, fee, order) {
  await client.query(`INSERT INTO instructions
    (run,payment,caller_id,order_id,payer,recipient,currency,amount,fee)
    VALUES($1,$2,$3,$4,$5,$6,'BDT',$7,$8)`,
    [run, payment, payer === 'CASH' ? 'treasury' : 'mina', order,
      payer, recipient, amount, fee])
}

// Each case has an independent funded opening. Reset by requesting a new run.
export function fresh() {
  return transaction(async client => {
    const run = randomUUID()
    for (const [id,name,kind] of accounts)
      await client.query("INSERT INTO accounts(run,id,name,kind,currency) VALUES($1,$2,$3,$4,'BDT')",
        [run,id,name,kind])
    await save(client, run, 'OPEN', 'CASH', null, 800000, 0, 'OPEN')
    const journal = await startJournal(client, run, 'OPEN')
    for (const [account,side,amount] of [['CASH','D',800000],['MINA','C',300000],['OP-1042','C',500000]])
      await addEntry(client, run, journal, {account,side,amount,currency:'BDT'})
    await seal(client, run, journal)
    await client.query('INSERT INTO runs(run) VALUES($1)', [run])
    await authorize(run, fare, client, 'T-827')
    return run
  })
}

export const fare = {recipient:'OP-1042', amount:120000, currency:'BDT', fee:0}

// Only the exercise server issues orders. The caller and payer are fixed.
export async function authorize(run, input, client = pool, order = randomUUID()) {
  const {recipient, amount, fee = 0, currency} = input ?? {}
  requireAmount(amount, fee)
  if (!['OP-1042','OP-1402'].includes(recipient) || currency !== 'BDT' ||
      amount > 300000 || Object.keys(input).some(k => !Object.hasOwn(fare,k)))
    throw new Problem('Check merchant, BDT amount and fee')
  await client.query('INSERT INTO purchases VALUES($1,$2,$3,$4,$5)',
    [run,order,recipient,amount,fee])
  return order
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify({run: await fresh()})) } finally { await pool.end() }
}
