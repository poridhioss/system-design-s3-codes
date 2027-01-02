import { fork } from 'node:child_process'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
import { setTimeout as sleep } from 'node:timers/promises'
import { pool, setup } from './db.js'
import { fresh, command, drain } from './scenarios.js'

const count = 100
const spacing = 3 // milliseconds between scheduled releases, independent of worker count
const budget = 50 // illustrative queue threshold, never a scheme deadline
async function track(mode, workers) {
  const runs = []
  for (let i = 0; i < count; i++) {
    const fault = mode === 'mixed' ? (i < 5 ? 'second' : i < 20 ? 'lost' : 'normal') : mode
    const auth = await fresh({ fault })
    await command(auth, { action: 'pay', key: 'bench' }, { pause: true })
    runs.push(auth)
  }
  // Every original debit is durable before timing. Issue recovery work to a
  // dedicated pool. A worker handles a whole route including its inquiries.
  let cursor = 0,
    lateStarts = 0,
    completedInWindow = 0
  const start = performance.now()

  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (cursor < count) {
        const i = cursor++
        const due = start + i * spacing
        while (performance.now() < due) await sleep(Math.ceil(due - performance.now()))
        if (performance.now() - due > budget) lateStarts++
        await drain(runs[i])
        if (performance.now() - start <= count * spacing) completedInWindow++
      }
    })
  )
  const elapsed = performance.now() - start

  const sums = {
    originals: 0,
    inquiries: 0,
    transportAttempts: 0,
    pending: 0,
    slowInquiries: 0,
    credits: 0,
    returns: 0,
    indeterminate: 0
  }
  // Read small per-run aggregates outside the timed window.
  for (const { run } of runs) {
    const [jobs, money, state] = await Promise.all([
      pool.query(
        `SELECT count(*) FILTER(WHERE step='route')::int originals,
 count(*) FILTER(WHERE step IN ('ask1','ask2'))::int inquiries,
 count(*) FILTER(WHERE step IN ('route','ask1','ask2') AND done IS NOT NULL)::int attempts,
 count(*) FILTER(WHERE done IS NULL)::int pending,
 count(*) FILTER(WHERE step IN ('ask1','ask2') AND done-created>$2*interval '1 ms')::int slow FROM jobs WHERE run=$1`,
        [run, budget]
      ),
      pool.query(
        `SELECT (SELECT count(*) FROM i29_receiver.journal WHERE run=$1)::int credits,
 count(*) FILTER(WHERE effect='debit')::int debits,count(*) FILTER(WHERE effect='return')::int reversals FROM i29_sender.journal WHERE run=$1`,
        [run]
      ),
      pool.query('SELECT outcome FROM i29_sender.payments WHERE run=$1', [run])
    ])
    const j = jobs.rows[0],
      m = money.rows[0]
    assert.equal(m.debits, 1)
    assert.equal(m.credits, 1)
    assert.equal(m.reversals, 0)
    assert.equal(j.pending, 0)
    assert.equal(state.rows[0].outcome, mode === 'silent-credit' ? 'indeterminate' : 'success')
    sums.originals += j.originals
    sums.inquiries += j.inquiries
    sums.transportAttempts += j.attempts
    sums.pending += j.pending
    sums.slowInquiries += j.slow
    sums.credits += m.credits
    sums.returns += m.reversals
    sums.indeterminate += Number(state.rows[0].outcome === 'indeterminate')
  }
  assert.equal(sums.originals, count)
  assert.equal(sums.inquiries, { normal: 0, mixed: 25, 'silent-credit': 200 }[mode])
  assert.equal(sums.transportAttempts, sums.originals + sums.inquiries)
  return {
    mode,
    workers,
    elapsedMs: Math.round(elapsed),
    pendingAtEnd: count - completedInWindow,
    lateStarts,
    ...sums
  }
}

async function child(mode, workers) {
  const proc = fork(new URL('./benchmark.js', import.meta.url), [mode, String(workers)], {
    silent: false
  })
  let summary
  proc.on('message', (data) => {
    summary = data
  })
  const [code] = await once(proc, 'exit')
  if (code !== 0 || !summary) throw new Error('Benchmark worker failed')
  return summary
}

try {
  if (process.send && process.argv[2]) {
    process.send(await track(process.argv[2], Number(process.argv[3])))
  } else {
    await setup()
    const db = (
      await pool.query(`SELECT version(),current_setting('fsync') fsync,
 current_setting('synchronous_commit') synchronous_commit,current_setting('full_page_writes') full_page_writes`)
    ).rows[0]
    const results = []
    for (const workers of [1, 4])
      for (const mode of ['normal', 'mixed', 'silent-credit']) {
        results.push(await child(mode, workers))
      }
    console.log(
      JSON.stringify(
        {
          node: process.version,
          db,
          count,
          spacingMs: spacing,
          illustrativeBudgetMs: budget,
          results
        },
        null,
        2
      )
    )
  }
} finally {
  await pool.end()
}
