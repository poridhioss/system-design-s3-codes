import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { pool, Problem, transaction } from './db.js'
import { requireAmount, startJournal, addEntry, seal } from './records.js'

const accounts = [
  ['CASH','Backing cash','asset'], ['MINA','Mina','liability'],
  ['OP-1042','Rangpur Express','liability'], ['OP-1402','Rangpur Express','liability'],
  ['FEE','Fee income','revenue']
]

async function save(client, run, payment, payer, recipient, amount, fee) {
  await client.query(`INSERT INTO instructions
    (run,payment,caller_id,order_id,payer,recipient,currency,amount,fee)
    VALUES($1,$2,$3,$4,$5,$6,'BDT',$7,$8)`,
    [run, payment, payer === 'CASH' ? 'treasury' : 'mina', 'ORDER-'+payment,
      payer, recipient, amount, fee])
}

// Each case has an independent funded opening. Reset by requesting a new run.
export function fresh() {
  return transaction(async client => {
    const run = randomUUID()
    for (const [id,name,kind] of accounts)
      await client.query("INSERT INTO accounts(run,id,name,kind,currency) VALUES($1,$2,$3,$4,'BDT')",
        [run,id,name,kind])
    await save(client, run, 'OPEN', 'CASH', null, 700000, 0)
    const journal = await startJournal(client, run, 'OPEN')
    for (const [account,side,amount] of [['CASH','D',700000],['MINA','C',200000],['OP-1042','C',500000]])
      await addEntry(client, run, journal, {account,side,amount,currency:'BDT'})
    await seal(client, run, journal)
    for (const payment of ['PAY-30000','CHECK','SPLIT'])
      await save(client, run, payment, 'MINA', 'OP-1042', 120000, payment === 'SPLIT' ? 2000 : 0)
    return run
  })
}

export async function createInstruction(run, input, client = pool) {
  const { recipient, amount, fee = 0, currency } = input ?? {}
  requireAmount(amount, fee)
  if (!['OP-1042','OP-1402'].includes(recipient) || currency !== 'BDT' || amount > 200000)
    throw new Problem('Choose a listed merchant and at most 200000 BDT poisha')
  const payment = randomUUID()
  await save(client, run, payment, 'MINA', recipient, amount, fee)
  return payment
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify({run: await fresh()})) } finally { await pool.end() }
}
