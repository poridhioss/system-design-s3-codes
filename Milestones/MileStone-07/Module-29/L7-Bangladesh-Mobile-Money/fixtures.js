import { randomUUID } from 'node:crypto'
import { transaction, Problem } from './db.js'
import { startJournal, addEntry, seal } from './records.js'

export function seed(fixture) {
  const funds = { SISTER: 200000, CUSTOMER: 0, AGENT: 80000 }
  const cash = { A: 20000, SISTER: 0, CUSTOMER: 50000 }
  if (fixture === 'race' || fixture === 'independent') {
    cash.A = 70000
    funds.CUSTOMER = 100000
    if (fixture === 'independent') cash.B = 70000
  } else if (fixture === 'distributor') {
    cash.A = 120000
    funds.AGENT = 20000
    funds.DIST = 80000
    cash.DIST = 100000
  } else if (!['shop', 'short', 'missing', 'late', 'stale'].includes(fixture)) {
    throw new Problem('Unknown fixture')
  }
  return { funds, cash }
}

export async function fresh(fixture = 'shop') {
  const { funds, cash } = seed(fixture)
  return transaction(async (c) => {
    const run = randomUUID()
    await c.query('INSERT INTO runs(run,fixture) VALUES($1,$2)', [run, fixture])
    for (const [id, n] of Object.entries(cash))
      await c.query('INSERT INTO drawers(run,id,cash,actual) VALUES($1,$2,$3,$4)', [
        run,
        id,
        n,
        fixture === 'stale' && id === 'A' ? 10000 : n
      ])
    const total = Object.values(funds).reduce((a, b) => a + b, 0)
    for (const id of ['BACKING', ...Object.keys(funds)])
      await c.query("INSERT INTO accounts(run,id,name,kind,currency) VALUES($1,$2,$2,$3,'BDT')", [
        run,
        id,
        id === 'BACKING' ? 'asset' : 'liability'
      ])
    await c.query(
      "INSERT INTO instructions VALUES($1,'OPEN','treasury','OPEN','BACKING',NULL,'BDT',$2,0)",
      [run, total]
    )
    const j = await startJournal(c, run, 'OPEN')
    for (const [account, amount] of Object.entries({ BACKING: total, ...funds }))
      if (amount)
        await addEntry(c, run, j, {
          account,
          amount,
          side: account === 'BACKING' ? 'D' : 'C',
          currency: 'BDT'
        })
    await seal(c, run, j)
    // External teaching statements are independent inputs for the three-wallet case.
    if (['shop', 'short', 'missing', 'late', 'stale'].includes(fixture)) {
      await c.query("INSERT INTO statements VALUES($1,'bank',$2,0)", [
        run,
        fixture === 'short' ? 220000 : 230000
      ])
      if (fixture !== 'missing')
        await c.query("INSERT INTO statements VALUES($1,'securities',50000,$2)", [
          run,
          fixture === 'late' ? 1 : 0
        ])
    }
    return run
  })
}
