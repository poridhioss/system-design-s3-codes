import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from './server.js'
import { baseline, InputError } from './workload.js'
import { simulate } from './simulation.js'
import { design, investigate } from './design.js'

const run = overrides => simulate({ ...baseline, ...overrides })
const options = { timeout: 10000 }

describe('Gabtoli sale', options, () => {
  it('distinguishes passenger wait from total queue recovery', () => {
    const r = run()
    const peak = r.series[29]
    assert.deepEqual([peak.offered, peak.accepted, peak.completed, peak.pending], [30000,30000,18000,12000])
    assert.equal(r.trace.committedMs - r.trace.acceptedMs, 20000)
    assert.ok(Math.abs(r.recoveryMs - 12000/(600-30000/270)*1000) <= 10)
    assert.equal(r.counts.completed, 60000)
    assert.equal(r.targets.acknowledgment.met, true)
    assert.equal(r.targets.completion.met, false)
    assert.equal(r.targets.history.met, null)
  })
  it('moves a fixed population without hiding demand', () => {
    const r = run({peakIntents:6000})
    assert.equal(r.counts.completed, 60000)
    assert.equal(r.highWater, 0)
    assert.equal(r.targets.completion.met, true)
  })
  it('keeps market share separate from event demand', () => {
    const a = run()
    const b = run({sectorMonth:'2025-12',sharePct:10})
    assert.equal(a.estimate.sectorPerSec,795e6/2592000)
    assert.equal(b.estimate.sharePerSec,931e6/2678400*10/100)
    assert.deepEqual(a.counts,b.counts)
  })
  it('charges retries and reads without creating extra postings', () => {
    const r = run({retryPct:50,historyPct:100,statusPct:100})
    assert.equal(r.counts.attempts,90000)
    assert.equal(r.targets.history.total,60000)
    assert.ok(r.targets.status.missed > 0)
    assert.equal(r.estimate.rows.entry,120000)
    assert.equal(r.counts.completedPoisha,60000*120000)
  })
  it('counts indexes once and applies retention by record family', () => {
    const e = run().estimate
    assert.equal(e.dataBytes,60000*(200+80+192))
    assert.equal(e.indexBytes,240000*40)
    assert.equal(e.retainedBytesAtOneSalePerDay,60000*2*((240+272)*365+120*30))
    assert.equal(e.offeredRequestBytes,60000*512)
    assert.equal(e.responseBudgetBytes,60000*1024)
  })
  it('exposes the posting bottleneck', () => {
    assert.equal(run({apiUnitsPerSec:10000}).highWater,12000)
    assert.equal(run({postingUnitsPerSec:1000}).highWater,0)
    assert.ok(run({postingCost:2}).highWater>12000)
  })
  it('shows admission loss even when accepted payments meet deadlines', () => {
    const r = run({queueLimit:600})
    assert.ok(r.admissionFraction < 1 && r.highWater <= 600)
    assert.equal(r.targets.completion.met,true)
    assert.equal(r.counts.completed+r.counts.refused,60000)
  })
  it('counts exact deadlines and reports unexpired work separately', () => {
    const r = run({peakIntents:6000,ackMs:10,completionMs:9})
    assert.equal(r.targets.acknowledgment.onTime,60000)
    assert.equal(r.targets.completion.missed,60000)
    const slow = run({postingUnitsPerSec:1,drainSec:0})
    assert.ok(slow.targets.completion.open>0)
    assert.ok(slow.targets.completion.missed>0)
  })
  it('reconciles each snapshot across varied costs and faults', () => {
    for (let i=1; i<=12; i++) {
      const r=run({seed:i, retryPct:7*i, peakIntents:4500*i, apiUnitsPerSec:500*i,
        historyPct:8*i, queueLimit:i*100, outageStartSec:5, outageSec:i})
      for (const p of r.series) {
        assert.equal(p.offered,p.accepted+p.refused+p.apiWaiting)
        assert.equal(p.accepted,p.pending+p.completed)
      }
      for (const v of Object.values(r.targets)) assert.equal(v.onTime+v.open+v.missed,v.total)
    }
  })
})

describe('Authority and observation', options, () => {
  const outage = {...baseline,outageStartSec:30,outageSec:10}
  it('stops writes and drains accepted work after restoration', () => {
    const r=simulate(outage)
    assert.equal(r.series[39].completed,18000)
    assert.equal(r.series[39].accepted,30000)
    assert.ok(r.series[39].refused>0)
    assert.equal(r.trace.committedMs,60000)
    assert.equal(r.counts.pending,0)
    assert.equal(investigate(outage,'inquiry',35000).state,'unknown')
    assert.equal(investigate(outage,'history',35000).asOfMs,30000)
    assert.equal(investigate(outage,'inquiry',40000).state,'pending')
  })
  it('keeps identical timeouts separate from their later evidence', () => {
    const a={...baseline,loss:'beforeAcceptance'}
    const b={...baseline,loss:'afterCommit'}
    assert.deepEqual(investigate(a,'screen',51000),investigate(b,'screen',51000))
    assert.equal(investigate(a,'screen',51000).state,'timeout')
    assert.equal(investigate(a,'inquiry',51000).state,'no accepted record')
    const entry=investigate(b,'inquiry',51000)
    assert.equal(entry.state,'posted')
    assert.equal(entry.payerPoisha+entry.recipientPoisha,0)
    assert.equal(simulate(a).counts.completed,59999)
    assert.equal(simulate(b).counts.completed,60000)
  })
  it('keeps a declined transfer out of both accounts', () => {
    const s={...baseline,declineSelected:1}
    const r=simulate(s)
    assert.equal(r.counts.failed,1)
    assert.equal(r.counts.completed,59999)
    assert.equal(r.estimate.rows.entry,119998)
    assert.equal(investigate(s,'inquiry',51000).state,'declined')
    assert.equal(investigate(s,'history',51000).state,'no visible entry')
    for (const p of r.series) assert.equal(p.accepted,p.completed+p.failed+p.pending)
  })
  it('keeps API work visible when the observation window closes', () => {
    const r=run({apiUnitsPerSec:1,drainSec:0})
    assert.equal(r.counts.apiWaiting,59700)
    assert.equal(r.counts.accepted,300)
    assert.equal(r.counts.completed,296)  // Six of the last ten fit the final posting interval.
    assert.equal(r.counts.pending,4)
  })
  it('isolates unsafe policies and resets deterministically', () => {
    const before=run()
    assert.ok(simulate({...outage,policy:'ackBeforeSave'}).counts.falseAcks>0)
    assert.ok(simulate({...outage,policy:'writeWithoutAuthority'}).counts.unsafeWrites>0)
    assert.deepEqual(run(),before)
  })
  it('rejects malformed versions, identities, times and units', () => {
    for (const invalid of [{model:'v0'},{schema:2},{selected:0},{fare:1.5},{fare:2**54},
      {currency:'USD'},{unit:'taka'},{peakSec:300},{peakIntents:70000},{copies:-1},
      {outageSec:361},{name:'private'},{apiUnitsPerSec:0}]) assert.throws(()=>run(invalid),InputError)
    assert.throws(()=>investigate(baseline,'screen',-1),InputError)
  })
  it('round trips the design without trusting previous results', () => {
    const saved=design(baseline)
    assert.deepEqual(design(JSON.parse(JSON.stringify(saved)).scenario),saved)
  })
})

describe('HTTP service', options, () => {
  it('serves the baseline, investigation and replay with bounded input', async t => {
    const server=createApp().listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(()=>server.close())
    const base='http://127.0.0.1:'+server.address().port
    const post=(path,body,type='application/json')=>fetch(base+'/api/'+path,{
      method:'POST',headers:{'content-type':type},body:JSON.stringify(body)})
    assert.equal((await (await fetch(base+'/health')).json()).model,baseline.model)
    assert.deepEqual((await (await fetch(base+'/api/baseline')).json()).scenario,baseline)
    assert.equal((await (await post('simulate',baseline)).json()).highWater,12000)
    const saved=await (await post('design',baseline)).json()
    saved.report.counts.completed=1
    assert.deepEqual(await (await post('design',saved)).json(),design(baseline))
    const obs=await (await post('observe',{scenario:baseline,view:'screen',atMs:31000})).json()
    assert.equal(obs.state,'accepted')
    assert.ok(!('committedMs' in obs))
    assert.equal((await post('simulate',{})).status,400)
    assert.equal((await post('simulate',{},'text/plain')).status,415)
    assert.equal((await post('simulate',{x:'x'.repeat(17000)})).status,413)
  })
})
