import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { prepare } from './experiments.js'
import { transfer } from './payment.js'
import { evidence } from './evidence.js'
import { pool } from './db.js'
import { outcome } from './schedule.js'

const tracks = ['disjoint','exact','counters']
function latency(values) {
  values.sort((a,b)=>a-b)
  const percentile = p => Number(values[Math.ceil(p*values.length)-1].toFixed(3))
  return {n:values.length,medianMs:percentile(.5),p95Ms:percentile(.95)}
}

async function measure(fixture) {
  const pairs=[], attempts=[]
  let created=0, declines=0
  for (let i=-5;i<40;i++) {
    const run = await prepare(fixture)
    const start = performance.now()
    const states = await Promise.all(['A','B'].map(async id=>{
      const begin = performance.now()
      const result = await outcome(()=>transfer(run,id,id))
      if (i>=0) attempts.push(performance.now()-begin)
      return result.state
    }))
    const elapsed = performance.now()-start
    const {balances,claims,effects} = await evidence(run)
    const count = states.filter(s=>s==='created').length
    assert.equal(count,fixture==='counters'?1:2)
    assert.equal(states.filter(s=>s==='declined').length,2-count)
    assert.equal(claims.length,count)
    assert.equal(effects.filter(e=>e.receipt).length,count*2)
    assert.equal(balances.MINA,fixture==='exact'?0:30000)
    assert.equal(balances.SISTER,fixture==='disjoint'?30000:100000)
    assert.equal(balances.TICKET+balances.MEDICINE,fixture==='exact'?100000:count*70000)
    if (i>=0) { pairs.push(elapsed); created+=count; declines+=2-count }
  }
  return {fixture,warmups:5,pairs:latency(pairs),attempts:latency(attempts),created,declines,retries:0}
}
const track=process.argv[2]
if (!track) {
  for (const name of tracks) execFileSync(process.execPath,[fileURLToPath(import.meta.url),name],
    {stdio:'inherit',timeout:180000})
} else {
  assert.ok(tracks.includes(track))
  try { console.log(JSON.stringify(await measure(track))) } finally { await pool.end() }
}
