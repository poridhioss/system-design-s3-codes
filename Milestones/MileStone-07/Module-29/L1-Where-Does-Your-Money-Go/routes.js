import { observation, PRICE, settle } from './records.js'

// A delta belongs to the named measure only. Never add credit limits to deposits.
function event(owner, effect, note, changes = []) {
  return { owner, effect, note, changes }
}
function change(account, before, delta) {
  return { account, before, delta, after: before + delta }
}
function card(credit) {
  const measure = credit ? 'Mina available credit' : 'Mina available deposit'
  const booked = credit ? 'Mina card debt' : 'Mina booked deposit'
  return [
    event('Shop terminal', 'request', 'The merchant asks its acquirer for approval.'),
    event('Card network', 'instruction', 'The network routes the request to the issuer.'),
    event('Issuer', 'hold', 'The hold reduces availability once.', [
      change(measure, 120_000, -PRICE), change('Held', 0, PRICE)
    ]),
    event('Acquirer', 'capture', 'The merchant submits the approved purchase for capture.'),
    event('Issuer', 'posting', 'Posting replaces the hold. Available funds do not fall again.', [
      change('Held', PRICE, -PRICE), change(measure, 70_000, 0),
      change(booked, credit ? 0 : 120_000, credit ? PRICE : -PRICE)
    ]),
    event('Merchant processor', 'payment-recorded', 'The shop still needs a separate record to prove bank payout.')
  ]
}

const definitions = [
  ['cash', 'Cash', 'Physical notes', [
    event('Mina', 'handover', 'Mina gives Sami one note.', [change('Mina cash', 120_000, -PRICE)]),
    event('Sami', 'received', 'Sami counts the cash in the drawer.', [change('Shop cash', 20_000, PRICE)])
  ]],
  ['wallet', 'Mobile money', 'Wallet balance', [
    event('Mina', 'instruction', 'Mina checks the shop name and confirms the payment.'),
    event('Wallet provider', 'posting', 'Two wallet records change together in this example.', [
      change('Mina wallet', 120_000, -PRICE), change('Shop wallet', 20_000, PRICE)
    ]),
    event('Sami', 'verified', 'Sami matches the merchant credit to the open order.')
  ]],
  ['debit', 'Debit card', 'Deposit account', card(false)],
  ['credit', 'Credit card', 'Credit line', card(true)],
  ['bank', 'Same-bank transfer', 'Deposit account', [
    event('Mina', 'instruction', 'Mina instructs her bank to pay Sami.'),
    event('Bank A', 'posting', 'Both customers bank here. Their combined deposits stay constant.', [
      change('Mina deposit', 120_000, -PRICE), change('Shop deposit', 20_000, PRICE)
    ]),
    event('Sami', 'verified', 'The shop checks the incoming entry against its order.')
  ]],
  ['cash-in', 'Agent cash-in', 'Physical notes', [
    event('Agent', 'handover', 'The agent counts the notes. The wallet still needs a credit.', [
      change('Mina cash', 120_000, -PRICE), change('Agent drawer', 20_000, PRICE)
    ]),
    event('Wallet provider', 'posting', 'The agent exchanges electronic value for cash without a fee here.', [
      change('Agent balance', 100_000, -PRICE), change('Mina wallet', 0, PRICE)
    ])
  ]],
  ['payroll', 'Interbank payroll', 'Employer deposit', [
    event('Employer', 'instruction', 'An employer instructs Bank A to pay Mina at Bank B.'),
    event('Clearing system', 'clearing', 'The salary instruction is grouped with an opposing transfer.'),
    event('Settlement institution', 'net-settlement', 'The banks settle their net obligation.', []),
    event('Bank B', 'posting', 'Mina receives the full salary amount.', [change('Mina deposit', 0, 100_000)])
  ]]
]

export function listRoutes() {
  return definitions.map(([id, title, funding, steps]) => ({
    id, title, funding, kind: id === 'payroll' ? 'payroll' : id === 'cash-in' ? 'exchange' : 'purchase',
    currency: 'BDT', unit: 'poisha', amount: id === 'payroll' ? 100_000 : PRICE,
    participants: [...new Set(steps.map(s => s.owner))]
  }))
}

export function trace(id) {
  const route = listRoutes().find(r => r.id === id)
  if (!route) return null
  const steps = definitions.find(r => r[0] === id)[3]
  const clearing = id === 'payroll' ? settle({ currency: 'BDT', aToB: 100_000, bToA: 40_000 }) : null
  const records = steps.map(({ owner, effect, note, changes }, i) => {
    const amount = effect === 'net-settlement' ? clearing.settlement.amount : route.amount
    return observation(owner, id + '-01', effect, amount, i * 3,
      { step: i, note, changes: structuredClone(changes) })
  })
  return { ...route, records, ...(clearing && { clearing }) }
}
