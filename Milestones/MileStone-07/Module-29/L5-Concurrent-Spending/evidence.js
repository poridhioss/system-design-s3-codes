import { pool, transaction, Problem } from './db.js'

export async function sample(run, practice = false, client = pool) {
  const sql = practice
    ? 'SELECT balance,version,clock_timestamp() AS at FROM practice WHERE run=$1'
    : "SELECT balance,clock_timestamp() AS at FROM accounts WHERE run=$1 AND id='MINA'"
  const {rows:[row]} = await client.query(sql,[run])
  if (!row) throw new Problem('Unknown run',404)
  return {...row,balance:Number(row.balance)}
}

// Use a short consistent snapshot only after the writers finish.
export function evidence(run) {
  return transaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    const query = async sql => (await client.query(sql,[run])).rows
    const accounts = await query('SELECT id,balance FROM accounts WHERE run=$1 ORDER BY id')
    if (!accounts.length) throw new Problem('Unknown run',404)
    const effects = []
    // Keep each reply small on remote connections. The snapshot fixes the row order across pages.
    for (;;) {
      const page = await query(`SELECT i.order_id,j.payment,j.id AS journal,j.sealed,
      e.account_id,e.side,e.amount,r.id AS receipt,c.request_key
      FROM journals j JOIN instructions i USING(run,payment)
      JOIN entries e ON (j.run,j.id)=(e.run,e.journal)
      LEFT JOIN receipts r ON (j.run,j.payment)=(r.run,r.payment)
      LEFT JOIN claims c ON (r.run,r.id)=(c.run,c.id)
      WHERE j.run=$1 ORDER BY e.entry_id LIMIT 3 OFFSET ${effects.length}`)
      effects.push(...page)
      if (page.length < 3) break
    }
    const attempts = await query('SELECT id,request_key FROM attempts WHERE run=$1')
    const claims = await query('SELECT id,caller,request_key FROM claims WHERE run=$1')
    return {balances:Object.fromEntries(accounts.map(a=>[a.id,Number(a.balance)])),
      effects:effects.map(e=>({...e,amount:Number(e.amount)})),attempts,claims}
  })
}
