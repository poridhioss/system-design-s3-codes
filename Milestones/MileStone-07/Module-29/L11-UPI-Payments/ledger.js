import { Problem } from './db.js'
export async function one(c, sql, params) {
  return (await c.query(sql, params)).rows[0]
}
export function requireThat(ok, message = 'Action unavailable') {
  if (!ok) throw new Problem(message, 409)
}
// The same amount is attached to both sides of each local entry.
export async function post(c, p, owner, effect) {
  const payer = owner === 'remitter'
  const account = payer ? p.account : 'M17'
  const direction = (effect === 'sale') === payer ? -1 : 1
  const debit = direction < 0 ? account : 'clearing'
  const credit = direction < 0 ? 'clearing' : account
  requireThat(Number.isSafeInteger(p.amount) && p.amount > 0)
  const inserted = await one(
    c,
    'INSERT INTO journal VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING payment',
    [p.run, p.payment, owner, effect, debit, credit, p.amount]
  )
  requireThat(inserted, 'Effect already posted')
  const updated = await one(
    c,
    'UPDATE accounts SET balance=balance+$3 WHERE run=$1 AND account=$2 AND balance+$3>=0 RETURNING balance',
    [p.run, account, direction * p.amount]
  )
  requireThat(updated, 'Insufficient balance')
  return { account, paise: p.amount, balance: updated.balance }
}
