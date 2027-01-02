import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { pool, setup, transaction } from './db.js'
import { post } from './ledger.js'
import { verify } from './merchant.js'
import { fresh, command } from './scenarios.js'
import { view } from './evidence.js'
import { discover, route } from './routing.js'
import { next } from './inquiry.js'
import { service } from './server.js'
import { reader } from './lookup.js'

const send = (t, action, fields = {}) => command(t, { action, ...fields })
const pay = (t, key = 'A1') => send(t, 'pay', { key })
const select = (t, app = 'Paytm', account = 'A') => send(t, 'select', { app, account })
const audit = (t) => view(t, 'audit')
const ask = (t, action = 'ask', reference = 'N1') => send(t, action, { payment: 'P1', reference })
const act = (t, action, receipt = 'C1', extra = {}) => send(t, action, { receipt, ...extra })
const notice = (t, event, receipt) => act(t, 'notify', receipt, { event })
async function advance(t, n, payment = 'P1') {
  let last
  for (let i = 0; i < n; i++) last = await send(t, 'step', { payment })
  return last
}
async function start(options = {}, n = 0) {
  const { operator: t } = await fresh(options)
  await pay(t)
  await advance(t, n)
  return t
}
async function pair(unlink = false) {
  const t = await start({ policy: 'independent', fault: 'lost', unlink }, 4)
  await select(t)
  await pay(t, 'A2')
  await advance(t, 5, 'P2')
  await advance(t, 1)
  return t
}
const bank = async (t) => (await view(t, 'bank')).accounts.find((a) => a.account === 'A').balance
const run = async (t) =>
  (await pool.query('SELECT run FROM access_keys WHERE token=$1', [t])).rows[0].run
before(setup)
after(() => pool.end())

describe('Address and route', { timeout: 30000 }, () => {
  test('device discovery and two roles at one institution', () => {
    assert.deepEqual(discover('PhonePe', 'other-device'), [])
    assert.equal(discover('Paytm', 'riya-device').length, 2)
    const shared = route('PhonePe', 'A', 'godhuli@direct')
    assert.equal(shared.payeePSP, shared.beneficiary)
  })
  test('reset keeps earlier history intact', async () => {
    const t = await start({}, 2)
    const other = await start()
    assert.equal(await bank(other), 150000)
    assert.equal(await bank(t), 100000)
  })
  test('app changes PSP and handle without moving money', async () => {
    const { operator: t } = await fresh()
    const a = await select(t, 'PhonePe'),
      b = await select(t)
    assert.notEqual(a.payerPSP, b.payerPSP)
    assert.notEqual(a.payerAddress, b.payerAddress)
    assert.equal(a.remitter, b.remitter)
    assert.deepEqual((await audit(t)).journal, [])
  })
  test('selected route restores independently of later phone and PSP activity', async () => {
    const t = await start({}, 1)
    const cursor = (await audit(t)).seq
    await select(t)
    assert.equal((await audit(t)).selected.app, 'Paytm')
    assert.equal((await view(t, 'audit', cursor)).selected.app, 'PhonePe')
    assert.equal((await view(t, 'PaytmPSP')).trace.length, 0)
    assert.equal((await view(t, 'PhonePePSP')).trace.length, 2)
  })
  test('same app can choose a different bank', async () => {
    const { operator: t } = await fresh()
    const a = await select(t),
      b = await select(t, 'Paytm', 'B')
    assert.equal(a.payerPSP, b.payerPSP)
    assert.notEqual(a.remitter, b.remitter)
    await pay(t)
    await advance(t, 2)
    assert.equal(await bank(t), 150000)
  })
  test('a second PSP can resolve the same merchant', async () => {
    const { operator: t } = await fresh()
    const a = await select(t)
    await send(t, 'select', { app: 'Paytm', account: 'A', address: 'godhuli@jetty' })
    const b = (await pay(t)).path
    assert.notEqual(a.payeePSP, b.payeePSP)
    assert.equal(a.beneficiary, b.beneficiary)
    assert.equal(a.merchant, b.merchant)
  })
  test('unknown destination and a known wrong payee both stop before debit', async () => {
    const { operator: t } = await fresh()
    for (const address of ['nobody', 'tea@riverbank'])
      await assert.rejects(send(t, 'pay', { key: 'A1', address }))
    assert.equal((await audit(t)).payments.length, 0)
  })
  test('concurrent admission and changed intent', async () => {
    const { operator: t } = await fresh()
    const calls = await Promise.all([pay(t), pay(t)])
    assert.deepEqual(calls.map((x) => x.action).sort(), ['authorized', 'retry'])
    await select(t)
    await assert.rejects(pay(t), /Changed/)
    await assert.rejects(pay(t, 'A2'), /original/)
  })
})

describe('Commit boundaries and inquiries', { timeout: 60000 }, () => {
  test('historical read keeps the first debit separate from later credit', async () => {
    const t = await start({}, 2)
    const frame = await audit(t)
    await advance(t, 3)
    assert.deepEqual(await view(t, 'audit', frame.seq), frame)
    assert.equal(frame.journal.length, 1)
    assert.equal(frame.receipts.length, 0)
    assert.equal((await audit(t)).journal.length, 2)
    assert.equal(await bank(t), 100000)
    await assert.rejects(advance(t, 1))
  })
  test('a rolled-back posting leaves neither entry nor debit', async () => {
    const t = await start({}, 1)
    const id = await run(t)
    await assert.rejects(
      transaction(async (c) => {
        const p = (await c.query('SELECT * FROM payments WHERE run=$1', [id])).rows[0]
        await post(c, p, 'remitter', 'sale')
        throw Error('interrupt')
      }),
      /interrupt/
    )
    assert.equal(
      (await pool.query('SELECT count(*)::int n FROM journal WHERE run=$1', [id])).rows[0].n,
      0
    )
    await advance(t, 1)
    assert.equal(await bank(t), 100000)
  })
  test('insufficient funds roll back the second debit', async () => {
    const { operator: t } = await fresh({ policy: 'independent' })
    await select(t, 'PhonePe', 'B')
    await pay(t)
    await advance(t, 2)
    await select(t, 'Paytm', 'B')
    await pay(t, 'A2')
    await advance(t, 1, 'P2')
    assert.equal((await advance(t, 1, 'P2')).action, 'insufficient funds')
    await assert.rejects(advance(t, 1, 'P2'))
    assert.equal((await audit(t)).journal.length, 1)
  })
  test('original reference required even for a cached success', () => {
    for (const reference of [undefined, 'N2'])
      assert.equal(next({ original: 'N1', reference, status: 'credited' }), 'review')
    assert.equal(
      next({ original: 'N1', reference: 'N1', status: 'pending', permitted: false }),
      'pending'
    )
  })
  test('inquiry shares work and never treats silence as failure', async () => {
    const t = await start({ fault: 'lost' }, 2)
    assert.equal((await ask(t, 'ask', 'N2')).state, 'review')
    const states = await Promise.all([ask(t), ask(t)])
    assert.deepEqual(states.map((s) => s.state).sort(), ['check', 'join'])
    await assert.rejects(ask(t, 'answer', 'N2'))
    assert.equal((await ask(t, 'answer')).state, 'pending')
    await advance(t, 2)
    assert.equal((await ask(t)).state, 'check')
    assert.equal((await ask(t, 'answer')).state, 'credited')
    assert.equal((await ask(t)).state, 'credited')
    assert.equal((await view(t, 'merchant')).receipts.length, 0)
    assert.equal((await view(t, 'bank')).entries.length, 1)
  })
  test('the ordinary reply can beat an outstanding inquiry', async () => {
    const t = await start({}, 2)
    await ask(t)
    await advance(t, 2)
    assert.equal((await ask(t, 'answer')).state, 'credited')
    await assert.rejects(ask(t, 'answer'))
    assert.equal((await audit(t)).inquiries.length, 0)
  })
  test('confirmed noncredit reverses once', async () => {
    const t = await start({ fault: 'reject' }, 3)
    await ask(t)
    assert.equal((await ask(t, 'answer')).state, 'failed')
    assert.equal(await bank(t), 100000)
    await advance(t, 1)
    assert.equal(await bank(t), 150000)
    await assert.rejects(advance(t, 1))
    assert.equal((await view(t, 'receiver')).entries.length, 0)
  })
  test('blind run hides the outcome and blocks mutations before decision', async () => {
    const { operator: t } = await fresh({ mode: 'investigate' })
    await assert.rejects(audit(t))
    await assert.rejects(view(t, 'bank', 2))
    await assert.rejects(advance(t, 1))
    assert.equal((await view(t, 'PhonePe')).history[0].result, 'pending')
    assert.equal((await view(t, 'bank')).seq, undefined)
    assert.equal((await view(t, 'merchant')).receipts.length, 0)
    await send(t, 'decide', { choice: 'check beneficiary' })
    assert.ok(['silent', 'debited'].includes((await audit(t)).payments[0].phase))
  })
  test('different runs never share a status request', async () => {
    const a = await start({}, 4),
      b = await start()
    const r = reader({ delay: 1 })
    const ids = await Promise.all([run(a), run(b)])
    assert.deepEqual(await Promise.all(ids.map((id) => r.read(id, 'N1'))), ['credited', 'pending'])
    assert.equal(r.count(), 2)
  })
})

describe('Receipts and allocation', { timeout: 60000 }, () => {
  test('mismatched terms require review', () => {
    const r = { merchant: 'M17', currency: 'INR', paise: 50000, binding: 'O17' }
    for (const delta of [
      { merchant: 'M22' },
      { currency: 'BDT' },
      { paise: 1 },
      { binding: 'O18' }
    ])
      assert.equal(verify({ ...r, ...delta }, { booking: 'O17', due: 50000 }), 'review')
  })
  test('repeated delivery and a different event preserve one receipt', async () => {
    const t = await start({}, 5)
    assert.equal((await notice(t, 'E1')).state, 'received')
    assert.equal((await notice(t, 'E1')).state, 'repeat')
    await notice(t, 'E2')
    const m = await view(t, 'merchant')
    assert.equal(m.notices.length, 2)
    assert.equal(m.totals.linked, 50000)
  })
  test('two distinct payments, reverse arrival and a conflicting event', async () => {
    const t = await pair()
    assert.equal(await bank(t), 50000)
    assert.equal((await view(t, 'PhonePe')).history.length, 1)
    assert.equal((await view(t, 'Paytm')).history.length, 1)
    assert.equal((await view(t, 'myupi')).history.length, 2)
    await notice(t, 'E1', 'C2')
    const conflict = await notice(t, 'E1', 'C1')
    assert.equal(conflict.state, 'conflict')
    assert.equal(conflict.receipt, 'C2')
    const m = await view(t, 'merchant')
    assert.deepEqual(
      m.trace.slice(0, 2).map((e) => e.details.receipt),
      ['C2', 'C1']
    )
    assert.equal(m.totals.excess, 50000)
    const rows = (
      await pool.query(
        'SELECT owner,sum(paise)::int n FROM journal WHERE run=$1 GROUP BY owner ORDER BY owner',
        [await run(t)]
      )
    ).rows
    assert.deepEqual(rows, [
      { owner: 'beneficiary', n: 100000 },
      { owner: 'remitter', n: 100000 }
    ])
  })
  test('two desks compete for one booking', async () => {
    const t = await pair()
    const results = await Promise.all(
      ['C1', 'C2'].map((r, i) => act(t, 'allocate', r, { desk: 'D' + i }))
    )
    assert.deepEqual(results.map((r) => r.state).sort(), ['allocated', 'occupied'])
    assert.equal((await view(t, 'merchant')).totals.allocated, 50000)
  })
  test('missing link preserves money without attributing excess', async () => {
    const t = await pair(true)
    assert.equal((await act(t, 'allocate', 'C2')).state, 'unassigned')
    const { totals } = await view(t, 'merchant')
    assert.equal(totals.unassigned, 50000)
    assert.equal(totals.excess, 0)
    assert.equal(await bank(t), 50000)
  })
  test('return stages survive interruption and preserve both original credits', async () => {
    const t = await pair()
    await act(t, 'allocate')
    await assert.rejects(act(t, 'refund'))
    await act(t, 'refund', 'C2')
    await act(t, 'refund', 'C2')
    assert.equal(await bank(t), 50000)
    assert.equal((await act(t, 'return', 'C2')).state, 'sent')
    assert.equal(await bank(t), 50000)
    assert.equal((await view(t, 'merchant')).totals.excess, 50000)
    await act(t, 'return', 'C2')
    await assert.rejects(act(t, 'return', 'C2'))
    const m = await view(t, 'merchant')
    assert.equal(m.receipts.length, 2)
    assert.equal(m.totals.excess, 0)
    assert.equal(await bank(t), 100000)
  })
  test('shared provider order blocks another collection despite missing phone reply', async () => {
    const t = await start({ policy: 'protected', fault: 'lost' }, 3)
    assert.equal((await pay(t, 'A2')).state, 'pending')
    await advance(t, 2)
    await select(t)
    assert.equal((await pay(t, 'A2')).state, 'paid')
    assert.equal((await audit(t)).payments.length, 1)
  })
  test('a known receipt closes the independent admission window', async () => {
    const t = await start({ policy: 'independent', fault: 'lost' }, 5)
    await assert.rejects(pay(t, 'A2'), /known/)
  })
})

describe('HTTP isolation', { timeout: 30000 }, () => {
  test('merchant cannot view payer records, move money or reveal audit', async () => {
    const app = service().listen(0, '127.0.0.1')
    await once(app, 'listening')
    try {
      const api = (url, key, data) =>
        fetch('http://127.0.0.1:' + app.address().port + url, {
          headers: { Authorization: 'Bearer ' + key },
          method: data ? 'POST' : 'GET',
          body: JSON.stringify(data)
        })
      const { merchant, operator } = await (await api('/runs', null, {})).json()
      for (const role of ['bank', 'audit', 'myupi', 'PhonePe'])
        assert.equal((await api('/views/' + role, merchant)).status, 403)
      assert.equal((await api('/actions', merchant, { action: 'pay', key: 'A1' })).status, 403)
      assert.equal((await api('/views/merchant', merchant)).status, 200)
      assert.equal((await api('/actions', operator, { action: 'pay', pin: 'invalid' })).status, 400)
      assert.equal((await api('/views/bank', 'bad')).status, 403)
    } finally {
      app.close()
    }
  })
})
