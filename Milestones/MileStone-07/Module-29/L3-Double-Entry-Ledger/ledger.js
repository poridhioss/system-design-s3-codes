import { Problem, transaction } from './db.js'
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

// The caller owns this transaction. A future receipt can share its commit.
export async function postInside(client, run, payment, proposal) {
  const t = await terms(client, run, payment)
  if (payment === 'OPEN' || t.caller_id !== 'mina' || t.payer !== 'MINA')
    throw new Problem('Unauthorized instruction', 403)
  const rows = expected(t)
  if (!checkDraft(t, proposal === undefined ? rows : proposal).matches)
    throw new Problem('Journal differs from authorized terms')
  // Keep the account order independent of the direction of the transfer.
  const { rows: accounts } = await client.query(
    'SELECT id,kind,balance FROM accounts WHERE run=$1 AND id=ANY($2) ORDER BY id FOR UPDATE',
    [run, rows.map(r => r.account)])
  for (const row of rows) {
    const account = accounts.find(a => a.id === row.account)
    if (account?.kind !== (row.account === 'FEE' ? 'revenue' : 'liability'))
      throw new Problem('Unexpected account type')
    if (row.side === 'D' && BigInt(account.balance) < BigInt(row.amount))
      throw new Problem('Insufficient funds', 409)
  }
  // Each insert also updates its account. PostgreSQL checks the sealed
  // journal at commit, after the last row is present.
  const journal = await startJournal(client, run, payment)
  for (const row of rows) await addEntry(client, run, journal, row)
  await seal(client, run, journal)
  return { run, payment, journal }
}

export function post(run, payment, proposal) {
  return transaction(client => postInside(client, run, payment, proposal))
}
