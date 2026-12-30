import { describe, it, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { pool, setup, transaction } from './db.js'
import { fresh } from './fixtures.js'
import { reserve } from './drawer.js'
import { prepare, race } from './experiments.js'
import { act, advance, request } from './payment.js'
import { audit, coverage } from './audit.js'
import { capture, view, recount } from './observations.js'
import { shift } from './shift.js'
import { createApp } from './server.js'

const drawer = (v) => v.drawers.find((d) => d.id === 'A')
const open = async (run, n = 50000) => {
  const x = await prepare(run, 'out', n)
  await x.command('reserve')
  return x
}
const deposit = async (run) => {
  const x = await prepare(run, 'in')
  await x.command('reserve')
  await x.command('accept')
  return x
}

describe('Agent shop', { timeout: 180000 }, () => {
  before(setup)
  after(() => pool.end())
  it('defers, receives cash and settles only on explicit action', async () => {
    const run = await fresh(),
      start = await capture(run)
    const x = await prepare(run)
    await assert.rejects(x.command('reserve'), /Insufficient notes/)
    const y = await deposit(run)
    assert.equal(drawer(await capture(run)).cash, 20000)
    assert.deepEqual(await recount(run, 'A'), {
      observed: 70000,
      recorded: 20000,
      pending: 50000,
      frozen: false
    })
    await y.post()
    const mid = await capture(run)
    assert.equal(drawer(mid).cash, 70000)
    assert.equal(mid.receipts.length, 1)
    assert.ok(mid.events.some((e) => e.action === 'refused: Insufficient notes'))
    await x.command('reserve')
    await x.post()
    await x.command('report')
    await assert.rejects(x.command('report'))
    const end = await capture(run)
    assert.equal(audit(start, end).applied, 2)
    assert.equal(audit(mid, end).applied, 1)
    assert.equal(audit(end).balances.SISTER, 150000)
    assert.equal(drawer(end).cash, 20000)
  })
  it('rejects invalid amounts, fees, currency, direction and identity', async () => {
    const run = await fresh()
    const valid = { customer: 'SISTER', actor: 'SISTER', amount: 100, kind: 'out' }
    for (const patch of [0, -1, 1.1, 2 ** 53, '1']
      .map((amount) => ({ amount }))
      .concat([
        { currency: 'USD' },
        { fee: 1 },
        { kind: 'transfer' },
        { customer: 'DIST' },
        { actor: 'CUSTOMER' },
        { drawer: 'B' }
      ]))
      await assert.rejects(async () => request(run, { ...valid, ...patch }))
    const x = await open(run, 100)
    await assert.rejects(act(run, x.id, 'post', { actor: 'SISTER', key: 'x', amount: 50 }))
    await assert.rejects(x.command('post', 'AGENT', 'x'), /participant/)
    await assert.rejects(act(await fresh(), x.id, 'reserve', { actor: 'AGENT' }), /Unknown/)
  })
  it('distinguishes exact cash, insufficient and missing drawer', async () => {
    const run = await fresh()
    await transaction(async (c) => assert.equal(await reserve(c, run, 'A', 20000), 0))
    await assert.rejects(
      transaction((c) => reserve(c, run, 'A', 1)),
      /Insufficient/
    )
    await assert.rejects(
      transaction((c) => reserve(c, run, 'X', 1)),
      /Unknown/
    )
  })
  for (const mode of ['stale', 'guard', 'rollback', 'independent'])
    it('observes database contention: ' + mode, async () => {
      const r = await race(mode)
      assert.equal(r.blocked, mode !== 'independent')
      assert.equal(r.second, mode === 'guard' ? 0 : 1)
      assert.equal(r.rows[0].held, '50000')
    })
  it('reserves only one shared withdrawal and cancels once', async () => {
    const run = await fresh('race'),
      a = await prepare(run),
      b = await prepare(run, 'out', 50000, 'CUSTOMER')
    const both = await Promise.allSettled([a.command('reserve'), b.command('reserve')])
    assert.equal(both.filter((x) => x.status === 'fulfilled').length, 1)
    const first = both[0].status === 'fulfilled'
    const x = first ? a : b,
      actor = first ? 'SISTER' : 'CUSTOMER'
    await x.command('cancel', actor)
    await assert.rejects(x.command('cancel', actor))
    const v = await capture(run)
    audit(v)
    assert.equal(drawer(v).held, 0)
  })
  for (const keys of [
    ['a', 'a'],
    ['a', 'b']
  ])
    it('one posting for concurrent keys ' + keys, async () => {
      const run = await fresh('race'),
        x = await open(run)
      const [a, b] = await Promise.all(keys.map((k) => x.post(k)))
      assert.equal(a.receipt.id, b.receipt.id)
      assert.deepEqual([a.result, b.result].sort(), ['created', 'replayed'])
      const v = await capture(run)
      audit(v)
      assert.equal(v.attempts.length, 2)
      assert.equal(v.receipts.length, 1)
      await advance(run, 24)
      assert.equal((await x.post('a')).result, 'expired')
      await assert.rejects(x.command('expire', 'LAB'))
      assert.equal(drawer(await capture(run)).held, 50000)
    })
  it('rejects key reuse but allows a second deliberate equal exchange', async () => {
    const run = await fresh('race'),
      a = await open(run, 100),
      b = await open(run, 100)
    await a.post('key')
    await assert.rejects(b.post('key'), /another exchange/)
    await b.post('other')
    assert.equal((await capture(run)).receipts.length, 2)
  })
  it('rolls back posting, retaining only the attempt and earlier hold', async () => {
    const run = await fresh('race'),
      x = await open(run)
    await assert.rejects(
      x.post('k', {
        afterJournal() {
          throw Error('stop')
        }
      }),
      /stop/
    )
    const v = await capture(run)
    assert.deepEqual(
      [v.attempts.length, v.claims.length, v.journals.length, v.receipts.length],
      [1, 0, 1, 0]
    )
    assert.equal(audit(v).balances.SISTER, 200000)
    await x.post('k')
  })
  it('rejects an incomplete journal at commit', async () => {
    const run = await fresh()
    await assert.rejects(
      transaction(async (c) => {
        await c.query(
          "INSERT INTO instructions VALUES($1,'X','x','x','SISTER','AGENT','BDT',1,0)",
          [run]
        )
        await c.query(
          "INSERT INTO journals(run,id,payment,currency) VALUES($1,gen_random_uuid(),'X','BDT')",
          [run]
        )
      }),
      /incomplete journal/
    )
  })
  it('expiry and commit cannot both win', async () => {
    const run = await fresh('race'),
      x = await open(run)
    await advance(run, 2)
    const [a, b] = await Promise.allSettled([x.post(), x.command('expire', 'LAB')])
    assert.equal(a.status, 'rejected')
    assert.equal(b.value.state, 'expired')
    assert.equal(drawer(await capture(run)).held, 0)
  })
  it('holds incoming notes outside available cash until credit or return', async () => {
    const run = await fresh('distributor'),
      x = await deposit(run)
    await assert.rejects(x.post(), /Insufficient funds/)
    assert.deepEqual(audit(await capture(run)).unresolved, [x.id])
    await x.command('return')
    await assert.rejects(x.command('return'))
    assert.equal((await recount(run, 'A')).observed, 120000)
  })
  for (const kind of ['buy', 'sell'])
    it('tracks the distributor swap: ' + kind, async () => {
      const run = await fresh('distributor'),
        n = kind === 'buy' ? 30000 : 10000
      const x = await prepare(run, kind, n, 'DIST')
      await x.command('reserve')
      await assert.rejects(kind === 'buy' ? x.post() : x.command('accept'), /transit/)
      const waiting = await capture(run)
      assert.equal(waiting.drawers.find(d => d.id === (kind === 'buy' ? 'A' : 'DIST')).held, n)
      await advance(run)
      if (kind === 'sell') await x.command('accept')
      await x.post()
      if (kind === 'buy') await x.command('report')
      const v = await capture(run)
      assert.equal(drawer(v).cash, kind === 'buy' ? 90000 : 130000)
      assert.equal(audit(v).balances.AGENT, kind === 'buy' ? 50000 : 10000)
    })
  it('blocks payout on stale notes', async () => {
    const run = await fresh('stale'),
      x = await open(run, 20000)
    await assert.rejects(x.post(), /Recount/)
    assert.equal((await recount(run, 'A')).frozen, true)
    assert.equal((await capture(run)).receipts.length, 0)
  })
  it('same observable evidence despite opposite handovers', async () => {
    const observed = []
    for (const paid of [false, true]) {
      const run = await fresh('race'),
        x = await open(run)
      await x.post()
      await x.command('interrupt', 'LAB', undefined, { paid })
      const v = await capture(run)
      assert.equal(audit(v).unresolved.length, 1)
      assert.equal(view(v, 'SISTER').drawers, undefined)
      assert.equal(drawer(v).actual, undefined)
      assert.equal(drawer(v).held, 50000)
      await assert.rejects(x.command('report'))
      assert.equal((await x.post()).result, 'replayed')
      observed.push([{ ...drawer(v), run: null }, v.events.map((e) => e.state), v.receipts.length])
      assert.equal((await recount(run, 'A')).observed, paid ? 20000 : 70000)
    }
    assert.deepEqual(...observed)
  })
  for (const fixture of ['shop', 'short', 'missing', 'late'])
    it('compares backing: ' + fixture, async () => {
      const r = coverage(await capture(await fresh(fixture)))
      assert.equal(
        r.status,
        fixture === 'shop' ? 'covered' : fixture === 'short' ? 'short' : 'unknown'
      )
      if (fixture === 'short') assert.equal(r.gap, 10000)
    })
  it('keeps a consistent paged view across an intervening commit', async () => {
    const run = await fresh('race'),
      x = await open(run)
    let committed = false
    const start = await capture(run, async (table) => {
      if (!committed && table === 'accounts') {
        committed = true
        await x.post()
      }
    })
    assert.equal(start.receipts.length, 0)
    const end = await capture(run)
    assert.equal(audit(start, end).applied, 1)
    for (const change of [
      (v) => (v.instructions.find((t) => t.payment !== 'OPEN').recipient = 'CUSTOMER'),
      (v) => v.receipts.pop(),
      (v) => v.claims.pop(),
      (v) => (v.entries[0].entry_id = '9999'),
      (v) => v.accounts[0].balance++,
      (v) => v.attempts.pop(),
      (v) => v.journals.pop()
    ]) {
      const broken = structuredClone(end)
      change(broken)
      assert.throws(() => audit(start, broken))
    }
  })
  it('enumerates all 20 equally sized mixes', () => {
    const counts = [0, 0, 0, 0, 0, 0, 0]
    for (let i = 0; i < 64; i++) {
      const orders = i.toString(2).padStart(6, '0').replaceAll('0', 'I').replaceAll('1', 'O')
      if (orders.split('I').length === 4) counts[shift({ orders }).served]++
    }
    assert.deepEqual(counts, [0, 1, 3, 6, 6, 3, 1])
    assert.throws(() => shift({ orders: 'X' }))
  })
  it('does not use a pending deposit to cover physical shortages', async () => {
    const run = await fresh('stale')
    const incoming = await deposit(run)
    const out = await open(run, 20000)
    await assert.rejects(out.post(), /Recount/)
    assert.equal((await recount(run, 'A')).frozen, true)
    await incoming.command('return')
    audit(await capture(run))
  })
  it('preserves a distributor hold and refuses overdrawn electronic funds', async () => {
    const run = await fresh('distributor')
    const x = await prepare(run, 'buy', 90000, 'DIST')
    await x.command('reserve')
    await advance(run)
    await assert.rejects(x.post(), /Insufficient funds/)
    await x.command('cancel')
    const v = await capture(run)
    assert.equal(audit(v).balances.DIST, 80000)
    assert.equal(drawer(v).held, 0)
  })
  it('does not release a posted hold when the clock advances during commit', async () => {
    const run = await fresh('race'),
      x = await open(run)
    let advanceClock
    await x.post('first', {
      afterJournal() {
        advanceClock = advance(run, 2)
      }
    })
    await advanceClock
    await assert.rejects(x.command('expire', 'LAB'))
    const v = await capture(run)
    assert.equal(drawer(v).held, 50000)
    assert.equal(audit(v).unresolved.length, 1)
  })
  it('distinguishes refused attempts from distinct exchanges', async () => {
    const run = await fresh(),
      x = await prepare(run)
    for (let i = 0; i < 2; i++) await assert.rejects(x.command('reserve'), /notes/)
    const { summary } = audit(await capture(run))
    assert.deepEqual(
      [summary.requests, summary.refusedActions, summary.refusedExchanges],
      [1, 2, 1]
    )
  })
  it('drives both phones and a lost reply through HTTP', async () => {
    const server = createApp().listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/api/runs'
      const call = async (path, body, status = 200) => {
        const r = await fetch(base + path, {
          method: body ? 'POST' : 'GET',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json', 'Idempotency-Key': 'same' },
          signal: AbortSignal.timeout(15000)
        })
        const data = await r.json()
        assert.equal(r.status, status, JSON.stringify(data))
        return data
      }
      const { run } = await call('', { fixture: 'race' }, 201)
      const root = '/' + run,
        actor = 'SISTER'
      const { exchange } = await call(
        root + '/requests',
        { kind: 'out', customer: actor, actor, amount: 50000 },
        201
      )
      const path = root + '/exchanges/' + exchange + '/'
      await call(path + 'authorize', { actor })
      await call(path + 'reserve', { actor: 'AGENT' })
      await call(path + 'post', { actor })
      assert.equal((await call(path + 'post', { actor })).result, 'replayed')
      await call(path + 'interrupt', { actor: 'LAB' })
      const agent = await call(root + '/views/AGENT'),
        sister = await call(root + '/views/SISTER')
      assert.equal(agent.receipts[0].id, sister.receipts[0].id)
      assert.equal((await call(root + '/evidence')).audit.unresolved.length, 1)
      assert.equal(typeof (await call(root + '/reveal/' + exchange)).paid, 'boolean')
      await call(root + '/views/OTHER', undefined, 403)
    } finally {
      server.close()
    }
  })
})
