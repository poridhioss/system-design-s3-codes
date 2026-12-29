import { protect } from './spending.js'
import { Problem } from './db.js'
import { terms, requireAmount, startJournal, addEntry, seal } from './records.js'

export function expected(t) {
  requireAmount(t.amount, t.fee)
  const { currency } = t
  const entries = [
    { account: t.payer, side: 'D', amount: t.amount, currency },
    { account: t.recipient, side: 'C', amount: t.amount - t.fee, currency }
  ]
  if (t.fee) entries.push({ account: 'FEE', side: 'C', amount: t.fee, currency })
  return entries
}

export function checkDraft(t, entries) {
  if (!Array.isArray(entries) || entries.length > 8) throw new Problem('Invalid entry list')
  const unmatched = expected(t)
  const requiredCount = unmatched.length
  let difference = 0n
  for (const row of entries) {
    if (typeof row?.account !== 'string' || !['D','C'].includes(row.side))
      throw new Problem('Check account and side')
    requireAmount(row.amount)
    if (row.currency !== 'BDT' || row.currency !== t.currency)
      throw new Problem('Check the currency')
    difference += (row.side === 'D' ? 1n : -1n) * BigInt(row.amount)
    const i = unmatched.findIndex(e => e.account === row.account &&
      e.side === row.side && e.amount === row.amount)
    if (i >= 0) unmatched.splice(i, 1)
  }
  const balanced = entries.length >= 2 && difference === 0n
  return {
    differencePoisha: difference.toString(), balanced,
    matches: balanced && unmatched.length === 0 && entries.length === requiredCount
  }
}

// The caller owns this transaction. The receipt shares this commit.
export async function postInside(client, run, payment, proposal) {
  const t = await terms(client, run, payment)
  if (payment === 'OPEN' || !['MINA','SISTER'].includes(t.payer) || t.caller_id !== t.payer.toLowerCase())
    throw new Problem('Unauthorized instruction', 403)
  const authorized = await client.query(`SELECT 1 FROM purchases
    WHERE run=$1 AND order_id=$2 AND payer=$3 AND recipient=$4 AND amount=$5 AND fee=$6`,
    [run,t.order_id,t.payer,t.recipient,t.amount,t.fee])
  if (!authorized.rowCount) throw new Problem('Instruction differs from saved order',403)
  const rows = expected(t)
  if (!checkDraft(t, proposal === undefined ? rows : proposal).matches)
    throw new Problem('Journal differs from authorized terms')
  await protect(client, run, rows)
  // Each insert also updates its account. PostgreSQL checks the sealed
  // journal at commit, after the last row is present.
  const journal = await startJournal(client, run, payment)
  for (const row of rows) await addEntry(client, run, journal, row)
  await seal(client, run, journal)
  return { run, payment, journal }
}
