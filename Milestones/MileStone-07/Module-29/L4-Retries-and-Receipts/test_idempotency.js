import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { pool, setup, transaction } from './db.js'
import { fresh, authorize, fare } from './fixtures.js'
import { claim, scope, advance, recover } from './receipts.js'
import { transfer } from './payment.js'
import { race, evidence } from './experiments.js'
import { history, lookup } from './history.js'
import { createApp } from './server.js'

let server
async function api(run,path,status,body,key) {
  const response = await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
    method:body ? 'POST':'GET',signal:AbortSignal.timeout(12000),
    headers:{'Content-Type':'application/json',...(run && {'X-Run':run}),
      ...(key && {'Idempotency-Key':key})},body:body ? JSON.stringify(body) : undefined
  })
  const result = await response.json()
  assert.equal(response.status,status,JSON.stringify(result))
  return result
}

async function audit(run,count) {
  const {accounts,fares,receipts} = await evidence(run)
  assert.deepEqual([fares,receipts],[count,count])
  assert.deepEqual(Object.fromEntries(accounts.map(a=>[a.id,a.balance])),{
    CASH:800000, MINA:300000-count*120000, 'OP-1042':500000+count*120000,'OP-1402':0,FEE:0
  })
  const {rows} = await pool.query(`SELECT j.id FROM journals j JOIN entries e
    ON j.run=e.run AND j.id=e.journal WHERE j.run=$1 AND payment<>'OPEN'
    GROUP BY j.id HAVING count(*)=2 AND sum(CASE side WHEN 'D' THEN amount ELSE -amount END)=0`,[run])
  assert.equal(rows.length,count)
}

describe('Payment idempotency',{timeout:120000},()=>{
  before(async()=>{
    await setup()
    server=createApp().listen(0,'127.0.0.1')
    await once(server,'listening')
  })
  after(async()=>{ server?.close(); await pool.end() })
  it('creates one receipt and replays after a real HTTP disconnect',async()=>{
    const {run,order}=await api(null,'runs',201,{})
    await audit(run,0)
    const key='lost'
    await assert.rejects(api(run,'experiments/lost-reply',201,{confirm:true,order},key),
      e=>e.cause?.code==='UND_ERR_SOCKET' || e.cause?.code==='ECONNRESET')
    const original=await api(run,'receipt',200,null,key)
    const retry=await api(run,'payments',200,{order,confirm:true},key)
    assert.deepEqual(original.receipt,retry.receipt)
    assert.equal(retry.receipt.payment,'PAY-30000')
    assert.equal((await api(run,'evidence',200)).attempts,2)
    const entries=await api(run,'journals/PAY-30000',200)
    assert.equal(entries[0].journal,retry.receipt.journal)
    assert.deepEqual(entries.map(e=>[e.account,e.amount]),[['MINA',120000],['OP-1042',120000]])
    const {next}=await history(run,'MINA',1)
    assert.equal((await history(run,'MINA',1,next)).page[0].payment,'OPEN')
    await audit(run,1)
  })
  it('keeps the receipt across replacement of the payment process',async()=>{
    const run=await fresh()
    const program=`import {transfer} from './payment.js'; import {pool} from './db.js'
      console.log(JSON.stringify(await transfer('${run}','restart','T-827')));await pool.end()`
    const request=()=>JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',program],
      {timeout:15000,encoding:'utf8'}))
    const a=request(), b=request()
    assert.equal(a.state,'created')
    assert.equal(b.state,'replayed')
    assert.deepEqual(a.receipt,b.receipt)
    assert.notEqual(a.attempt,b.attempt)
    await audit(run,1)
  })
  it('checks scope, explicit confirmation, key and saved terms',async()=>{
    const run=await fresh(), other=await fresh()
    const body={order:'T-827',confirm:true}
    await api(run,'payments',400,body)
    await api(run,'payments',400,{...body,caller:'mina'},'a')
    await api(run,'payments',400,{...body,confirm:false},'a')
    await api(run,'payments',201,body,'a')
    await api(null,'receipt',403,null,'a')
    await api(other,'receipt',404,null,'a')
    await assert.rejects(recover(pool,[run,'another','transfer','a']),{status:404})
    await assert.rejects(recover(pool,[run,'mina','another','a']),{status:404})
    await api(other,'payments',201,body,'a')
    for (const change of [{recipient:'OP-1402'},{amount:119999},{fee:1},{}]) {
      const {order}=await api(run,'orders',201,{...fare,...change})
      await api(run,'payments',409,{confirm:true,order},'a')
    }
    for (const change of [{amount:0},{amount:0.5},{amount:'120000'},{fee:-1},
      {amount:Number.MAX_SAFE_INTEGER+1},{recipient:'MINA'},{currency:'USD'}])
      await api(run,'orders',400,{...fare,...change})
    await audit(run,1)
  })
  for(const ending of ['commit','rollback','changed','timeout']) {
    it('confirms an actual blocking session: '+ending,async()=>{
      const {writer,waiter,observed,results:[a,b],evidence:e}=await race(ending)
      console.log({ending,writer,waiter,observed,first:a.state??a.error,second:b.state??b.error})
      assert.equal(observed,true)
      assert.notEqual(writer,waiter)
      assert.equal(e.attempts,2)
      if(ending==='commit') assert.deepEqual(a.receipt,b.receipt)
      if(ending==='rollback') {assert.equal(a.error,'A rolled back');assert.equal(b.state,'created')}
      if(ending==='changed') assert.equal(b.status,409)
      if(ending==='timeout') {
        assert.equal(b.status,503)
        assert.deepEqual((await transfer(e.run,'race','T-827')).receipt,a.receipt)
      }
      await audit(e.run,1)
    })
  }
  it('cannot commit an unfinished claim or leak a rolled back posting',async()=>{
    const run=await fresh()
    await assert.rejects(transaction(c=>claim(c,scope(run,'key'))),{code:'23503'})
    await assert.rejects(transfer(run,'key','T-827',{posted:c=>c.query('SELECT 1/0')}),{code:'22012'})
    await audit(run,0)
    await assert.rejects(lookup(run,'PAY-30000'),{status:404})
    await transfer(run,'key','T-827')
    await audit(run,1)
  })
  it('simulates a lost database acknowledgment after a real commit',async()=>{
    const run=await fresh()
    await assert.rejects(transfer(run,'key','T-827',{posted(client){
      const query=client.query.bind(client)
      client.query=async(sql,...params)=>{
        const result=await query(sql,...params)
        if(sql==='COMMIT') throw Error('Simulated loss of acknowledgment')
        return result
      }
    }}),{status:503})
    assert.equal((await transfer(run,'key','T-827')).state,'replayed')
    await audit(run,1)
  })
  it('keeps a binding before, at and beyond the body expiry',async()=>{
    const run=await fresh()
    const first=await transfer(run,'key','T-827')
    await advance(run,23)
    assert.deepEqual((await transfer(run,'key','T-827')).receipt,first.receipt)
    assert.equal((await advance(run,1)).removed,1)
    for(const hours of [0,1,1440]){
      await advance(run,hours)
      const result=await api(run,'payments',410,{confirm:true,order:'T-827'},'key')
      assert.equal(result.id,first.receipt.id)
      assert.equal(result.receipt,undefined)
    }
    const order=await authorize(run,{...fare,recipient:'OP-1402'})
    await assert.rejects(transfer(run,'key',order),{status:409})
    await audit(run,1)
  })
  it('replays a split fare after a burst without duplicating fee income',async()=>{
    const run=await fresh()
    const {order}=await api(run,'orders',201,{...fare,fee:2000})
    const results=await Promise.all(Array.from({length:8},()=>transfer(run,'burst',order)))
    assert.equal(results.filter(r=>r.state==='created').length,1)
    assert.equal(new Set(results.map(r=>r.attempt)).size,8)
    for(const result of results) assert.deepEqual(result.receipt,results[0].receipt)
    const {accounts,attempts,receipts,fares}=await evidence(run)
    assert.deepEqual([attempts,receipts,fares],[8,1,1])
    assert.deepEqual(Object.fromEntries(accounts.map(a=>[a.id,a.balance])),{
      CASH:800000, MINA:180000, 'OP-1042':618000,'OP-1402':0,FEE:2000
    })
    const [first]=await lookup(run,'PAY-30000')
    await assert.rejects(pool.query('UPDATE entries SET amount=1 WHERE run=$1 AND entry_id=$2',
      [run,first.entry_id]),/immutable/)
    await assert.rejects(pool.query('DELETE FROM claims WHERE run=$1',[run]),/immutable/)
  })
  it('allows equal fares with separate keys and exposes the limit for one order',async()=>{
    for(const same of [false,true]){
      const run=await fresh()
      await transfer(run,'one','T-827')
      await transfer(run,'two',same?'T-827':await authorize(run,fare))
      await assert.rejects(transfer(run,'three','T-827'),/Insufficient funds/)
      await audit(run,2)
    }
  })
})
