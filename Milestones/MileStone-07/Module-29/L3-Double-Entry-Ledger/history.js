import { pool, Problem } from './db.js'

export async function balances(run, client = pool) {
  const { rows } = await client.query(
    'SELECT id,name,kind,currency,balance FROM accounts WHERE run=$1 ORDER BY id', [run])
  if (!rows.length) throw new Problem('Unknown case', 404)
  return rows.map(r => ({...r, balance: Number(r.balance)}))
}

export async function lookup(run, payment, client = pool) {
  const { rows } = await client.query(`SELECT j.id AS journal, j.payment, e.entry_id,
    e.account_id AS account, e.currency, e.side, e.amount, e.posted_at::text AS posted_at
    FROM journals j JOIN entries e ON j.run=e.run AND j.id=e.journal
    WHERE j.run=$1 AND j.payment=$2 AND j.sealed ORDER BY e.entry_id`, [run,payment])
  if (!rows.length) throw new Problem('No posted journal found', 404)
  return rows.map(r => ({...r, amount:Number(r.amount)}))
}

function decode(cursor, run, account) {
  try {
    if (typeof cursor !== 'string' || cursor.length > 512) throw Error()
    const [r,a,time,id] = JSON.parse(Buffer.from(cursor,'base64url'))
    if (r === run && a === account && typeof time === 'string' &&
        /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d)?$/.test(time) &&
        typeof id === 'string' && /^\d{1,19}$/.test(id)) return [time,id]
  } catch { /* malformed cursor */ }
  throw new Problem('Invalid history cursor')
}

export async function history(run, account, limit = 20, cursor) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Problem('Invalid page size')
  const [time,id] = cursor === undefined ? [null,null] : decode(cursor,run,account)
  const { rows } = await pool.query(`SELECT e.entry_id,e.posted_at::text AS stamp,
    e.amount,e.currency,e.side,e.journal,j.payment FROM entries e
    JOIN journals j ON j.run=e.run AND j.id=e.journal
    WHERE e.run=$1 AND account_id=$2 AND j.sealed
    AND ($3::timestamptz IS NULL OR (e.posted_at,e.entry_id)<($3::timestamptz,$4::bigint))
    ORDER BY e.posted_at DESC,e.entry_id DESC LIMIT $5`, [run,account,time,id,limit+1])
  const page = rows.slice(0,limit).map(r => ({...r,amount:Number(r.amount)}))
  const last = page.at(-1)
  const next = rows.length > limit
    ? Buffer.from(JSON.stringify([run,account,last.stamp,last.entry_id])).toString('base64url') : null
  return {page,next}
}
