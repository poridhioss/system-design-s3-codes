import { fork } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { createPool, pool } from './db.js'
import { ready, audit } from './experiments.js'
import { wave } from './workload.js'

const warmups = 1,
  rounds = 3,
  delay = 30
const ms = (x) => Number(x.toFixed(3))
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    median: ms(
      (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
    ),
    p95: ms(sorted[Math.ceil(0.95 * sorted.length) - 1])
  }
}

// Each child owns independent connection and in-flight pools.
function child(track, runs) {
  return new Promise((resolve, reject) => {
    const proc = fork(fileURLToPath(import.meta.url), [track, JSON.stringify(runs)], {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      timeout: 120000
    })
    let result
    proc.on('message', (report) => {
      result = report
    })
    proc.on('error', reject)
    proc.on('exit', (code) =>
      code === 0 && result ? resolve(result) : reject(new Error('Failed track ' + track))
    )
  })
}

async function pressure(run, inside) {
  const db = createPool(2)
  let busy = 0,
    peak = 0
  const sample = async () => {
    const start = performance.now()
    const client = await db.connect()
    const acquired = performance.now()
    peak = Math.max(peak, ++busy)
    try {
      await client.query('BEGIN')
      const r = await client.query('SELECT id FROM orders WHERE run=$1', [run])
      if (!r.rowCount) throw Error('Missing order')
      if (inside) await wait(delay)
      await client.query('COMMIT')
    } catch (e) {
      client.release(true)
      throw e
    }
    busy--
    client.release()
    const returned = performance.now()
    if (!inside) await wait(delay)
    return { queue: acquired - start, held: returned - acquired, total: performance.now() - start }
  }
  try {
    const samples = []
    for (let i = 0; i < warmups + rounds; i++) {
      const batch = await Promise.all(Array.from({ length: 6 }, sample))
      if (i >= warmups) samples.push(...batch)
    }
    return {
      peak,
      completed: samples.length,
      waitMs: samples.map((x) => x.queue),
      heldMs: samples.map((x) => x.held),
      totalMs: samples.map((x) => x.total)
    }
  } finally {
    await db.end()
  }
}

async function worker() {
  const track = process.argv[2],
    runs = JSON.parse(process.argv[3])
  if (track === 'single' || track === 'shared') return wave(runs, track === 'shared')
  if (['inside', 'outside'].includes(track)) return pressure(runs[0], track === 'inside')
  const results = []
  for (let i = 0; i < warmups + rounds; i++) {
    const result = await wave(runs, track === 'share')
    if (i >= warmups) results.push(result)
  }
  return results
}

async function benchmark() {
  console.log(
    JSON.stringify({
      warmups,
      rounds,
      pool: 2,
      concurrency: 6,
      delayMs: delay,
      inquiriesPerWave: 20,
      connectorDelayMs: 15,
      workerPool: 6,
      readDeadlineMs: 5000
    })
  )
  const runs = []
  for (let i = 0; i < 20; i++) runs.push(await ready())
  for (const track of ['inside', 'outside']) {
    const r = await child(track, [runs[0]])
    console.log(
      JSON.stringify({
        track,
        completed: r.completed,
        peak: r.peak,
        waitMs: stats(r.waitMs),
        heldMs: stats(r.heldMs),
        totalMs: stats(r.totalMs)
      })
    )
  }
  for (const keys of [1, 20])
    for (const workers of [1, 2])
      for (const track of ['direct', 'share']) {
        const requests = runs.map((_, i) => runs[i % keys])
        const waves = (
          await Promise.all(
            Array.from({ length: workers }, (_, w) =>
              child(
                track,
                requests.filter((_, i) => i % workers === w)
              )
            )
          )
        ).flat()
        const sum = (k) => waves.reduce((n, x) => n + x[k], 0)
        console.log(
          JSON.stringify({
            keys,
            workers,
            track,
            calls: sum('calls'),
            requests: sum('requests'),
            unresolved: sum('unresolved'),
            latencyMs: stats(waves.flatMap((x) => x.latencies))
          })
        )
        if (
          sum('unresolved') ||
          sum('calls') !== rounds * (keys === 1 && track === 'share' ? workers : 20)
        )
          process.exitCode = 1
      }
  for (const run of runs) {
    const result = await audit(run)
    if (!result.consistent || result.journals.length !== 1 || result.merchant.decision)
      throw Error('Effect changed')
  }
  console.log(JSON.stringify({ audited: runs.length, captures: 20, releases: 0 }))
}
export async function compareWorkers(runs, share, workers) {
  const batches = await Promise.all(
    Array.from({ length: workers }, (_, i) =>
      child(
        share ? 'shared' : 'single',
        runs.filter((_, j) => j % workers === i)
      )
    )
  )
  return {
    workers,
    requests: runs.length,
    calls: batches.reduce((n, b) => n + b.calls, 0),
    unresolved: batches.reduce((n, b) => n + b.unresolved, 0),
    latencyMs: stats(batches.flatMap((b) => b.latencies))
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  try {
    if (process.send) process.send(await worker())
    else await benchmark()
  } finally {
    await pool.end()
  }
