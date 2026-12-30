import { fork } from 'node:child_process'
import { once } from 'node:events'
import { pool } from './db.js'
import { fresh } from './fixtures.js'
import { prepare } from './experiments.js'
import { capture } from './observations.js'
import { audit } from './audit.js'

async function track(mode) {
  const run = await fresh('independent')
  const warm = 3,
    pairs = 20,
    durations = []
  let waits = 0,
    samples = 0,
    errors = 0
  const observer = await pool.connect()
  try {
    for (let i = 0; i < warm + pairs; i++) {
      const a = await prepare(run, 'out', 100, 'SISTER', 'A')
      const b = await prepare(run, 'out', 100, 'CUSTOMER', mode === 'shared' ? 'A' : 'B')
      const measured = i >= warm
      const start = performance.now()
      const work = Promise.allSettled([a.command('reserve'), b.command('reserve')])
      // One sample per pair can miss brief waits. Only inspect this run's workers.
      const sample = observer.query(
        `SELECT count(*) AS n FROM pg_stat_activity
        WHERE application_name=$1 AND wait_event_type='Lock'`,
        [process.env.PGAPPNAME]
      )
      const results = await work
      const ms = performance.now() - start
      const waiting = Number((await sample).rows[0].n)
      if (results.some((r) => r.status === 'rejected')) {
        errors++
        console.error(results.map((r) => r.reason?.message))
      } else if (measured) durations.push(ms)
      if (measured) {
        samples++
        if (waiting) waits++
      }
    }
    const v = await capture(run)
    audit(v)
    if (errors || v.exchanges.filter((x) => x.state === 'reserved').length !== 2 * (warm + pairs))
      throw Error('Incomplete pairs: ' + errors + ' failed pairs')
    durations.sort((a, b) => a - b)
    const pct = (p) => Number(durations[Math.ceil(p * durations.length) - 1].toFixed(3))
    console.log(
      JSON.stringify({
        mode,
        warm,
        pairs,
        concurrency: 2,
        poishaPerHold: 100,
        successfulHolds: 2 * durations.length,
        errors,
        samples,
        pairsObservedWaiting: waits,
        medianPairMs: pct(0.5),
        p95PairMs: pct(0.95),
        samplesMs: durations.map((x) => Number(x.toFixed(3)))
      })
    )
  } finally {
    observer.release()
  }
}

if (process.argv[2]) {
  try {
    await track(process.argv[2])
  } finally {
    await pool.end()
  }
} else {
  for (const mode of ['shared', 'independent']) {
    const child = fork(new URL(import.meta.url), [mode], {
      env: { ...process.env, PGAPPNAME: 'shop29-' + mode + '-' + process.pid },
      timeout: 150000
    })
    const [code] = await once(child, 'exit')
    if (code !== 0) throw Error(mode + ' benchmark failed')
  }
}
