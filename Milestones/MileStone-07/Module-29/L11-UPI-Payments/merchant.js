import { one, requireThat } from './ledger.js'

export async function receive(c, p) {
  const receipt = 'C' + p.payment.slice(1)
  await c.query("INSERT INTO receipts VALUES($1,$2,$3,'M17','INR',$4,$5)", [
    p.run,
    receipt,
    p.payment,
    p.amount,
    p.binding
  ])
  return { receipt, attempt: p.attempt, paise: p.amount, binding: p.binding }
}

export function verify(r, b) {
  if (!r) return 'unknown'
  if (r.merchant !== 'M17' || r.currency !== 'INR' || r.paise !== b.due) return 'review'
  if (!r.binding) return 'unassigned'
  return r.binding === b.booking ? 'matched' : 'review'
}

export async function handleMerchant(c, b, { action, receipt, event, desk = 'counter' }) {
  const ids = [b.run, receipt]
  const r = await one(c, 'SELECT * FROM receipts WHERE run=$1 AND receipt=$2 FOR UPDATE', ids)
  requireThat(r, 'Missing receipt')
  if (action === 'notify') {
    requireThat(/^E[0-9]{1,5}$/.test(event))
    const saved = await one(
      c,
      "INSERT INTO notices(run,source,event,receipt) VALUES($1,'merchant-feed',$2,$3) ON CONFLICT DO NOTHING RETURNING event",
      [b.run, event, receipt]
    )
    if (saved) return { event, receipt, state: 'received' }
    const row = await one(
      c,
      "UPDATE notices SET conflict=conflict OR receipt<>$3 WHERE run=$1 AND source='merchant-feed' AND event=$2 RETURNING *",
      [b.run, event, receipt]
    )
    return { event, receipt: row.receipt, state: row.conflict ? 'conflict' : 'repeat' }
  }
  const verdict = verify(r, b)
  if (verdict !== 'matched') return { receipt, state: verdict }
  const a = await one(c, 'SELECT * FROM allocations WHERE run=$1 AND booking=$2', [
    b.run,
    b.booking
  ])
  if (action === 'allocate') {
    requireThat(/^[a-zA-Z0-9]{1,20}$/.test(desk))
    if (a)
      return {
        receipt,
        state: a.receipt === receipt ? 'already allocated' : 'occupied',
        desk: a.desk
      }
    await c.query('INSERT INTO allocations VALUES($1,$2,$3,$4)', [b.run, b.booking, receipt, desk])
    return { receipt, state: 'allocated', desk }
  }
  requireThat(a && a.receipt !== receipt, 'Only a verified excess can be returned')
  if (action === 'refund') {
    await c.query("INSERT INTO refunds VALUES($1,$2,'requested') ON CONFLICT DO NOTHING", ids)
    return await one(c, 'SELECT receipt,state FROM refunds WHERE run=$1 AND receipt=$2', ids)
  }
  throw Error('Unknown merchant action')
}

export function totals(b, { receipts, refunds, allocations }) {
  let linked = 0,
    unassigned = 0,
    returned = 0,
    review = 0
  for (const r of receipts) {
    const verdict = verify(r, b)
    if (verdict === 'matched') linked += r.paise
    else if (verdict === 'unassigned') unassigned += r.paise
    else review += r.paise
    if (refunds.some((f) => f.receipt === r.receipt && f.state === 'posted')) returned += r.paise
  }
  return {
    due: b.due,
    linked,
    allocated: allocations.length * b.due,
    unassigned,
    review,
    returned,
    excess: Math.max(0, linked - returned - b.due)
  }
}
