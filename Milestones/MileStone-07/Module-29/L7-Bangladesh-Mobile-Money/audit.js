import { isDeepStrictEqual as equal } from 'node:util'
import { seed } from './fixtures.js'
import { reconstruct } from './reconstruction.js'
import { Problem } from './db.js'

function verify(condition, reason) {
  if (!condition) throw new Problem(reason, 422)
}
const map = (items, key, value) => Object.fromEntries(items.map((x) => [x[key], x[value]]))
const sum = (values) => values.reduce((a, b) => a + b, 0)

export function coverage(v) {
  const owed = sum(v.accounts.filter((x) => x.kind === 'liability').map((x) => x.balance))
  const known =
    v.statements.length === 2 &&
    ['bank', 'securities'].every((source) =>
      v.statements.some((s) => s.source === source && s.cutoff === v.tick)
    )
  if (!known) return { owed, status: 'unknown' }
  const backing = sum(v.statements.map((s) => s.amount))
  return {
    owed,
    backing,
    gap: Math.max(0, owed - backing),
    status: backing >= owed ? 'covered' : 'short'
  }
}

function validate(v) {
  const { funds, cash } = seed(v.fixture)
  const kinds = map(v.accounts, 'id', 'kind')
  const total = sum(Object.values(funds))
  const zero = { balances: {}, covered: [] }
  for (const id of ['BACKING', ...Object.keys(funds)]) {
    verify(kinds[id] === (id === 'BACKING' ? 'asset' : 'liability'), 'Account kind')
    zero.balances[id] = 0
  }
  const used = new Set()
  verify(
    v.accounts.every((a) => a.currency === 'BDT'),
    'Wrong account currency'
  )
  for (const name of [
    'accounts',
    'drawers',
    'exchanges',
    'instructions',
    'journals',
    'entries',
    'events',
    'attempts',
    'receipts',
    'claims'
  ])
    verify(
      v[name].every((row) => row.run === v.run),
      'Mixed run evidence'
    )
  verify(
    v.instructions.length === v.journals.length && v.receipts.length === v.journals.length - 1,
    'Missing posting evidence'
  )
  const grouped = v.journals.map((j) => {
    const t = v.instructions.find((t) => t.payment === j.payment)
    verify(
      t && t.currency === 'BDT' && j.sealed && j.currency === 'BDT' && t.fee === 0,
      'Journal terms'
    )
    verify(!used.has(t.order_id), 'Duplicate exchange')
    used.add(t.order_id)
    let expected
    if (t.payment === 'OPEN') {
      verify(
        t.order_id === 'OPEN' &&
          t.payer === 'BACKING' &&
          t.amount === total &&
          t.recipient === null,
        'Opening terms'
      )
      expected = [
        ['BACKING', 'D', total],
        ...Object.entries(funds)
          .filter(([, n]) => n)
          .map(([k, n]) => [k, 'C', n])
      ]
    } else {
      const x = v.exchanges.find((x) => x.id === t.order_id)
      verify(x && ['posted', 'completed', 'unresolved'].includes(x.state), 'Missing exchange')
      const incoming = ['in', 'sell'].includes(x.kind)
      const from = incoming ? 'AGENT' : x.customer,
        to = incoming ? x.customer : 'AGENT'
      const actor = x.kind === 'out' ? x.customer : 'AGENT'
      verify(
        t.payer === from && t.recipient === to && t.amount === x.amount && t.caller_id === actor,
        'Wrong instruction or recipient'
      )
      verify(
        v.receipts.some((r) => r.payment === j.payment && r.exchange === x.id) &&
          v.claims.some(
            (k) =>
              k.exchange === x.id &&
              k.actor === actor &&
              k.operation === x.kind &&
              v.attempts.some(
                (a) =>
                  a.exchange === x.id &&
                  a.actor === actor &&
                  a.key === k.key &&
                  a.operation === k.operation
              )
          ) &&
          v.events.some(
            (e) =>
              e.exchange === x.id &&
              e.action === 'authorize' &&
              e.actor === (x.kind === 'buy' ? 'DIST' : actor)
          ) &&
          v.events.some((e) => e.exchange === x.id && e.action === 'post'),
        'Missing witness'
      )
      expected = [
        [from, 'D', x.amount],
        [to, 'C', x.amount]
      ]
    }
    const entries = v.entries.filter((e) => e.journal === j.id)
    verify(
      entries.every(
        (e) => e.currency === 'BDT' && Number.isSafeInteger(e.amount) && e.amount > 0
      ) && equal(entries.map((e) => [e.account_id, e.side, e.amount]).sort(), expected.sort()),
      'Wrong journal legs'
    )
    return { id: j.id, entries }
  })
  verify(
    used.has('OPEN') && sum(grouped.map((j) => j.entries.length)) === v.entries.length,
    'Incomplete history'
  )
  const held = Object.fromEntries(Object.keys(cash).map((id) => [id, 0]))
  const pending = { ...held }
  for (const x of v.exchanges) {
    const last = v.events
      .filter((e) => e.exchange === x.id && !e.action.startsWith('refused: '))
      .at(-1)
    verify(last?.state === x.state, 'Missing state evidence')
    const input = ['in', 'sell'].includes(x.kind)
    const [src, dst] = input ? [x.customer, x.drawer] : [x.drawer, x.customer]
    verify(
      used.has(x.id) === ['posted', 'completed', 'unresolved'].includes(x.state),
      'Posting omitted'
    )
    if (['reserved', 'custody', 'posted', 'unresolved'].includes(x.state)) held[src] += x.amount
    if (x.state === 'custody') pending[dst] += x.amount
    if (x.state === 'completed') {
      verify(
        v.events.some((e) => e.exchange === x.id && e.action === (input ? 'accept' : 'report')),
        'Missing custody evidence'
      )
      cash[src] -= x.amount
      cash[dst] += x.amount
    }
  }
  verify(
    equal(pending, map(v.drawers, 'id', 'pending')) &&
      equal(held, map(v.drawers, 'id', 'held')) &&
      equal(cash, map(v.drawers, 'id', 'cash')),
    'Drawer mismatch'
  )
  const { balances, applied } = reconstruct(zero, grouped, kinds)
  verify(equal(balances, map(v.accounts, 'id', 'balance')), 'Balance mismatch')
  return { balances, covered: applied, grouped, kinds }
}

export function prepareAudit(base, target) {
  verify(
    base.run === target.run && base.fixture === target.fixture && base.tick <= target.tick,
    'Wrong cutoff'
  )
  const start = validate(base),
    end = validate(target)
  for (const table of [
    'instructions',
    'entries',
    'journals',
    'claims',
    'attempts',
    'receipts',
    'events'
  ])
    for (const row of base[table])
      verify(
        target[table].some((r) => equal(r, row)),
        'Covered evidence changed'
      )
  return { checkpoint: { balances: start.balances, covered: start.covered }, ...end }
}

export function audit(base, target = base) {
  const { checkpoint, balances, grouped, kinds } = prepareAudit(base, target)
  const replay = reconstruct(checkpoint, grouped, kinds)
  verify(equal(replay.balances, balances), 'Checkpoint mismatch')
  const refusals = target.events.filter((e) => e.action.startsWith('refused: '))
  return {
    balances,
    applied: replay.applied.length,
    coverage: coverage(target),
    summary: {
      requests: target.exchanges.length,
      postAttempts: target.attempts.length,
      completed: target.exchanges.filter((x) => x.state === 'completed').length,
      refusedActions: refusals.length,
      refusedExchanges: new Set(refusals.map((e) => e.exchange)).size
    },
    unresolved: target.exchanges
      .filter((x) => ['unresolved', 'posted', 'custody'].includes(x.state))
      .map((x) => x.id)
  }
}
