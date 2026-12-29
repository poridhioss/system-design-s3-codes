// Inputs are verified snapshots. All amounts are integer poisha.
// Return a new balance map and the journal IDs included in this pass.
export function reconstruct(base, journals, kinds) {
  const balances = { ...base.balances }
  const applied = []
  const seen = new Set(base.covered)
  for (const journal of journals) {
    if (seen.has(journal.id)) continue
    seen.add(journal.id)
    for (const entry of journal.entries) {
      const account = entry.account_id
      const debitIncreases = ['asset', 'expense'].includes(kinds[account])
      const increase = (entry.side === 'D') === debitIncreases
      balances[account] += increase ? entry.amount : -entry.amount
      if (!Number.isSafeInteger(balances[account])) throw new RangeError('Unsafe balance')
    }
    applied.push(journal.id)
  }
  return { balances, applied }
}
