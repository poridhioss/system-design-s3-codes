// Each child runs an independent set of M42 orders, each scoped by a fresh UUID.
// Scheduling is in memory. The durable source of truth remains the two SQL queues.
import { fork } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { setup, pool } from './db.js'
import { fresh, processOne } from './merchant.js'
import { advance } from './provider.js'
import { dispatch, listener } from './relay.js'
import { view } from './evidence.js'

const config = {
  initial: 8,
  arrivals: 16,
  intervalMs: 50,
  publisherDelayMs: 50,
  verifiers: 1,
  poolSize: 6,
  faults: 0
}
const tracks = [
  { publishers: 1, verifyDelayMs: 15 },
  { publishers: 3, verifyDelayMs: 15 },
  { publishers: 3, verifyDelayMs: 100 }
]
const round = (n) => Number(n.toFixed(2))
async function track(options) {
  const endpoint = await listener()
  try {
    const { initial, arrivals, intervalMs, publisherDelayMs } = config
    const jobs = []
    for (let i = 0; i < initial + arrivals; i++) jobs.push({ run: await fresh() })
    const now = () => performance.now()
    async function arrive(j) {
      await advance(j.run, 'P17', 'captured')
      j.created = now()
    }
    for (const j of jobs.slice(0, initial)) await arrive(j)
    const start = now(),
      windowMs = intervalMs * arrivals
    const deadline = start + 120000
    async function worker(publish) {
      while (now() < deadline) {
        const job = jobs.find(
          (j) => j.created && !j.busy && (publish ? !j.sent : j.sent && !j.done)
        )
        if (!job) {
          if (jobs.every((j) => (publish ? j.sent : j.done))) return
          await wait(3)
          continue
        }
        job.busy = true
        if (publish) {
          await wait(publisherDelayMs)
          const response = await dispatch(job.run, endpoint.address)
          assert.equal(response.status, 'delivered')
          job.sent = now()
        } else {
          const result = await processOne(job.run, { delay: options.verifyDelayMs })
          assert.equal(result.outcome, 'recorded')
          job.done = now()
        }
        job.busy = false
      }
      throw Error('Drain deadline exceeded')
    }
    const arrivalsInFlight = jobs.slice(initial).map(async (j, i) => {
      await wait(Math.max(0, start + i * intervalMs - now()))
      j.offered = now()
      await arrive(j)
    })
    await Promise.all([
      ...arrivalsInFlight,
      ...Array.from({ length: options.publishers }, () => worker(true)),
      worker(false)
    ])
    const end = Math.max(...jobs.map((j) => j.done))
    const cutoff = start + windowMs
    const active = jobs.filter((j) => j.created <= cutoff)
    const unsent = active.filter((j) => !j.sent || j.sent > cutoff)
    const pending = active.filter((j) => j.sent <= cutoff && j.done > cutoff)
    const completed = active.filter((j) => j.done <= cutoff).length
    const oldest = (queue, field) => round(Math.max(0, ...queue.map((j) => cutoff - j[field])))
    assert.equal(unsent.length + pending.length + completed, active.length)
    let attempts = 0,
      parked = 0,
      gross = 0
    for (const job of jobs) {
      const { provider: p, merchant: m } = await view(job.run, 'audit')
      assert.ok(p.balanced && p.gross === 50000 && p.outbox[0].delivered_at)
      assert.equal(p.missing.length + p.orphan.length, 0)
      assert.equal(m.arrivals.length, 1)
      assert.equal(m.captures.length, 1)
      assert.equal(m.captures[0].id, p.journals[0].capture)
      assert.equal(m.inbox[0].outcome, 'recorded')
      assert.ok(!m.order.review)
      parked += [...p.outbox, ...m.inbox].filter((row) => row.parked).length
      attempts += p.outbox[0].tries
      gross += p.gross
    }
    return {
      options,
      windowMs,
      atCutoff: {
        offered: jobs.filter((j) => j.offered <= cutoff).length,
        committedArrivals: active.length - initial,
        completed,
        completedPerSecond: (completed * 1000) / windowMs,
        providerPending: unsent.length,
        merchantPending: pending.length,
        oldestProviderMs: oldest(unsent, 'created'),
        oldestInboxMs: oldest(pending, 'sent'),
        oldestUnverifiedMs: oldest([...unsent, ...pending], 'created')
      },
      final: {
        elapsedMs: round(end - start),
        afterWindowMs: round(Math.max(0, end - cutoff)),
        attempts,
        retries: attempts - jobs.length,
        verified: jobs.length,
        grossPoisha: gross,
        parked
      },
      runs: jobs.map((j) => ({
        run: j.run,
        createdMs: round(j.created - start),
        deliveredMs: round(j.sent - start),
        verifiedMs: round(j.done - start)
      }))
    }
  } finally {
    await endpoint.close()
  }
}
function childTrack(index) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL(import.meta.url), [String(index)], { execArgv: [] })
    const timer = setTimeout(() => child.kill('SIGKILL'), 180000)
    let result
    child.once('message', (data) => {
      result = data
    })
    child.on('error', reject)
    child.once('exit', (code) => {
      clearTimeout(timer)
      if (code === 0 && result) resolve(result)
      else reject(Error('Benchmark child failed: ' + index))
    })
  })
}
try {
  if (process.send) {
    process.send(await track(tracks[Number(process.argv[2])]))
  } else {
    await setup()
    const results = []
    for (let i = 0; i < tracks.length; i++) results.push(await childTrack(i))
    if (process.argv.includes('--json')) console.log(JSON.stringify({ config, results }, null, 2))
    else {
      console.log('Fixed schedule and simulated delays', config)
      for (const { options, atCutoff, windowMs, final } of results)
        console.log({ options, windowMs, atCutoff, final })
    }
  }
} finally {
  await pool.end()
}
