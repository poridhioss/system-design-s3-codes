import { one, observe } from './ledger.js'

export function verify(bill, terms) {
  if (!terms) return 'unknown'
  if (
    !bill ||
    bill.merchant !== terms.recipient ||
    bill.currency !== terms.currency ||
    bill.amount !== terms.amount
  )
    return 'review'
  if (!terms.binding) return 'unassigned'
  return terms.binding === bill.binding ? 'matched' : 'review'
}

export async function allocate(c, run, bill, reference, worker, hooks = {}) {
  // Only the acquirer's committed feed populates this local credit history.
  const credit = await one(
    c,
    'SELECT terms FROM i29_shop.credits WHERE run=$1 AND reference=$2 FOR SHARE',
    [run, reference]
  )
  await hooks.ready?.(c.processID)
  const target = await one(c, 'SELECT * FROM i29_shop.bills WHERE run=$1 AND bill=$2 FOR UPDATE', [
    run,
    bill
  ])
  const refund = await one(c, 'SELECT refund FROM i29_shop.refunds WHERE run=$1 AND reference=$2', [
    run,
    reference
  ])
  if (refund) return { status: 'review' }
  const verdict = verify(target, credit?.terms)
  if (verdict !== 'matched') return { status: verdict }
  const saved = await one(
    c,
    'INSERT INTO i29_shop.allocations VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING worker',
    [run, reference, bill, worker]
  )
  if (!saved) {
    const previous = await one(
      c,
      'SELECT bill,reference,worker FROM i29_shop.allocations WHERE run=$1 AND (bill=$2 OR reference=$3)',
      [run, bill, reference]
    )
    return {
      status:
        previous.bill === bill && previous.reference === reference ? 'already allocated' : 'review',
      previous
    }
  }
  await observe(c, run, 'merchant', 'cashier', 'allocated', { reference, bill, worker })
  await hooks.beforeCommit?.()
  return { status: 'allocated', worker }
}
