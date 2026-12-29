import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { pool, setup, transaction, connectionFailed } from './db.js'
import { fresh } from './fixtures.js'
import { transfer } from './payment.js'
import { capture, freeze } from './observations.js'
import { experiment, scenarios } from './experiments.js'
import { audit, prepareAudit } from './audit.js'
import { reconstruct } from './reconstruction.js'
import { createApp } from './server.js'

const cases = {}
const counts = v=>[v.entries.length,v.journals.length,v.receipts.length,v.attempts.length]
const mina = v=>v.accounts.find(a=>a.id==='MINA').balance
const last = name=>cases[name].observations.at(-1)
const copy = structuredClone

describe('Recovery and balance reconstruction',{timeout:120000},()=>{
  before(async()=>{
    await setup()
    for (const name of scenarios) cases[name] = await experiment(name)
  })
  after(async()=>pool.end())

  it('verifies the opening and both complete payments',()=>{
    const [opening,fare,posted]=cases.mina.observations
    assert.deepEqual([opening,fare,posted].map(mina),[300000,180000,80000])
    assert.deepEqual(counts(posted),[7,3,2,2])
    const {verifiedSource:v}=audit(fare,posted)
    assert.deepEqual(v.first.balances,{CASH:400000,MINA:80000,SISTER:200000,TICKET:120000,FEE:0,MEDICINE:0})
    assert.deepEqual(v.first,v.second)
    assert.deepEqual(v.first.balances,v.full.balances)
    assert.equal(v.first.applied.length,1)
    assert.equal(v.full.applied.length,3)
  })

  it('holds an old view while the Read Committed reader changes',()=>{
    assert.deepEqual(cases.mina.details.readers,{before:[180000,180000],repeatableRead:180000,
      readCommitted:80000,fresh:80000})
  })
  it('retains an attempt but rolls back every leg and claim',()=>{
    assert.equal(cases.rollback.details.uncommitted,80000)
    assert.equal(mina(last('rollback')),180000)
    assert.deepEqual(counts(last('rollback')),[5,2,1,2])
    assert.equal(last('rollback').claims.length,1)
  })
  it('recovers the original key even after the reply expires',()=>{
    const {lookup,afterExpiry}=cases['lost-reply'].details
    assert.equal(lookup.state,'replayed')
    assert.equal(afterExpiry.state,'expired')
    assert.equal(afterExpiry.id,lookup.receipt.id)
    assert.equal(afterExpiry.payment,lookup.receipt.payment)
    assert.equal(last('lost-reply').receipts.some(r=>r.available),false)
    assert.deepEqual(counts(last('lost-reply')),[7,3,2,2])
  })
  it('detects later visibility below the previous maximum',()=>{
    const {missed,arrived}=cases.disjoint.details.cutoff
    assert.equal(missed.length,2)
    assert.deepEqual(arrived,missed)
    const [,base,end]=cases.disjoint.observations
    assert.equal(audit(base,end).verifiedSource.first.balances.MINA,30000)
  })
  it('preserves one snapshot even if a new payment commits between pages',async()=>{
    const run=await fresh('mina')
    let changed=false
    const view=await capture(run,'before',0,null,async(table,count)=>{
      if (table==='accounts' && count===3) {
        await transfer(run,'fare','prior')
        changed=true
      }
    })
    assert.ok(changed)
    assert.deepEqual(counts(view),[3,1,0,0])
    const later=await capture(run,'after',1)
    assert.equal(audit(view,later).verifiedSource.first.balances.MINA,180000)
  })
  it('preserves a valid fee split and detects changed authorization',()=>{
    const [base,end]=cases.fee.observations
    const {balances}=audit(base,end).verifiedSource.first
    assert.equal(balances.FEE,500)
    assert.equal(balances.TICKET,69500)
    const bad=copy(end)
    bad.instructions.find(i=>i.payment!=='OPEN').fee++
    assert.throws(()=>audit(base,bad),/terms/)
  })
  it('rejects earlier targets and unrelated runs',()=>{
    const [open,fare]=cases.mina.observations
    assert.throws(()=>audit(fare,open),/history/)
    assert.throws(()=>audit(open,last('rollback')),/history/)
  })
  it('inspects every legal base and target without changing data',async()=>{
    for (const {observations:views,run} of Object.values(cases)) {
      const before=JSON.stringify(views)
      for (const target of [...views].reverse()) for (const base of views.slice(0,target.sequence+1)) {
        const v=audit(base,target).verifiedSource
        assert.equal(v.first.applied.length,target.journals.length-base.journals.length)
        assert.deepEqual(v.sql,v.stored)
      }
      assert.equal(JSON.stringify(views),before)
      const {observed,...rest}=views.at(-1)
      const {observed:again,...freshView}=await capture(run,rest.step,rest.sequence)
      assert.deepEqual(freshView,rest)
    }
  })

  for (const [name,mutate] of [
    ['repeated entry',v=>v.entries.push(v.entries[0])],
    ['missing OPEN',v=>v.journals.splice(v.journals.findIndex(j=>j.payment==='OPEN'),1)],
    ['partial leg',v=>v.entries.pop()],
    ['changed base',v=>v.accounts[0].balance++],
    ['altered account kind',v=>v.accounts[0].kind='expense'],
    ['altered currency',v=>v.entries[0].currency='USD'],
    ['changed covered identity',v=>v.entries[0].entry_id='99999999'],
    ['wrong side',v=>v.entries[0].side='C'],
    ['missing receipt',v=>v.receipts.pop()],
    ['unsealed journal',v=>v.journals[0].sealed=false],
    ['missing claim',v=>v.claims.pop()],
    ['changed posted time',v=>v.journals[0].posted_at='yesterday']
  ]) it('rejects '+name,()=>{
    const base=copy(cases.mina.observations[1])
    mutate(base)
    assert.throws(()=>audit(base,last('mina')),e=>e.status===422)
  })

  it('rejects a second economic effect on a single fixed order despite balanced accounts',async()=>{
    const run=await fresh('mina')
    const base=await capture(run,'opening',0)
    await transfer(run,'original','prior')
    await transfer(run,'different-key','prior')
    const target=await capture(run,'twice',1)
    assert.equal(mina(target),60000)
    assert.throws(()=>audit(base,target),/Multiple payments/)
  })
  it('rejects reappearing expired bodies in a later observation',()=>{
    const expired=last('lost-reply')
    const later=copy(expired)
    later.sequence++
    later.receipts[0].available=true
    assert.throws(()=>audit(expired,later),/Covered evidence/)
  })
  it('keeps a simulated display error separate from a redirected credit',()=>{
    const [,base,end]=cases.mina.observations
    const wrong=audit(base,end,'redirect')
    assert.equal(wrong.comparison.balances.MINA,80000)
    assert.equal(wrong.comparison.balances.SISTER,100000)
    assert.equal(wrong.problems[0].actual,'TICKET')
    const display=audit(base,end,'display')
    assert.equal(display.comparison.display.MINA,180000)
    assert.equal(display.comparison.balances.SISTER,200000)
    assert.equal(mina(end),80000)
  })
  it('finds both missing references despite equal balances',()=>{
    const [base,,end]=cases.opposite.observations
    const omitted=audit(base,end,'omit')
    assert.equal(omitted.state,'mismatch')
    assert.equal(omitted.comparison.allBalancesMatch,true)
    assert.equal(omitted.comparison.entryCount,3)
    assert.deepEqual(omitted.problems.map(p=>p.receipt),end.receipts.map(r=>r.id))
    const unknown=audit(base,end,'unknown')
    assert.equal(unknown.state,'unresolved')
    assert.equal(unknown.verifiedSource,undefined)
  })
  it('skips covered journals and repeated complete journals without mutating inputs',()=>{
    const [,base,end]=cases.mina.observations
    const {checkpoint,grouped,kinds,balances}=freeze(prepareAudit(base,end))
    const result=reconstruct(checkpoint,freeze([...grouped,...grouped]),kinds)
    assert.deepEqual(result.balances,balances)
    assert.equal(result.applied.length,1)
    assert.notEqual(result.balances,checkpoint.balances)
  })
  it('supports expense and equity signs with whole poisha',()=>{
    const rows=[{id:'one',entries:[{account_id:'E',side:'D',amount:1},{account_id:'Q',side:'C',amount:1}]}]
    const {balances}=reconstruct({balances:{E:0,Q:0},covered:[]},rows,{E:'expense',Q:'equity'})
    assert.deepEqual(balances,{E:1,Q:1})
  })
  it('does not round a sum beyond safe integer precision',()=>{
    assert.throws(()=>reconstruct({balances:{A:Number.MAX_SAFE_INTEGER},covered:[]},
      [{id:'x',entries:[{account_id:'A',side:'D',amount:1}]}],{A:'asset'}),RangeError)
  })
  it('protects historical entries and receipts against edits',async()=>{
    const run=cases.mina.run
    for (const q of ['UPDATE entries SET amount=1','DELETE FROM receipts'])
      await assert.rejects(pool.query(q+' WHERE run=$1',[run]),/immutable/)
  })
  it('deduplicates an original key and rejects changed terms',async()=>{
    const run=await fresh('mina')
    const results=await Promise.all([transfer(run,'key','prior'),transfer(run,'key','prior')])
    assert.equal(results[0].receipt.id,results[1].receipt.id)
    await assert.rejects(transfer(run,'key','B'),/different terms/)
    assert.deepEqual(counts(await capture(run,'final',0)),[5,2,1,3])
  })
  it('preserves the first read failure and releases the connection',async()=>{
    await assert.rejects(capture(randomUUID(),'x',0),/Unknown run/)
    await assert.rejects(transaction(c=>c.query('SELECT 1/0')),e=>e.code==='22012')
    assert.equal((await pool.query('SELECT 1')).rowCount,1)
    assert.ok(connectionFailed(Error('Query read timeout')))
    assert.equal(connectionFailed({code:'57014',message:'statement timeout'}),false)
  })
  it('handles injected disconnects at rollback and commit without reusing a failed client',async()=>{
    for (const phase of ['ROLLBACK','COMMIT']) {
      const disconnected=Object.assign(Error('Connection terminated'),{code:'ECONNRESET'})
      await assert.rejects(transaction(async c=>{
        const original=c.query.bind(c)
        c.query=(sql,...args)=>sql===phase ? Promise.reject(disconnected) : original(sql,...args)
        if (phase==='ROLLBACK') throw Error('first failure')
      }),phase==='COMMIT' ? /unconfirmed/ : /first failure/)
    }
    assert.equal((await pool.query('SELECT 1')).rowCount,1)
  })
  it('cancels pagination without losing committed evidence',async()=>{
    const control=new AbortController()
    await assert.rejects(capture(cases.mina.run,'posted',2,control.signal,()=>control.abort()),
      e=>e.name==='AbortError')
    assert.equal(mina(await capture(cases.mina.run,'posted',2)),80000)
  })

  async function withAPI(options,work) {
    const server=createApp(options).listen(0,'127.0.0.1')
    await once(server,'listening')
    const call=async(path,status,body)=>{
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,
        body===undefined ? {} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
      assert.equal(response.status,status,path)
      return response.json()
    }
    try { await work(call) } finally { server.close();server.closeAllConnections() }
  }

  it('serves recordings and an isolated export, and expires the prior selection',async()=>{
    await withAPI({capacity:1},async call=>{
      const {recordings}=await call('cases',200)
      assert.deepEqual(Object.keys(recordings.runs),['A','B','C','E','G'])
      const a=await call('runs',201,{scenario:'mina'})
      const path='runs/'+a.run
      assert.deepEqual(await call(path,200),a)
      const data=await call(path+'/export',200)
      assert.deepEqual(await call(path+'/observations/fare',200),data.observations[1])
      await call(path+'/observations/nonexistent',404)
      await call(path+'/audit',422,{base:'posted',target:'fare'})
      await call(path+'/audit',400,{base:'fare',target:'posted',cash:'1'})
      await call(path+'/audit',422,{base:'fare',target:'posted',fault:'omit'})
      assert.equal((await call(path+'/audit',200,{base:'fare',target:'posted'})).state,'matched')
      assert.deepEqual(await call(path+'/export',200),data)
      const b=await call('runs',201,{scenario:'mina'})
      assert.notEqual(a.run,b.run)
      await call(path,404)
    })
  })
  it('rejects invalid fields, SQL, oversize bodies and concurrent work',async()=>{
    let release,entered
    const wait=new Promise(resolve=>{release=resolve})
    const started=new Promise(resolve=>{entered=resolve})
    await withAPI({runCase:async()=>{entered();await wait;return cases.mina}},async call=>{
      await call('runs/nope',400)
      await call('runs',400,{scenario:'SELECT 1'})
      await call('runs',400,{scenario:'mina',amount:1})
      await call('runs',413,{scenario:'a'.repeat(2200)})
      const first=call('runs',201,{scenario:'mina'})
      await started
      try { await call('runs',409,{scenario:'mina'}) } finally { release() }
      await first
    })
  })
  it('aborts an abandoned HTTP run and permits a fresh experiment',async()=>{
    let enter,finish
    const entered=new Promise(resolve=>{enter=resolve})
    const stopped=new Promise(resolve=>{finish=resolve})
    let calls=0
    const app=createApp({runCase:async (name,signal)=>{
      if (calls++>0) return cases.mina
      enter()
      await once(signal,'abort')
      finish()
      signal.throwIfAborted()
    }})
    const server=app.listen(0,'127.0.0.1')
    await once(server,'listening')
    const url='http://127.0.0.1:'+server.address().port+'/api/runs'
    const opts={method:'POST',headers:{'Content-Type':'application/json'},body:'{"scenario":"mina"}'}
    try {
      const controller=new AbortController()
      const request=fetch(url,{...opts,signal:controller.signal})
      await entered
      controller.abort()
      await assert.rejects(request,e=>e.name==='AbortError')
      await stopped
      assert.equal((await fetch(url,opts)).status,201)
    } finally {server.close();server.closeAllConnections()}
  })
  it('reports unavailable evidence without exposing connection details',async()=>{
    await withAPI({runCase:async()=>{throw Error('private connection string')}},async call=>{
      const body=await call('runs',503,{scenario:'mina'})
      assert.doesNotMatch(body.error,/private/)
    })
  })
})
