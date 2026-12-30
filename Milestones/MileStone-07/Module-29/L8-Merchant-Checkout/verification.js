// The connector supplies provider evidence. Never trust payment fields from the browser.
export function verify(order, attempt, result) {
  if (result.error) return 'unknown'
  if (
    result.account !== 'gateway/BMT' ||
    result.merchant !== order.merchant ||
    result.order !== order.id ||
    result.attempt !== attempt.id ||
    !result.ref ||
    (attempt.provider_id && result.ref !== attempt.provider_id) ||
    !Number.isSafeInteger(result.amount) ||
    result.amount !== order.amount ||
    result.currency !== order.currency
  )
    return 'review'

  if (result.state === 'captured') return result.capture && result.receipt ? 'captured' : 'review'
  if (result.capture || result.receipt) return 'review'
  // Only this simulator guarantees that failed is definitive.
  return ['created', 'processing', 'authorized', 'failed'].includes(result.state)
    ? result.state
    : 'unknown'
}
