import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { pool } from './db.js'
import { fresh } from './fixtures.js'
import { transfer } from './payment.js'
import { evidence } from './experiments.js'

const tracks = ['first','replay','pair']
const warmups = 5, samples = 40

async function measure(track) {
  const durations = [], failures = []
  let attempts = 0, receipts = 0, fares = 0, created = 0, replayed = 0
  for (let index = -warmups; index < samples; index++) {
    const run = await fresh()
    const submit = () => transfer(run,'bench','T-827')
    const original = track === 'replay' ? await submit() : null
    const start = performance.now()
    const outcomes = await Promise.allSettled(track === 'pair' ? [submit(),submit()] : [submit()])
    const ms = performance.now()-start
    const audit = await evidence(run)
    try {
      const results = outcomes.map(item=>{
        if (item.status === 'rejected') throw item.reason
        return item.value
      })
      const states = results.map(r=>r.state).sort()
      assert.deepEqual(states,track === 'pair' ? ['created','replayed']
        : [track === 'first' ? 'created' : 'replayed'])
      for (const result of results)
        assert.deepEqual(result.receipt,(original ?? results[0]).receipt)
      assert.equal(audit.fares,1)
      assert.equal(audit.receipts,1)
      assert.equal(audit.attempts,track === 'first' ? 1 : 2)
      assert.equal(audit.accounts.find(a=>a.id==='MINA').balance,180000)
      assert.equal(audit.accounts.find(a=>a.id==='OP-1042').balance,620000)
      if (index >= 0) {
        durations.push(ms)
        attempts += audit.attempts
        receipts += audit.receipts
        fares += audit.fares
        created += states.filter(s=>s==='created').length
        replayed += states.filter(s=>s==='replayed').length
      }
    } catch (error) {
      failures.push({index,run,error:error.message})
    }
  }
  durations.sort((a,b)=>a-b)
  const rank = fraction => durations[Math.ceil(durations.length*fraction)-1]
  const middle = Math.floor(durations.length/2)
  const median = durations.length%2 ? durations[middle] : (durations[middle-1]+durations[middle])/2
  console.log(JSON.stringify({track,warmups,samples,completed:durations.length,
    medianMs:+median.toFixed(3),p95Ms:Number(rank(.95)?.toFixed(3)),created,replayed,
    auditedIncludingSeed:{attempts,receipts,fares},failures}))
  if (failures.length) process.exitCode = 1
}

try {
  if (tracks.includes(process.argv[2])) await measure(process.argv[2])
  else for (const track of tracks)
    execFileSync(process.execPath,[process.argv[1],track],{stdio:'inherit',timeout:240000})
} finally { await pool.end() }
