import { randomUUID } from 'node:crypto'
import { transaction, Problem } from './db.js'
import { startJournal, addEntry, seal } from './records.js'

export const cases = ['mina','disjoint','opposite','fee']

export async function save(client, run, payment, payer, recipient, amount, fee, order) {
  await client.query(`INSERT INTO instructions
    (run,payment,caller_id,order_id,payer,recipient,currency,amount,fee)
    VALUES($1,$2,$3,$4,$5,$6,'BDT',$7,$8)`,
    [run,payment,payer === 'CASH' ? 'treasury' : payer.toLowerCase(),
      order,payer,recipient,amount,fee])
}

// All orders and identities come from fixed fixtures, never request fields.
export function fresh(fixture = 'mina') {
  if (!cases.includes(fixture)) throw new Problem('Unknown fixture')
  return transaction(async client => {
    const run = randomUUID()
    const mina = fixture === 'mina' ? 300000 : 100000
    const names = {CASH:'Backing cash', MINA:'Mina', SISTER:'Sister',
      TICKET:'Bus counter', MEDICINE:'Pharmacy', FEE:'Fee income'}
    for (const [id,name] of Object.entries(names)) {
      const kind = id === 'CASH' ? 'asset' : id === 'FEE' ? 'revenue' : 'liability'
      await client.query("INSERT INTO accounts(run,id,name,kind,currency) VALUES($1,$2,$3,$4,'BDT')",
        [run,id,name,kind])
    }
    const total = mina + 100000
    await save(client,run,'OPEN','CASH',null,total,0,'OPEN')
    const journal = await startJournal(client,run,'OPEN')
    for (const [account,side,amount] of [['CASH','D',total],['MINA','C',mina],['SISTER','C',100000]])
      await addEntry(client,run,journal,{account,side,amount,currency:'BDT'})
    await seal(client,run,journal)
    await client.query('INSERT INTO runs(run,fixture) VALUES($1,$2)',[run,fixture])
    const order = (id,payer,to,cost,fee=0) => client.query(
      'INSERT INTO purchases VALUES($1,$2,$3,$4,$5,$6)',[run,id,payer,to,cost,fee])
    if (fixture === 'mina') {
      await order('prior','MINA','TICKET',120000)
      await order('B','MINA','SISTER',100000)
    } else if (fixture === 'opposite') {
      await order('A','MINA','SISTER',70000)
      await order('B','SISTER','MINA',70000)
    } else if (fixture === 'fee') {
      await order('A','MINA','TICKET',70000,500)
    } else {
      await order('A','MINA','TICKET',70000)
      await order('B','SISTER','MEDICINE',70000)
    }
    return run
  })
}
