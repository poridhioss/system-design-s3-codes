import { describe, it, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { pool, transaction } from './db.js'
import { fresh, createInstruction } from './fixtures.js'
import { terms, startJournal, seal, addEntry } from './records.js'
import { post, postInside, checkDraft, expected } from './ledger.js'
import { lookup, balances, history } from './history.js'
import { createApp } from './server.js'

after(() => pool.end())
const options = {timeout:25000}
const fare = 'PAY-30000'
const debit = {account:'MINA', side:'D', currency:'BDT', amount:120000}
const credit = {...debit,account:'OP-1042',side:'C'}
const books = async (run,client) => Object.fromEntries((await balances(run,client)).map(a=>[a.id,a.balance]))
async function snapshot(run) {
  const counts = await pool.query(`SELECT
    (SELECT count(*) FROM entries WHERE run=$1) AS entries,
    (SELECT count(*) FROM journals WHERE run=$1) AS journals`,[run])
  return {...counts.rows[0], balances:await books(run)}
}

describe('Provider books',options,()=>{
  it('explains opening funds and the original fare',async()=>{
    const r=await fresh()
    assert.deepEqual(await books(r),{CASH:700000,MINA:200000,'OP-1042':500000,'OP-1402':0,FEE:0})
    assert.equal((await lookup(r,'OPEN')).length,3)
    const {journal}=await post(r,fare,[credit,debit])
    const rows=await lookup(r,fare)
    assert.deepEqual(rows.map(({account,amount,currency,side})=>({account,amount,currency,side})),[debit,credit])
    assert.ok(rows.every(x=>x.journal===journal))
    assert.deepEqual(await books(r),{CASH:700000,MINA:80000,'OP-1042':620000,'OP-1402':0,FEE:0})
  })
  it('credits fee income under a separate agreement',async()=>{
    const r=await fresh()
    await post(r,'SPLIT')
    assert.deepEqual((await lookup(r,'SPLIT')).map(e=>[e.account,e.amount]),
      [['MINA',120000],['OP-1042',118000],['FEE',2000]])
    assert.deepEqual(await books(r),{CASH:700000,MINA:80000,'OP-1042':618000,'OP-1402':0,FEE:2000})
  })
  it('separates a one-poisha error from a balanced wrong destination',async()=>{
    const r=await fresh(), t=await terms(pool,r,'SPLIT'), before=await snapshot(r)
    const rows=expected(t)
    rows[1].amount--
    assert.equal(checkDraft(t,rows).differencePoisha,'1')
    await assert.rejects(post(r,'SPLIT',rows),/differs/)
    const wrong=[debit,{...credit,account:'OP-1402'}]
    assert.deepEqual(checkDraft(await terms(pool,r,'CHECK'),wrong),
      {differencePoisha:'0',balanced:true,matches:false})
    for (const draft of [wrong,[],[debit],[debit,credit,debit,credit],
      [{...debit,account:credit.account},{...credit,account:'MINA'}],
      [debit,{...credit,currency:'INR'}],[debit,{...credit,side:'X'}]])
      await assert.rejects(post(r,'CHECK',draft),/differs|currency|side/)
    assert.deepEqual(await snapshot(r),before)
  })
  it('rejects nonpositive, fractional and unsafe amounts',async()=>{
    const r=await fresh(), t=await terms(pool,r,fare)
    for (const amount of [0,-1,0.01,NaN,Infinity,'120000',Number.MAX_SAFE_INTEGER+1])
      assert.throws(()=>checkDraft(t,[{...debit,amount},credit]),/poisha/)
    const high={...debit,amount:Number.MAX_SAFE_INTEGER}
    assert.equal(checkDraft(t,[high,high]).differencePoisha,'18014398509481982')
  })
  it('rejects fees outside the authorized total and unknown merchants',async()=>{
    const r=await fresh()
    const valid={recipient:'OP-1042',currency:'BDT',amount:100}
    for (const change of [{fee:100},{fee:-1},{fee:0.5},{amount:200001},{recipient:'FEE'},{currency:'INR'}])
      await assert.rejects(createInstruction(r,{...valid,...change}),/poisha|merchant/)
    const draft=expected(await terms(pool,r,'SPLIT'))
    draft[1].amount--
    draft[2].amount++
    await assert.rejects(post(r,'SPLIT',draft),/differs/)
  })
  it('rejects a second posting for one payment and prevents overspending',async()=>{
    const r=await fresh()
    const id=await createInstruction(r,{recipient:'OP-1042',amount:1,currency:'BDT'})
    await post(r,id)
    await assert.rejects(post(r,id),{code:'23505'})
    await post(r,fare)
    const before=await snapshot(r)
    await assert.rejects(post(r,'SPLIT'),/Insufficient/)
    assert.deepEqual(await snapshot(r),before)
  })
})

describe('Independent PostgreSQL evidence',options,()=>{
  it('hides the first update and rolls back after a real SQL error',async()=>{
    const r=await fresh(), before=await snapshot(r)
    await assert.rejects(transaction(async c=>{
      const id=await startJournal(c,r,fare)
      await addEntry(c,r,id,debit)
      assert.equal((await books(r,c)).MINA,80000)
      assert.deepEqual(await snapshot(r),before)
      await c.query('SELECT 1/0')
    }),{code:'22012'})
    assert.deepEqual(await snapshot(r),before)
    console.log('Rollback verified',before)
  })
  it('lets the caller roll back the complete posting',async()=>{
    const r=await fresh(), before=await snapshot(r)
    await assert.rejects(transaction(async c=>{
      await postInside(c,r,fare)
      assert.equal((await lookup(r,fare,c)).length,2)
      throw Error('caller aborted')
    }),/caller aborted/)
    assert.deepEqual(await snapshot(r),before)
  })
  it('rejects empty, unsealed, missing and unequal journals at commit',async()=>{
    const r=await fresh(), before=await snapshot(r)
    for(const [rows,finalize] of [[[],true],[[debit,credit],false],[[debit],true],
      [[debit,{...credit,amount:119999}],true]]) {
      let reachedCommit=false
      await assert.rejects(transaction(async c=>{
        const id=await startJournal(c,r,fare)
        for(const row of rows) await addEntry(c,r,id,row)
        if(finalize) await seal(c,r,id)
        reachedCommit=true
      }),{code:'23514',message:'incomplete journal'})
      assert.ok(reachedCommit)
      assert.deepEqual(await snapshot(r),before)
    }
    console.log('Direct SQL rejected at commit. Surviving state',before)
  })
  it('prevents late inserts, edits and deletes',async()=>{
    const r=await fresh(), {journal}=await post(r,fare), before=await snapshot(r)
    await assert.rejects(addEntry(pool,r,journal,credit),/sealed/)
    for (const sql of ['UPDATE entries SET amount=1','DELETE FROM entries',
      'UPDATE journals SET sealed=false','DELETE FROM journals',
      'UPDATE instructions SET amount=9000','DELETE FROM instructions'])
      await assert.rejects(pool.query(sql+' WHERE run=$1',[r]),/immutable/)
    assert.deepEqual(await snapshot(r),before)
  })
  it('rejects invalid sides, currency and negative amounts even through SQL',async()=>{
    const r=await fresh(), before=await snapshot(r)
    for(const patch of [{side:'X'},{currency:'INR'},{amount:-1}]){
      await assert.rejects(transaction(async c=>{
        const id=await startJournal(c,r,fare)
        await addEntry(c,r,id,{...debit,...patch})
      }),/constraint|mismatch/)
    }
    assert.deepEqual(await snapshot(r),before)
  })
  it('preserves ties and microseconds across one-row pages',async()=>{
    const r=await fresh()
    for(const fraction of ['123456','123789','123789']){
      await transaction(async c=>{
        const payment=await createInstruction(r,{recipient:'OP-1042',amount:1,currency:'BDT'},c)
        const {rows:[{id}]}=await c.query(`INSERT INTO journals(run,id,payment,currency,posted_at)
          VALUES($1,gen_random_uuid(),$2,'BDT',$3) RETURNING id`,[r,payment,'2025-01-01 00:00:00.'+fraction+'+00'])
        for(const row of [debit,credit]) await addEntry(c,r,id,{...row,amount:1})
        await seal(c,r,id)
      })
    }
    const all=(await pool.query(`SELECT entry_id,posted_at FROM entries
      WHERE run=$1 AND account_id='MINA' ORDER BY posted_at DESC,entry_id DESC`,[r])).rows
    const seen=[]
    let cursor
    do {
      const {page,next}=await history(r,'MINA',1,cursor)
      seen.push(...page)
      assert.ok(seen.length<=all.length)
      if(next) await assert.rejects(history(r,'CASH',1,next),/cursor/)
      cursor=next
    } while(cursor)
    assert.deepEqual(seen.map(x=>x.entry_id),all.map(x=>x.entry_id))
    assert.equal(all[2].posted_at.getTime(),all[3].posted_at.getTime())
    assert.notEqual(seen[2].stamp,seen[3].stamp)
    console.log('History in order',seen.map(x=>[x.entry_id,x.stamp]))
  })
})

describe('HTTP contract',options,()=>{
  it('keeps drafts separate from the saved instruction and the posted result',async t=>{
    const server=createApp().listen(0,'127.0.0.1')
    t.after(()=>new Promise(resolve=>server.close(resolve)))
    await once(server,'listening')
    const base='http://127.0.0.1:'+server.address().port
    async function request(path,status,body) {
      const res=await fetch(base+path,body===undefined?{}:{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      const data=await res.json()
      assert.equal(res.status,status,JSON.stringify(data))
      return data
    }
    await request('/health',200)
    const {run}=await request('/cases',201,{})
    const root='/cases/'+run, path=root+'/instructions/CHECK'
    const fraction=await fetch(base+root+'/instructions',{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:'{"amount":1.00000000000000001,"currency":"BDT","recipient":"OP-1042"}'})
    assert.equal(fraction.status,400)
    await fraction.text()
    const entries=[debit,{...credit,account:'OP-1402'}]
    assert.deepEqual(await request(path+'/check',200,{entries}),{differencePoisha:'0',balanced:true})
    assert.equal((await request(path+'/check',200,{entries,inspect:true})).matches,false)
    assert.equal((await request(path,200)).recipient,'OP-1042')
    await request(path+'/post',400,{entries,confirm:true})
    await request(root+'/journals/CHECK',404)
    assert.deepEqual(await request(root+'/accounts',200),await balances(run))
    const {journal}=await request(path+'/post',201,{confirm:true})
    assert.deepEqual(await request(root+'/journals/CHECK',200),await lookup(run,'CHECK'))
    assert.equal((await request(root+'/accounts/MINA/history?limit=1',200)).page[0].journal,journal)
    await request(path+'/post',409,{confirm:true})
    await request(root+'/accounts/MINA/history?limit=0',400)
    await request(root+'/accounts/MINA/history?cursor=bad',400)
    const {payment}=await request(root+'/instructions',201,{recipient:'OP-1402',amount:7,currency:'BDT'})
    await request(root+'/instructions/'+payment+'/post',201,{confirm:true})
    assert.equal((await books(run))['OP-1402'],7)
    await request(root+'/instructions/OPEN/post',403,{confirm:true})
    await request('/cases/'+await fresh()+'/instructions/'+payment,404)
  })
})
