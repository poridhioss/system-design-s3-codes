import { spawnSync } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { pool } from './db.js'
import { fresh, createInstruction } from './fixtures.js'
import { post } from './ledger.js'
import { balances } from './history.js'

const warmup = 5, attempts = 40, amount = 1000

async function measure(fee) {
  const run = await fresh()
  const payments = []
  for (let i = 0; i < warmup + attempts; i++) {
    payments.push(await createInstruction(run, {
      recipient:'OP-1042', amount, fee, currency:'BDT'
    }))
  }
  for (const payment of payments.slice(0,warmup)) await post(run,payment)
  const times = [], failures = []
  for (const payment of payments.slice(warmup)) {
    const start = performance.now()
    try {
      await post(run,payment)
      times.push(performance.now() - start)
    } catch (e) { failures.push({payment,reason:e.message}) }
  }
  times.sort((a,b)=>a-b)
  const quantile = q => times.length ? Number(times[Math.ceil(q*times.length)-1].toFixed(3)) : null
  const {rows:[audit]} = await pool.query(`SELECT count(DISTINCT journal)::int AS journals,
    count(*)::int AS entries, sum(CASE side WHEN 'D' THEN amount ELSE -amount END) AS difference
    FROM entries WHERE run=$1`, [run])
  const funds = Object.fromEntries((await balances(run)).map(a=>[a.id,a.balance]))
  console.log(JSON.stringify({run,lines:fee?3:2,warmup,attempts,completed:times.length,failures,
    medianMs:quantile(.5),p95Ms:quantile(.95),includingOpeningAndWarmup:audit,funds}))
  const n = warmup + times.length
  assert.equal(failures.length,0)
  assert.deepEqual(audit,{journals:1+n, entries:3+n*(fee?3:2), difference:'0'})
  assert.deepEqual(funds,{CASH:700000, MINA:200000-n*amount, 'OP-1042':500000+n*(amount-fee),
    'OP-1402':0, FEE:n*fee})
}

if (process.argv[2] === 'worker') {
  try { await measure(Number(process.argv[3])) } finally { await pool.end() }
} else {
  for (const fee of [0,20]) {
    const child = spawnSync(process.execPath,[process.argv[1],'worker',String(fee)],
      {stdio:'inherit',timeout:180000})
    if (child.status !== 0) {
      console.error(child.error?.message ?? 'Posting or balance audit failed')
      process.exitCode = 1
    }
  }
}
