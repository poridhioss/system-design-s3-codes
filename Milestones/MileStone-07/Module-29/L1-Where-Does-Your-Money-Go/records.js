// All BDT amounts are integer poisha. These clocks only order classroom observations.
export const PRICE = 50_000
export const DAY = '2026-12-25'

export class InputError extends Error {}

export function requireFields(input, required, optional = []) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      required.some(k => !Object.hasOwn(input, k)) ||
      Object.keys(input).some(k => ![...required, ...optional].includes(k))) {
    throw new InputError('Expected fields: ' + required.join(', ') +
      (optional.length ? '. Optional: ' + optional.join(', ') : ''))
  }
}

export function observation(owner, reference, effect, amount, seconds, details = {}) {
  const observedAt = new Date(Date.parse(DAY + 'T09:00:00+06:00') + seconds * 1000).toISOString()
  return { owner, reference, effect, amount, currency: 'BDT', observedAt, ...details }
}

// Each position is a change to an interbank balance, positive for the receiver.
export function settle(input) {
  requireFields(input, ['currency', 'aToB', 'bToA'])
  const { currency, aToB, bToA } = input
  if (currency !== 'BDT' || ![aToB, bToA].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isSafeInteger(aToB + bToA)) {
    throw new InputError('Use BDT and nonnegative whole poisha within the safe integer range, including the total.')
  }
  const gross = aToB + bToA
  const net = aToB - bToA
  const instructions = [
    observation('Bank B', 'AB1', 'credit-instruction', aToB, 0),
    observation('Bank A', 'BA1', 'credit-instruction', bToA, 1)
  ].filter(row => row.amount > 0)
  return {
    model: 'Two banks, one clearing cycle, no fees or returns',
    currency, unit: 'poisha', instructions, gross,
    customerCredits: instructions.map(r => observation(r.owner, r.reference, 'customer-credit', r.amount, 9)),
    positions: { A: bToA - aToB, B: net },
    settlement: net === 0 ? null : {
      from: net > 0 ? 'A' : 'B', to: net > 0 ? 'B' : 'A', amount: Math.abs(net)
    }
  }
}
