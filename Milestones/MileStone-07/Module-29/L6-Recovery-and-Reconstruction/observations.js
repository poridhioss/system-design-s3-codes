import { transaction, Problem } from './db.js'

export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

// Each query has its own stable key within the run. OFFSET is only safe here
// because every page uses the same short transaction snapshot.
const queries = {
  accounts: 'SELECT id,kind,currency,balance FROM accounts WHERE run=$1 ORDER BY id',
  orders: 'SELECT order_id,payer,recipient,amount,fee FROM purchases WHERE run=$1 ORDER BY order_id',
  instructions: 'SELECT payment,caller_id,order_id,payer,recipient,currency,amount,fee FROM instructions WHERE run=$1 ORDER BY payment',
  journals: 'SELECT id,payment,sealed,currency,posted_at::text FROM journals WHERE run=$1 ORDER BY id',
  entries: 'SELECT entry_id,journal,account_id,currency,side,amount FROM entries WHERE run=$1 ORDER BY entry_id',
  receipts: `SELECT r.id,r.payment,r.issued,b.id IS NOT NULL AS available
    FROM receipts r LEFT JOIN bodies b USING(run,id) WHERE r.run=$1 ORDER BY r.id`,
  claims: 'SELECT id,caller,operation,request_key FROM claims WHERE run=$1 ORDER BY id',
  attempts: 'SELECT id,request_key FROM attempts WHERE run=$1 ORDER BY id',
  totals: `SELECT a.id,coalesce(sum(CASE
    WHEN a.kind IN ('liability','revenue','equity') THEN
      CASE e.side WHEN 'C' THEN e.amount ELSE -e.amount END
    ELSE CASE e.side WHEN 'C' THEN -e.amount ELSE e.amount END END),0) AS balance
    FROM accounts a LEFT JOIN entries e ON (a.run,a.id)=(e.run,e.account_id)
    WHERE a.run=$1 GROUP BY a.id ORDER BY a.id`
}

function normalize(row) {
  for (const key of ['balance','amount','fee']) {
    if (key in row) {
      row[key] = Number(row[key])
      if (!Number.isSafeInteger(row[key])) throw new Problem('Invalid poisha in snapshot',422)
    }
  }
  return row
}

export function capture(run, step, sequence, signal, onPage) {
  return transaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const { rows: [info] } = await client.query(`SELECT fixture, statement_timestamp() AS observed,
      pg_is_in_recovery() AS standby FROM runs WHERE run=$1`,[run])
    if (!info) throw new Problem('Unknown run',404)
    const view = {run,step,sequence,fixture:info.fixture,observed:info.observed.toISOString(),
      currency:'BDT',reader:info.standby ? 'standby' : 'primary'}
    for (const [name,sql] of Object.entries(queries)) {
      const rows = view[name] = []
      const limit = name === 'instructions' ? 2 : 3
      for (;;) {
        signal?.throwIfAborted()
        const page = await client.query(sql + ' LIMIT $2 OFFSET $3',[run,limit,rows.length])
        rows.push(...page.rows.map(normalize))
        await onPage?.(name,rows.length)
        if (page.rowCount < limit) break
      }
    }
    return freeze(view)
  })
}
