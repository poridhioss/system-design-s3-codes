import { describe, test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { setup, pool, transaction } from './db.js'
import { advance, expire, notice, announce } from './provider.js'
import { listener, dispatch, send, acknowledge } from './relay.js'
import { fresh, processOne, scan, second } from './merchant.js'
import { receive } from './inbox.js'
import { claim, retry, redrive } from './queue.js'
import { release } from './fulfillment.js'
import { view } from './evidence.js'
import { action, scenario } from './experiments.js'
import { appFor } from './server.js'
import { verify } from './verification.js'

let endpoint, address
const audit = (run) => view(run, 'audit')
const capture = (run, hooks) => advance(run, 'P17', 'captured', hooks)
async function paid(opts) {
  const run = await fresh(opts)
  await capture(run)
  return run
}
async function received() {
  const run = await paid()
  await dispatch(run, address)
  return run
}
const fail = () => {
  throw Error('simulated abort')
}
function signal() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
async function due(run, side) {
  const table = side === 'provider' ? 'issuer29_bmt.outbox' : 'inbox'
  await pool.query('UPDATE ' + table + ' SET due=now() WHERE run=$1', [run])
}
before(async () => {
  await setup()
  endpoint = await listener()
  address = endpoint.address
})
after(async () => {
  await endpoint?.close()
  await pool.end()
})
describe('Capture and publication', { timeout: 60000 }, () => {
  test('unsafe post-commit interruption loses the notice', async () => {
    const run = await fresh()
    await capture(run, { unsafe: true })
    const { provider } = await audit(run)
    assert.deepEqual(provider.missing, ['C801'])
    assert.equal(provider.gross, 50000)
  })
  test('premature notification survives producer rollback without a verified capture', async () => {
    const run = await fresh()
    await assert.rejects(
      capture(run, {
        afterJournal: async () => {
          await send(address, run, notice())
          fail()
        }
      }),
      /abort/
    )
    assert.equal((await processOne(run)).status, 'retry')
    const { provider, merchant } = await audit(run)
    assert.equal(provider.gross, 0)
    assert.equal(merchant.arrivals.length, 1)
    assert.equal(merchant.captures.length, 0)
  })
  test('another connection sees neither tentative write and rollback restores funds', async () => {
    const run = await fresh()
    await assert.rejects(
      capture(run, {
        afterEnqueue: async () => {
          const { provider } = await audit(run)
          assert.equal(provider.journals.length + provider.outbox.length, 0)
          fail()
        }
      }),
      /abort/
    )
    const { provider } = await audit(run)
    assert.equal(provider.journals.length + provider.outbox.length, 0)
    assert.ok(provider.balanced)
  })
  test('concurrent capture attempts commit one journal and one outbox intent', async () => {
    const run = await fresh()
    await Promise.all([capture(run), capture(run)])
    const { provider } = await audit(run)
    assert.equal(provider.journals.length, 1)
    assert.equal(provider.outbox.length, 1)
    assert.equal(provider.gross, 50000)
    assert.ok(provider.balanced)
    assert.deepEqual(provider.orphan, [])
    assert.deepEqual(provider.missing, [])
  })
  test('expired reply leaves the provider receipt and inquiry intact', async () => {
    const run = await received()
    await expire(run, 'P17')
    await processOne(run)
    const { merchant, provider } = await audit(run)
    const e = merchant.observations[0].evidence
    assert.equal(e.replayable, false)
    assert.equal(e.receipt, provider.journals[0].receipt)
    assert.equal(merchant.captures.length, 1)
  })
  test('private transport rejects unauthenticated senders and malformed bodies', async () => {
    const run = await fresh()
    assert.equal((await send({ ...address, secret: 'wrong' }, run, notice())).code, 403)
    assert.equal((await send(address, run, {})).code, 400)
    assert.equal((await audit(run)).merchant.arrivals.length, 0)
  })
  for (const fault of ['drop', 'lost'])
    test(fault + ' leaves sender pending', async () => {
      const run = await paid()
      const x = await dispatch(run, address, { fault })
      assert.equal(x.status, 'retry')
      assert.ok(x.delayMs >= 125 && x.delayMs <= 250)
      const { provider, merchant } = await audit(run)
      assert.equal(provider.outbox[0].delivered_at, null)
      assert.equal(merchant.arrivals.length, Number(fault === 'lost'))
      await due(run, 'provider')
      await dispatch(run, address)
      assert.equal((await processOne(run)).outcome, 'recorded')
    })
  test('publisher SIGKILL after success, restart, two arrivals and one effect', async () => {
    const { log } = await scenario(address)
    const first = log[2].result,
      last = log[5].result
    assert.equal(log[1].result.signal, 'SIGKILL')
    assert.equal(first.provider.outbox[0].delivered_at, null)
    assert.equal(first.trace.at(-1).step, 'success received')
    assert.equal(first.merchant.arrivals.length, 1)
    assert.equal(first.merchant.captures.length, 0)
    assert.ok(last.provider.outbox[0].delivered_at)
    assert.deepEqual(
      last.merchant.arrivals.map((a) => a.result),
      ['accepted', 'duplicate']
    )
    assert.equal(last.merchant.inbox.length, 1)
    assert.equal(last.merchant.inbox[0].outcome, 'recorded')
    assert.equal(last.merchant.captures.length, 1)
  })
})
describe('Merchant evidence and recovery', { timeout: 60000 }, () => {
  for (const abort of [false, true])
    test('concurrent receipt, first writer ' + (abort ? 'aborts' : 'commits'), async () => {
      const run = await paid()
      const entered = signal(),
        leave = signal()
      const first = receive(run, notice(), {
        beforeCommit: async () => {
          entered.resolve()
          await leave.promise
          if (abort) fail()
        }
      })
      const settled = abort ? assert.rejects(first, /abort/) : first
      await entered.promise
      const other = receive(run, notice())
      let blocked = false
      try {
        for (let i = 0; i < 50 && !blocked; i++) {
          const {
            rows: [r]
          } = await pool.query(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'INSERT INTO inbox%' AND wait_event_type='Lock') AS waiting"
          )
          blocked = r.waiting
          if (!blocked) await wait(10)
        }
      } finally {
        leave.resolve()
      }
      await settled
      assert.equal((await other).result, abort ? 'accepted' : 'duplicate')
      assert.ok(blocked)
      assert.equal((await audit(run)).merchant.inbox.length, 1)
    })
  test('accepted intake can be resumed while sender is already done', async () => {
    const run = await received()
    const { merchant, provider } = await audit(run)
    assert.ok(provider.outbox[0].delivered_at)
    assert.equal(merchant.inbox[0].processed_at, null)
    assert.equal(merchant.captures.length, 0)
    assert.equal((await processOne(run)).status, 'complete')
    assert.equal((await processOne(run)).status, 'idle')
  })
  test('abort between effect and processing receipt rolls back both', async () => {
    const run = await received()
    await assert.rejects(processOne(run, { hooks: { afterEffect: fail } }), /abort/)
    const { merchant } = await audit(run)
    assert.equal(merchant.inbox[0].processed_at, null)
    assert.equal(merchant.captures.length, 0)
    await due(run, 'merchant')
    await processOne(run)
    await receive(run, notice())
    assert.equal((await processOne(run)).status, 'idle')
    assert.equal((await audit(run)).merchant.captures.length, 1)
  })
  test('two event IDs and a racing scan preserve one verified effect', async () => {
    const run = await received()
    await announce(run)
    await dispatch(run, address)
    await Promise.all([processOne(run), processOne(run), scan(run)])
    const { merchant } = await audit(run)
    assert.equal(merchant.captures.length, 1)
    assert.equal(merchant.inbox.filter((i) => i.processed_at).length, 2)
    assert.ok(merchant.inbox.some((i) => i.outcome === 'already recorded'))
    assert.equal(merchant.order.review, false)
  })
  for (const released of [true, false])
    test('C802 survives with prior release ' + released, async () => {
      const run = await received()
      await processOne(run)
      if (released) {
        const decisions = await Promise.all([release(run), release(run)])
        assert.equal(decisions.filter((d) => d.created).length, 1)
      }
      await second(run)
      const before = await audit(run)
      assert.equal(before.provider.gross, 100000)
      assert.ok(before.provider.balanced)
      assert.equal(before.merchant.captures.length, 1)
      await dispatch(run, address)
      await processOne(run)
      const { merchant } = await audit(run)
      assert.deepEqual(
        merchant.captures.map((c) => c.id),
        ['C801', 'C802']
      )
      assert.ok(merchant.order.review)
      assert.equal(merchant.releases.length, Number(released))
      if (!released) await assert.rejects(release(run), /unavailable/)
    })
  test('changed amount under E901 preserves original and flags review', async () => {
    const run = await received()
    assert.equal((await action(run, 'conflict', address)).code, 409)
    const { merchant } = await audit(run)
    assert.ok(merchant.order.review)
    assert.equal(merchant.inbox[0].body.amount, 50000)
    assert.equal(merchant.arrivals.at(-1).body.amount, 49999)
  })
  test('wrong authoritative amount cannot produce a capture', async () => {
    const run = await received()
    assert.equal((await processOne(run, { fault: 'amount' })).outcome, 'review')
    assert.equal((await audit(run)).merchant.captures.length, 0)
  })
  test('verification requires every identity, terms and receipt', () => {
    const o = { merchant: 'BMT', id: 'M42', amount: 50000, currency: 'BDT' },
      a = { id: 'P17', provider_id: 'G17' }
    const e = { ...notice(), merchant: 'BMT', receipt: 'receipt' }
    assert.equal(verify(o, a, e), 'captured')
    for (const k of [
      'merchant',
      'order',
      'attempt',
      'account',
      'ref',
      'amount',
      'currency',
      'receipt',
      'capture'
    ])
      assert.equal(verify(o, a, { ...e, [k]: null }), 'review', k)
  })
  for (const supported of [true, false])
    test('missing ID, merchant lookup ' + supported, async () => {
      const run = await paid({ missing: true, merchantLookup: supported })
      await scan(run)
      const { merchant } = await audit(run)
      assert.equal(merchant.inbox.length, 0)
      assert.equal(merchant.captures.length, Number(supported))
      await dispatch(run, address)
      await processOne(run)
      const result = await audit(run)
      assert.equal(result.merchant.captures.length, 1)
      assert.equal(result.merchant.attempts[0].provider_id, 'G17')
    })
  test('old notice cannot downgrade a verified capture', async () => {
    const run = await received()
    await processOne(run)
    await receive(run, { ...notice('P17', 'E909'), state: 'processing', capture: '' })
    await processOne(run)
    const { merchant } = await audit(run)
    assert.equal(merchant.attempts[0].state, 'captured')
    assert.equal(merchant.captures.length, 1)
    assert.equal(merchant.order.review, false)
  })
  test('late worker cannot complete verification after reclaim', async () => {
    const run = await received()
    const old = await processOne(run, {
      hooks: {
        observed: async () => {
          await due(run, 'merchant')
          assert.equal((await processOne(run)).outcome, 'recorded')
        }
      }
    })
    assert.equal(old.status, 'stale')
  })
  test('repeated timeout parks a case, explicit redrive preserves receipt identity', async () => {
    const run = await received()
    for (let i = 1; i <= 4; i++) {
      await due(run, 'merchant')
      assert.equal(
        (await processOne(run, { fault: 'timeout' })).status,
        i === 4 ? 'parked' : 'retry'
      )
    }
    assert.equal((await processOne(run)).status, 'idle')
    await redrive(run, 'merchant', 'E901')
    assert.equal((await processOne(run)).outcome, 'recorded')
  })
})
describe('Worker coordination and service boundaries', { timeout: 60000 }, () => {
  test('contradictory failure notice preserves capture for review', async () => {
    const run = await received()
    await processOne(run)
    await receive(run, { ...notice('P17', 'E909'), state: 'failed', capture: '' })
    await processOne(run)
    const { merchant } = await audit(run)
    assert.equal(merchant.attempts[0].state, 'captured')
    assert.ok(merchant.order.review)
  })
  test('another capture ID for the same attempt is held', async () => {
    const run = await paid()
    await receive(run, { ...notice(), capture: 'C802' })
    assert.equal((await processOne(run)).outcome, 'review')
    assert.equal((await audit(run)).merchant.captures.length, 0)
  })
  test('an empty SKIP LOCKED result can hide pending work', async () => {
    const run = await paid()
    assert.deepEqual(await action(run, 'locked', address), { locked: 1, claim: null, pending: 1 })
  })
  test('competing publishers claim a single due item once', async () => {
    const run = await paid()
    const replies = await Promise.all([dispatch(run, address), dispatch(run, address)])
    assert.deepEqual(replies.map((r) => r.status).sort(), ['delivered', 'idle'])
  })
  test('abandoned ownership and late sender updates', async () => {
    const run = await paid()
    const old = await claim(run, 'provider', 15000)
    assert.equal(await claim(run, 'provider'), undefined)
    await due(run, 'provider')
    const replacement = await claim(run, 'provider')
    assert.notEqual(old.token, replacement.token)
    assert.equal((await acknowledge(old)).status, 'stale')
    assert.equal((await retry('provider', old, 'slow')).status, 'stale')
    assert.equal((await send(address, run, replacement.body)).code, 200)
    await acknowledge(replacement)
    assert.equal((await retry('provider', old, 'slow')).status, 'stale')
  })
  test('a parked notice does not block independent work', async () => {
    const run = await paid()
    await retry('provider', await claim(run, 'provider'), 'bad terms', true)
    await announce(run)
    assert.equal((await dispatch(run, address)).event, 'E902')
    await redrive(run, 'provider', 'E901')
    assert.equal((await dispatch(run, address)).event, 'E901')
  })
  test('a lower ID committed late survives the due-work scan', async () => {
    const run = await fresh()
    // Independent fixture to expose commit order. Neither notice authorizes a payment.
    const insert = async (c, id) =>
      c.query('INSERT INTO issuer29_bmt.outbox(run,event_id,body) VALUES($1,$2,$3)', [
        run,
        id,
        notice('P17', id)
      ])
    await transaction(async (c) => {
      await insert(c, 'E901')
      await insert(pool, 'E902')
      assert.equal((await dispatch(run, address)).event, 'E902')
    })
    const higher = await pool.query(
      "SELECT event_id FROM issuer29_bmt.outbox WHERE run=$1 AND event_id>'E902'",
      [run]
    )
    assert.equal(higher.rowCount, 0)
    assert.equal((await dispatch(run, address)).event, 'E901')
  })
  test('HTTP API keeps unrelated runs, evidence views and private receiver separate', async () => {
    const server = appFor(address).listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const request = (path = '', method = 'POST') =>
        fetch('http://127.0.0.1:' + server.address().port + '/api/runs' + path, {
          method,
          signal: AbortSignal.timeout(5000)
        })
      const { run } = await (await request()).json()
      const other = await fresh()
      assert.equal((await request('/' + run + '/capture', 'GET')).status, 404)
      for (const op of ['capture', 'dispatch', 'verify'])
        assert.equal((await request('/' + run + '/' + op)).status, 200)
      for (const side of ['provider', 'merchant']) {
        const data = await (await request('/' + run + '/' + side, 'GET')).json()
        assert.deepEqual(Object.keys(data), ['run', 'cutoff', side])
        assert.ok(!JSON.stringify(data).includes(address.secret))
      }
      assert.equal((await audit(other)).provider.gross, 0)
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })
})
describe('Unattended recovery', { timeout: 60000 }, () => {
  test('worker resumes a lost reply without checkout or new debit', async () => {
    const run = await paid()
    await dispatch(run, address, { fault: 'lost' })
    await action(run, 'recover', address)
    const { provider, merchant } = await audit(run)
    assert.equal(provider.journals.length, 1)
    assert.ok(provider.outbox[0].delivered_at)
    assert.equal(merchant.arrivals.length, 2)
    assert.equal(merchant.captures.length, 1)
  })
  test('merchant recovers an absent notice without inventing intake', async () => {
    const run = await fresh()
    await capture(run, { unsafe: true })
    await action(run, 'recover', address)
    const { merchant } = await audit(run)
    assert.equal(merchant.inbox.length, 0)
    assert.equal(merchant.captures.length, 1)
  })
  test('unsupported fallback keeps an unresolved attempt open', async () => {
    const run = await fresh({ missing: true, merchantLookup: false })
    await capture(run, { unsafe: true })
    await action(run, 'recover', address)
    const { merchant } = await audit(run)
    assert.equal(merchant.attempts[0].state, 'unknown')
    assert.equal(merchant.captures.length, 0)
    assert.equal(merchant.observations[0].verdict, 'unknown')
  })
  test('SIGKILL inside merchant commit leaves the accepted inbox item resumable', async () => {
    const run = await received()
    const result = await action(run, 'interrupt-merchant', address)
    assert.equal(result.signal, 'SIGKILL')
    const { merchant } = await audit(run)
    assert.equal(merchant.captures.length, 0)
    assert.equal(merchant.observations.length, 0)
    assert.equal(merchant.inbox[0].processed_at, null)
    await action(run, 'recover', address)
    const final = await audit(run)
    assert.equal(final.merchant.inbox[0].outcome, 'recorded')
    assert.equal(final.merchant.captures.length, 1)
    assert.equal(final.merchant.arrivals.length, 1)
  })
  test('an early scan resumes later after an independent provider commit', async () => {
    const run = await fresh()
    assert.equal((await scan(run))[0].status, 'pending')
    await capture(run)
    assert.equal((await scan(run))[0].outcome, 'recorded')
    await action(run, 'recover', address)
    const { merchant } = await audit(run)
    assert.equal(merchant.captures.length, 1)
    assert.equal(merchant.inbox[0].outcome, 'already recorded')
  })
})
