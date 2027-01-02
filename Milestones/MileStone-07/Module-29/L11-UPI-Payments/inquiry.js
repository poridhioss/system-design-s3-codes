// The caller has already authenticated the participant and scoped the lookup.
// No inquiry can issue a payment or infer failure from a missing answer.
export function next({ original, reference, status, outstanding, permitted }) {
  if (!original || reference !== original) return 'review'
  if (status === 'credited' || status === 'failed') return status
  if (status !== 'pending') return 'review'
  if (outstanding) return 'join'
  return permitted ? 'check' : 'pending'
}
