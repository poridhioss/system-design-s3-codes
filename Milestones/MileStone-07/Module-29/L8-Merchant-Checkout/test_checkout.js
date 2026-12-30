import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { pool, setup } from './db.js'
import { fresh, prepare, submit, admit, inquiry } from './checkout.js'
import { release } from './fulfillment.js'
import { history, reveal } from './evidence.js'
import { advance, expire, lookup, openSession } from './provider.js'
import { coordinator } from './connector.js'
import { ready, audit, extraCapture, race } from './experiments.js'
import { createApp } from './server.js'
import { wave } from './workload.js'

const crash = () => {
  throw Error('cut')
}
const id = 'P17'
async function fixture(scenario = 'after') {
  const run = await fresh()
  await prepare(run, id)
  await submit(run, id, scenario)
  return run
}
const reject = (promise) => assert.rejects(promise, { status: 409 })
describe('Merchant checkout', { timeout: 150000 }, () => {
  before(setup)
  after(() => pool.end())

  test('schema replays without erasing active orders', async () => {
    const run = await fresh()
    await setup()
    assert.equal((await history(run)).order.amount, 50000)
    await assert.rejects(pool.query('UPDATE orders SET amount=1 WHERE run=$1', [run]), /Immutable/)
  })
  test('same key, changed terms and overlapping admissions', async () => {
    const run = await fixture('decline')
    assert.equal(await admit(run, 'first'), id)
    const { merchant, id: order, amount, currency, seat } = (await history(run)).order
    await reject(admit(run, 'first', { merchant, id: order, amount: amount - 1, currency, seat }))
    await reject(admit(run, 'new'))
    await inquiry(run, id)
    assert.deepEqual(await Promise.all([admit(run, 'new'), admit(run, 'new')]), ['P18', 'P18'])
    await reject(admit(run, 'other'))
    await prepare(run, 'P18')
    await submit(run, 'P18', 'after')
    await inquiry(run, 'P18')
    assert.equal((await release(run)).decision.capture, 'C802')
  })
  test('competing fresh keys cannot admit two follow-up charges', async () => {
    const run = await fixture('decline')
    await inquiry(run, id)
    const group = await Promise.allSettled([admit(run, 'a'), admit(run, 'b')])
    assert.equal(group.filter((x) => x.status === 'fulfilled').length, 1)
    assert.equal((await history(run)).attempts.length, 2)
  })
  for (const supported of [true, false])
    test('lost session ID, merchant lookup ' + supported, async () => {
      const run = await fresh(supported)
      assert.equal(await prepare(run, id, true), null)
      assert.equal(await prepare(run, id), null)
      assert.equal((await inquiry(run, id)).verdict, 'unknown')
      const r = await inquiry(run, id, { by: 'merchant' })
      assert.equal(r.state, supported ? 'created' : 'unknown')
      assert.equal((await history(run)).attempts[0].provider_id, supported ? 'G17' : null)
      await reject(admit(run, 'replacement'))
      await reject(release(run))
    })
  test('same observations until inquiry, different submission order', async () => {
    const initial = []
    for (const mode of ['before', 'transit', 'after', 'decline', 'pending']) {
      const run = await fresh()
      await prepare(run, id)
      let atDisconnect
      const response = await submit(run, id, mode, {
        disconnect: async () => {
          atDisconnect = (await lookup(run, id)).state
        }
      })
      const view = await history(run)
      delete view.order.run
      initial.push(JSON.stringify([response, view]))
      if (mode === 'transit') assert.equal(atDisconnect, 'created')
      if (mode === 'after') assert.equal(atDisconnect, 'captured')
      assert.equal(
        (await inquiry(run, id)).state,
        {
          before: 'created',
          transit: 'captured',
          after: 'captured',
          decline: 'failed',
          pending: 'processing'
        }[mode]
      )
    }
    assert.equal(new Set(initial).size, 1)
  })
  test('crash before send leaves no posting and retry cannot invent payment', async () => {
    const run = await fresh()
    await prepare(run, id)
    await assert.rejects(submit(run, id, 'after', { beforeSend: crash }), /cut/)
    await submit(run, id, 'after')
    assert.equal((await audit(run)).gross, 0)
    await reject(admit(run, 'again'))
  })
  test('provider commits while merchant loses the response and rolls back verification', async () => {
    const run = await fresh()
    await prepare(run, id)
    await assert.rejects(submit(run, id, 'after', { afterProvider: crash }), /cut/)
    await assert.rejects(inquiry(run, id, { hooks: { beforeCommit: crash } }), /cut/)
    const a = await audit(run)
    assert.deepEqual(a.unobserved, ['C801'])
    assert.equal(a.merchant.observations.length, 0)
    await reject(release(run))
    assert.equal((await inquiry(run, id)).state, 'captured')
  })
  test('journal, balances and receipt roll back together', async () => {
    const run = await fixture('hold')
    await assert.rejects(advance(run, id, 'captured', { afterJournal: crash }), /cut/)
    const a = await audit(run)
    assert.ok(a.consistent)
    assert.equal(a.gross, 0)
    assert.equal((await lookup(run, id)).receipt, null)
  })
  test('simultaneous posting protects payer balance', async () => {
    const run = await fresh()
    const ids = ['P17', 'P18', 'P19', 'P20']
    for (const ref of ids) await openSession(run, ref)
    const batch = await Promise.allSettled(ids.map((ref) => advance(run, ref, 'captured')))
    assert.equal(batch.filter((x) => x.status === 'rejected' && x.reason.status === 409).length, 1)
    const a = await audit(run)
    assert.equal(a.wallet.payer, 0)
    assert.equal(a.entries.length, 6)
    assert.ok(a.consistent)
  })
  test('authorization does not release an order', async () => {
    const run = await fixture('hold')
    assert.equal((await inquiry(run, id)).state, 'authorized')
    await reject(release(run))
    await advance(run, id, 'captured')
    await inquiry(run, id)
    assert.ok((await release(run)).created)
  })
  test('definitive failure is terminal for this provider', async () => {
    const run = await fixture('decline')
    await reject(advance(run, id, 'captured'))
    assert.equal((await inquiry(run, id)).state, 'failed')
    await reject(release(run))
  })
  for (const fault of [
    'order',
    'amount',
    'currency',
    'account',
    'merchant',
    'reference',
    'attempt'
  ])
    test('withhold on wrong ' + fault, async () => {
      const run = await fixture()
      assert.equal((await inquiry(run, id, { fault })).verdict, 'review')
      await inquiry(run, id)
      await reject(release(run))
      await reject(admit(run, 'again'))
    })
  for (const fault of ['missing', 'timeout'])
    test(fault + ' is inconclusive', async () => {
      const run = await fixture()
      assert.equal((await inquiry(run, id, { fault })).state, 'unknown')
      await reject(release(run))
      await reject(admit(run, 'again'))
      assert.equal((await inquiry(run, id)).state, 'captured')
    })
  test('late processing cannot replace confirmed capture', async () => {
    const run = await fixture('pending')
    const late = await inquiry(run, id, {
      hooks: {
        observed: async () => {
          await advance(run, id, 'captured')
          await inquiry(run, id)
        }
      }
    })
    assert.equal(late.verdict, 'processing')
    assert.equal(late.state, 'captured')
    assert.ok((await release(run)).created)
  })
  test('parallel submissions, repeat observations, expired replies and lost release acknowledgement', async () => {
    const run = await fresh()
    await prepare(run, id)
    await Promise.all([submit(run, id, 'after'), submit(run, id, 'after')])
    const first = await inquiry(run, id)
    await expire(run, id)
    await advance(run, id, 'captured')
    const again = await inquiry(run, id)
    assert.equal(first.evidence.receipt, again.evidence.receipt)
    assert.equal(again.evidence.replayable, false)
    await release(run)
    const restarted = await release(run)
    assert.equal(restarted.created, false)
    const a = await audit(run)
    assert.deepEqual(restarted.decision, a.merchant.decision)
    assert.equal(a.merchant.captures.length, 1)
    assert.equal(a.journals.length, 1)
    assert.ok(a.consistent)
  })
  test('eligibility still matters after verification', async () => {
    const run = await ready()
    await pool.query('UPDATE orders SET eligible=false WHERE run=$1', [run])
    await reject(release(run))
  })
  for (const ending of ['commit', 'rollback'])
    test('writer A ' + ending, async () => {
      const r = await race(ending)
      assert.ok(r.blocked)
      assert.equal(r.insertedB, Number(ending === 'rollback'))
      assert.equal(r.decision.worker, ending === 'commit' ? 'A' : 'B')
      assert.ok((await audit(r.run)).consistent)
    })
  for (const issued of [false, true])
    test('distinct captures, already released ' + issued, async () => {
      const run = await ready()
      const prior = issued ? await release(run) : null
      assert.ok((await extraCapture(run)).review)
      const a = await audit(run)
      assert.equal(a.gross, 100000)
      assert.equal(a.merchant.captures.length, 2)
      assert.ok(a.consistent)
      if (issued) assert.deepEqual((await release(run)).decision, prior.decision)
      else await reject(release(run))
      await reject(admit(run, 'next'))
    })
  test('overlapping reads share only within scope and release a timed-out key', async () => {
    const reader = coordinator(async (r, a, k, scope) => scope)
    const q = { run: 'a', attempt: id, delay: 40, deadline: 2 }
    const responses = await Promise.all([reader.inquire(q), reader.inquire(q)])
    assert.deepEqual(responses, [{ error: 'timeout' }, { error: 'timeout' }])
    assert.equal(reader.count(), 1)
    const keys = ['A', 'B', 'A']
    assert.deepEqual(
      await Promise.all(
        keys.map((scope) => reader.inquire({ ...q, delay: 0, deadline: 100, scope }))
      ),
      keys
    )
    assert.equal(reader.count(), 3)
  })
  test('provider failure clears a shared lookup', async () => {
    let n = 0
    const reader = coordinator(async () => {
      if (!n++) crash()
      return 'ok'
    })
    const q = { run: 'a', attempt: id }
    await assert.rejects(reader.inquire(q), /cut/)
    assert.equal(await reader.inquire(q), 'ok')
  })
  test('concentrated reads and independent runs', async () => {
    const runs = [await ready(), await ready()]
    assert.equal((await wave([...runs, ...runs], true)).calls, 2)
    assert.equal((await wave([...runs, ...runs], false)).calls, 4)
  })
  test('replaying an attempted submission preserves the original outcome', async () => {
    const run = await fixture('before')
    await submit(run, id, 'after')
    assert.equal((await inquiry(run, id)).state, 'created')
    assert.equal((await audit(run)).journals.length, 0)
  })
  test('repeated inquiry pages do not double count the charge', async () => {
    const run = await ready()
    for (let i = 0; i < 5; i++) await inquiry(run, id)
    const v = await history(run)
    assert.equal(v.observations.length, 6)
    assert.equal(v.captures.length, 1)
  })
  test('simultaneous merchant releases return the same durable decision', async () => {
    const run = await ready()
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => release(run, String(i))))
    assert.equal(results.filter((x) => x.created).length, 1)
    assert.equal(new Set(results.map((x) => x.decision.decision)).size, 1)
  })
  test('an observation before submission cannot reveal a hidden case', async () => {
    const run = await fresh()
    await prepare(run, id)
    await inquiry(run, id)
    await submit(run, id, 'transit')
    await reject(reveal(run, id))
    await inquiry(run, id)
    assert.equal((await reveal(run, id)).history, 'transit')
  })
  test('HTTP case, replay, reset and invalid controls', async (t) => {
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    async function call(path, body, status = 200) {
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/runs' + path, {
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' }
      })
      const data = await res.json()
      assert.equal(res.status, status, JSON.stringify(data))
      return data
    }
    const load = await fetch('http://127.0.0.1:' + server.address().port + '/api/load', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keys: 1, workers: 2, share: true })
    })
    const trial = await load.json()
    assert.equal(trial.calls, 2)
    assert.equal(trial.unresolved, 0)
    const { run } = await call('', {}, 201),
      base = '/' + run + '/attempts/P17'
    await call(base + '/open', {})
    await call(base + '/submit', { history: 'after' })
    await call(base + '/reveal', undefined, 409)
    await call('/' + run + '/release', { state: 'captured' }, 409)
    await call(base + '/inquiry', { fault: 'invented' }, 400)
    await call(base + '/inquiry', {})
    assert.deepEqual(await call(base + '/reveal'), { history: 'after' })
    assert.equal((await call('/' + run + '/release', {})).created, true)
    const reset = await call('/' + run + '/reset', {}, 201)
    assert.notEqual(reset.run, run)
    assert.equal((await call('/' + reset.run)).decision, null)
    assert.ok((await call('/' + run)).decision)
  })
})
