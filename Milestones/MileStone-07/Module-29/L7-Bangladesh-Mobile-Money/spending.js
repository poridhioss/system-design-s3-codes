import { Problem } from './db.js'

// The caller keeps these locks through the journal and receipt commit.
export async function protect(client, run, rows) {
  const ids = rows.map((row) => row.account)
  const { rows: accounts } = await client.query(
    'SELECT id,kind,balance FROM accounts WHERE run=$1 AND id=ANY($2) ORDER BY id FOR NO KEY UPDATE',
    [run, ids]
  )
  for (const row of rows) {
    const account = accounts.find((a) => a.id === row.account)
    if (account?.kind !== (row.account === 'FEE' ? 'revenue' : 'liability'))
      throw new Problem('Unexpected account type')
    if (row.side === 'D' && BigInt(account.balance) < BigInt(row.amount))
      throw new Problem('Insufficient funds', 409)
  }
}
