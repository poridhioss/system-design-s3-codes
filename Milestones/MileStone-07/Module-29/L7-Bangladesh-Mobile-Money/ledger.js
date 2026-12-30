import { randomUUID } from 'node:crypto'
import { protect } from './spending.js'
import { startJournal, addEntry, seal } from './records.js'

export const inbound = (kind) => ['in', 'sell'].includes(kind)
export function parties(x) {
  return inbound(x.kind) ? ['AGENT', x.customer] : [x.customer, 'AGENT']
}

export async function postInside(c, run, x, actor) {
  const payment = randomUUID()
  const [from, to] = parties(x)
  const rows = [
    { account: from, side: 'D' },
    { account: to, side: 'C' }
  ].map((row) => ({ ...row, amount: x.amount, currency: 'BDT' }))
  await protect(c, run, rows)
  await c.query(`INSERT INTO instructions VALUES($1,$2,$3,$4,$5,$6,'BDT',$7,0)`, [
    run,
    payment,
    actor,
    x.id,
    from,
    to,
    x.amount
  ])
  const journal = await startJournal(c, run, payment)
  for (const row of rows) await addEntry(c, run, journal, row)
  await seal(c, run, journal)
  return { payment, journal }
}
