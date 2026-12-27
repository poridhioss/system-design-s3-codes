import { PRICE, InputError, observation, requireFields } from './records.js'

// The keys are stable classroom selectors. They are not credentials.
// All shop cases expose identical controls at each observation time.
const cases = new Map([
  ['V7K', 'credited'], ['R2J', 'previous'], ['Q8D', 'waiting'],
  ['N4H', 'failed'], ['T9A', 'late'], ['F3W', 'fulfilled'],
  ['B6L', 'remittance']
])
const shopPrompt = 'Mina shows a receipt for ৳500. Sami saw no alert. Can he hand over the charger?'
const choices = {
  shop: ['release', 'check', 'withhold', 'charge-again'],
  remittance: ['available', 'check', 'send-again']
}
export function listCases() {
  return [...cases].map(([caseId, variant]) => {
    const kind = variant === 'remittance' ? 'remittance' : 'shop'
    return {
      caseId, kind, prompt: kind === 'shop' ? shopPrompt :
        'The sender sees Complete. Can the recipient spend the money yet?',
      choices: [...choices[kind]], seconds: [0, 30, 90]
    }
  })
}

function shop(variant) {
  const terms = { orderId: 'M42', recipient: 'Sami', reference: 'P17', amount: PRICE, currency: 'BDT' }
  const old = variant === 'previous'
  const pending = ['waiting', 'late', 'failed'].includes(variant)
  const failed = variant === 'failed'
  const status = failed ? 'confirmed-failure' : variant === 'waiting' ? 'unresolved' : 'credited'
  const order = variant === 'fulfilled' ? 'fulfilled' : 'open'
  return [
    ['receipt', 'Customer', 'Mina’s selected receipt', 'Wallet history', 'receipt', {
      ...terms, ...(old && { reference: 'P11', orderId: 'M38' }),
      issuedAt: old ? '2026-12-24T03:00:00Z' : '2026-12-25T03:00:00Z'
    }],
    ['order', 'Merchant', 'Order and handover log', 'Sami’s shop', order,
      { ...terms, used: order === 'fulfilled', earlier: { reference: 'P11', orderId: 'M38', fulfilled: true } }],
    ['attempt', 'Customer', 'Today’s payment attempt', 'Mina’s account', 'debited',
      { ...terms, before: 120_000, after: 70_000 }],
    ['lookup', 'Merchant', 'Merchant history', 'Merchant account', pending ? 'lookup-unavailable' : 'credited', terms],
    ['inquiry', 'Institutional teaching view', 'Status inquiry', 'Payment participants', status,
      { ...terms, ...(failed && { customerDebited: true, merchantReceived: false, reversal: 'expected' }) }, 1],
    ['followup', 'Customer', 'Later account entry', 'Mina’s account', failed ? 'return-posted' : 'no-return-observed',
      { ...terms, ...(failed && { reference: 'R19', originalReference: 'P17', before: 70_000, after: 120_000 }) }, 2]
  ]
}
function remittance() {
  const terms = { reference: 'X31', amount: 200_000, currency: 'BDT' }
  return [
    ['funding', 'Sender', 'Funding receipt', 'Sending bank', 'bank-funded',
      { ...terms, funding: 'Sender deposit', amountBasis: 'Expected recipient amount after conversion' }],
    ['sender', 'Sender', 'Sending service', 'Transfer service', 'sent-to-bank', { ...terms, display: 'Complete' }],
    ['bank', 'Recipient', 'Receiving bank history', 'Recipient bank', 'under-review', terms, 1],
    ['posting', 'Recipient', 'Later available balance', 'Recipient bank', 'available',
      { ...terms, before: 50_000, after: 250_000 }, 2]
  ]
}

// A pure rule over selected records. There is no side effect or fulfillment endpoint.
export function assessShop({ order, receipt, lookup, inquiry, followup }) {
  const match = row => ['recipient', 'reference', 'amount', 'currency', 'orderId']
    .every(key => row[key] === order[key])
  if (order && (order.effect !== 'open' || order.used)) {
    return ['withhold', 'This order was already fulfilled.', 'Show the original handover record.']
  }
  if (followup?.effect === 'return-posted') {
    return ['withhold', 'A credit back to Mina is posted for this attempt.', 'Match the return to the original debit.']
  }
  if (inquiry?.effect === 'confirmed-failure') {
    return ['withhold', 'The covered merchant payment failed after debit without merchant receipt.',
      'An automatic reversal is expected. Check Mina’s later account entry before reporting a return.']
  }
  const credit = inquiry ?? lookup
  if (!order) return ['check', 'The order and its fulfillment status are unknown.', 'Inspect the shop order.']
  if (credit?.effect === 'credited') {
    if (!match(credit)) return ['check', 'The credit does not match the open order.', 'Compare payee, references, currency and amount.']
    return ['release', 'The merchant credit matches the open, unused order.',
      'Hand over once and record fulfillment. A separate payout may follow.']
  }
  if (receipt && !match(receipt)) return ['check', 'The selected receipt cannot establish payment for this order.',
    'Use today’s reference to check the merchant record.']
  if (credit) return ['check', 'The lookup has no conclusive result. Neither failure nor a return is established.',
    inquiry ? 'Keep the case open for resolution. Avoid a second charge.' : 'Inspect the later status inquiry.']
  return ['check', 'A customer receipt or debit alone cannot prove merchant credit.', 'Check the merchant account.']
}

function assessRemittance({ funding, sender, bank, posting }) {
  if (posting) return ['available', 'The recipient bank reports an available credit.', 'Match the reference with the transfer.']
  if (bank) return ['check', 'The receiving bank has not confirmed availability.', 'Inspect the later available balance.']
  if (sender) return ['check', 'Complete describes sending to the bank.', 'Check the recipient bank’s record.']
  if (funding) return ['check', 'Funding a transfer does not prove delivery.', 'Check what the transfer service completed.']
  return ['check', 'The label does not identify what finished.', 'Inspect the sending service record.']
}

export function investigate(input) {
  requireFields(input, ['caseId', 'step', 'evidence'], ['choice', 'hint', 'explain'])
  const { caseId, step, evidence, choice, hint = 0, explain = false } = input
  const info = listCases().find(c => c.caseId === caseId)
  if (typeof explain !== 'boolean' || !info || !Number.isInteger(step) || step < 0 || step >= info.seconds.length ||
      !Array.isArray(evidence) || evidence.length > 6 || new Set(evidence).size !== evidence.length ||
      ![0, 1, 2].includes(hint) || (choice !== undefined && !info.choices.includes(choice))) {
    throw new InputError('Check the case, observation step, evidence list, hint or choice.')
  }
  const isShop = info.kind === 'shop'
  const fixtures = isShop ? shop(cases.get(caseId)) : remittance()
  const visible = fixtures.filter(row => (row[6] ?? 0) <= step)
  const options = visible.map(([key, view, label]) => ({ id: caseId + '/' + key, view, label }))
  const selected = {}
  const records = evidence.map(id => {
    const index = options.findIndex(option => option.id === id)
    if (index < 0) throw new InputError('Select an available record from this case and observation time.')
    const [key, view, , owner, effect, fields, at = 0] = visible[index]
    const record = observation(owner, fields.reference, effect, fields.amount, info.seconds[at], { id, view, ...fields })
    selected[key] = record
    return record
  })
  const result = { ...info, step, unit: 'poisha', options, records }
  const [action, reason, next] = isShop ? assessShop(selected) : assessRemittance(selected)
  if (isShop) result.scope = 'Fictional NPSB Bangla QR merchant payment, one full payment per order'
  if (hint) result.hint = hint === 1 ? reason : next
  if (choice !== undefined || explain) {
    const repeat = choice === 'charge-again' || choice === 'send-again'
    result.feedback = {
      supported: choice === undefined ? null : choice === action, action, reason, next,
      consequence: choice === undefined ? 'Compare the records before choosing.' : repeat ? 'Another attempt could create a second payment.' :
        choice === action ? 'Your decision fits the selected evidence.' : 'Reconsider which record supports this decision.'
    }
  }
  return result
}
