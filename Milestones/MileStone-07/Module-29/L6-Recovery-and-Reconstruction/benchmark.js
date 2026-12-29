import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { reconstruct } from './reconstruction.js'
import { audit, prepareAudit } from './audit.js'
import { pool } from './db.js'
import { experiment } from './experiments.js'

const tracks = ['full','checkpoint','validation','audit']
function measure(track,base,target) {
  const {checkpoint,grouped,kinds,balances} = prepareAudit(base,target)
  const opening = {balances:Object.fromEntries(Object.keys(kinds).map(k=>[k,0])),covered:[]}
  const operations = {
    full:()=>reconstruct(opening,grouped,kinds),
    checkpoint:()=>reconstruct(checkpoint,grouped,kinds),
    validation:()=>prepareAudit(base,target),
    audit:()=>audit(base,target)
  }
  const run = operations[track]
  assert.deepEqual(operations.full().balances,balances)
  assert.deepEqual(operations.checkpoint().balances,balances)
  assert.equal(operations.audit().state,'matched')
  const warmup = 200, samples = 100, batch = 50
  for (let i=0;i<warmup;i++) run()
  const times = []
  let latest
  for (let i=0;i<samples;i++) {
    const start = performance.now()
    for (let j=0;j<batch;j++) latest=run()
    times.push((performance.now()-start)*1000/batch)
  }
  assert.deepEqual(latest.balances ?? latest.verifiedSource.first.balances,balances)
  times.sort((a,b)=>a-b)
  return {track,warmup,samples,batch,unit:'microseconds per call, batch means',
    median:(times[49]+times[50])/2,p95:times[94]}
}

function child(track,base,target) {
  return new Promise((resolve,reject)=>{
    const worker = fork(fileURLToPath(import.meta.url),[track],{timeout:30000})
    let result
    worker.once('message',value=>{result=value})
    worker.once('error',reject)
    worker.once('exit',code=>code===0 && result ? resolve(result) : reject(Error('Failed '+track)))
    worker.send({base,target})
  })
}

if (process.send) {
  process.once('message',async ({base,target})=>{
    process.send(measure(process.argv[2],base,target))
    await pool.end()
    process.disconnect()
  })
} else {
  try {
    const start=performance.now()
    const {run,observations:[,base,target]} = await experiment('mina')
    const scenarioMs=performance.now()-start
    const times=[]
    for (const track of tracks) times.push(await child(track,base,target))
    console.log(JSON.stringify({run,scenarioMs,scenarioIncludes:'fresh writes, observer control and three captures',
      rows:target.entries.length,covered:base.entries.length,delta:target.entries.length-base.entries.length,
      measurements:times},null,2))
  } finally { await pool.end() }
}
