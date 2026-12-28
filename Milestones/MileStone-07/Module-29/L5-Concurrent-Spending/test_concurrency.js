import { describe,it as test,before,after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { pool, setup, transaction, connectionFailed } from './db.js'
import { prepare, investigate } from './experiments.js'
import { transfer } from './payment.js'
import { advance } from './receipts.js'
import { evidence } from './evidence.js'
import { createApp } from './server.js'
import { postInside } from './ledger.js'
import { save } from './fixtures.js'

const play = (mode,fixture='counters',first='A',rollback=false) =>
  investigate({mode,fixture,first,rollback})

function check(t,winners) {
  const {balances,claims,effects,attempts} = t.report
  const expected = {...balances}
  for (const account of Object.keys(expected)) expected[account]=0
  for (const e of effects) {
    assert.ok(e.sealed)
    expected[e.account_id]+=e.amount*((e.side==='D')===(e.account_id==='CASH')?1:-1)
  }
  assert.deepEqual(balances,expected)
  assert.equal(attempts.length,2+Number(t.fixture==='mina')+Number(!!t.recovery))
  assert.equal(claims.length,winners.length+Number(t.fixture==='mina'))
  for (const id of ['A','B']) {
    const rows = effects.filter(e=>e.order_id===id)
    assert.equal(rows.length,winners.includes(id)?2:0)
    assert.equal(claims.filter(c=>c.request_key===id).length,rows.length/2)
    if (!rows.length) continue
    const term=t.terms.find(r=>r.order_id===id)
    assert.deepEqual(rows.map(e=>[e.account_id,e.side,e.amount]),
      [[term.payer,'D',term.amount],[term.recipient,'C',term.amount]])
    const receipt=(t.recovery?.id===id?t.recovery.result:t.outcomes[id]).receipt
    for (const e of rows) {
      assert.equal(e.request_key,id)
      assert.equal(e.receipt,receipt.id)
      assert.equal(e.journal,receipt.journal)
      assert.equal(e.payment,receipt.payment)
    }
  }
}

describe('Concurrent spending',{timeout:120000},()=>{
  before(setup)
  // Keep the first transport error visible. A closed pool cannot run more tests.
  let stopped, active
  const it = (name, run) => test(name, async t => {
    if (stopped) return t.skip(stopped)
    try {
      active = run(t)
      await active
    } catch (error) {
      if (connectionFailed(error) || error.message.startsWith('Commit unconfirmed')) {
        stopped = 'Database communication failed. Check the first error and run npm run test:connections.'
      }
      throw error
    } finally { active = undefined }
  })
  after(async () => {
    stopped = 'Suite ended'
    if (active) await Promise.allSettled([active])
    await pool.end()
  })
  for (const first of ['A','B']) {
    const other=first==='A'?'B':'A'
    it('stale writes both count, first '+first,async()=>{
      const t=await play('overwrite','mina',first)
      assert.equal(t.final.balance,first==='A'?80000:60000)
      const equal=await play('overwrite','counters',first)
      assert.equal(equal.final.balance,30000)
      assert.equal(equal.final.version,2)
      for (const id of [first,other]) assert.equal(equal.writes[id].count,1)
    })
    for (const rollback of [true,false]) {
      const winner=rollback?other:first
      it('guarded wallet '+first+' rollback='+rollback,async()=>{
        const t=await play('guarded','counters',first,rollback)
        assert.equal(t.before.A.balance,100000)
        assert.equal(t.before.B.balance,100000)
        assert.equal(t.outside.balance,100000)
        assert.equal(t.beforeSecondCommit.balance,rollback?100000:30000)
        assert.equal(t.writes[other].count,Number(rollback))
        assert.equal(t.final.balance,30000)
        assert.ok(t.wait.blockers.includes(t.pids[first]))
        assert.equal(new Set([...Object.values(t.pids),t.wait.observer]).size,3)
      })
      for (const fixture of ['mina','counters','exact']) it(fixture+' '+first+' rollback='+rollback,async()=>{
        const t=await play('ledger',fixture,first,rollback)
        assert.ok(t.wait.blockers.includes(t.pids[first]), 'The first writer must block the second.')
        if (fixture==='exact' && !rollback)
          assert.equal(t.outcomes[other].state,'created','An exact fit is allowed. Reject only when the balance is less than the debit.')
        assert.equal(t.initial.balance,fixture==='mina'?180000:100000)
        assert.equal(t.outside.balance,t.initial.balance)
        assert.equal(t.observedBeforeLock.A.balance,t.initial.balance)
        assert.equal(t.observedBeforeLock.B.balance,t.initial.balance)
        check(t,fixture==='exact'&&!rollback?'AB':winner)
        assert.equal(t.report.balances.MINA,fixture==='mina'?(winner==='A'?60000:80000):
          fixture==='exact'?(!rollback?0:winner==='B'?70000:30000):30000)
        if (rollback) assert.equal(t.outcomes[first].state,'rolled back')
      })
    }
  }
  it('constraint error, zero and empty result are distinct',async()=>{
    const t=await play('subtract')
    assert.equal(t.outcomes.B.code,'23514')
    assert.equal(t.final.balance,30000)
    assert.deepEqual((await play('guarded','exact')).writes.B.returned,[0])
    assert.deepEqual((await play('version','exact')).writes.B.returned,[])
  })
  it('counter versus independent progress',async()=>{
    assert.match((await play('counter','disjoint')).wait.query,/UPDATE runs/)
    const t=await play('ledger','disjoint')
    assert.ok(t.independentCommittedFirst)
    check(t,'AB')
  })
  it('foreign key blocks during save',async()=>{
    const t=await play('strong')
    assert.match(t.wait.query,/INSERT INTO instructions/)
    check(t,'A')
  })
  for (const mode of ['upgrade','deadlock']) it(mode+' retries the actual victim',async()=>{
    const t=await play(mode,mode==='upgrade'?'counters':'opposite')
    const {id,result}=t.recovery
    assert.equal(t.outcomes[id].code,'40P01')
    assert.equal(t.beforeRecovery.claims.length,1)
    assert.equal(result.state,mode==='upgrade'?'declined':'created')
    check(t,mode==='upgrade'?(id==='A'?'B':'A'):'AB')
  })
  it('consistent order completes both directions',async()=>{
    const t=await play('ledger','opposite')
    check(t,'AB')
    assert.equal(t.report.balances.MINA,100000)
  })
  it('decline releases claim, explicit later attempt succeeds once',async()=>{
    const t=await play('retry','retry')
    assert.equal(t.decline.state,'declined')
    assert.equal(t.afterDecline.claims.length,1)
    assert.equal(t.requestedAgain.state,'created')
    assert.equal(t.replayed.state,'replayed')
    assert.deepEqual(t.replayed.receipt,t.requestedAgain.receipt)
    assert.equal(t.report.balances.MINA,60000)
  })
  it('concurrent same key, changed terms, expiry and invalid proposal',async()=>{
    const run=await prepare('counters')
    const pay=()=>transfer(run,'one','A')
    const payments = await Promise.allSettled([pay(),pay()])
    for (const result of payments) if (result.status==='rejected') throw result.reason
    assert.deepEqual(payments.map(x=>x.value.state).sort(),['created','replayed'])
    await assert.rejects(transfer(run,'one','B'),/different terms/)
    await advance(run,24)
    assert.equal((await pay()).state,'expired')
    await assert.rejects(transaction(async c=>{
      await save(c,run,'bad','MINA','TICKET',70000,0,'A')
      await postInside(c,run,'bad',[])
    }),/differs/)
    assert.equal((await evidence(run)).balances.MINA,30000)
  })
  it('saved order mismatch cannot post', async()=>{
    const run=await prepare('counters')
    await assert.rejects(transaction(async c=>{
      await save(c,run,'changed','MINA','MEDICINE',70000,0,'A')
      await postInside(c,run,'changed')
    }),/saved order/)
    assert.equal((await evidence(run)).balances.MEDICINE,0)
  })
  it('lock timeout rolls back without a claim or receipt',async()=>{
    const run=await prepare('counters')
    await transaction(async c=>{
      await c.query("SELECT id FROM accounts WHERE run=$1 AND id='MINA' FOR NO KEY UPDATE",[run])
      await assert.rejects(transfer(run,'A','A',{
        claimed: other=>other.query("SET LOCAL lock_timeout='100ms'")
      }),{code:'55P03'})
    })
    const report=await evidence(run)
    assert.equal(report.claims.length,0)
    assert.equal(report.attempts.length,1)
    assert.equal(report.balances.MINA,100000)
    assert.ok(report.effects.every(e=>e.payment==='OPEN'))
  })
  it('HTTP, lookup, input limits, cancellation and reset',async context=>{
    const server=createApp().listen(0,'127.0.0.1')
    await once(server,'listening')
    const url='http://127.0.0.1:'+server.address().port+'/api/'
    let pending
    const request = (path,options) => fetch(url+path,{...options,signal:context.signal})
    const post=body=>request('run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    try {
      assert.equal((await post({sql:'anything'})).status,400)
      // Keep this request attached until cancellation finishes on the server.
      pending=fetch(url+'run',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({mode:'deadlock',fixture:'opposite'})})
      let earlyError
      pending.then(response=>{
        earlyError = new Error('Experiment ended before cancellation: HTTP '+response.status)
      },error=>{ earlyError=error })
      const until=Date.now()+10000
      for (;;) {
        context.signal.throwIfAborted()
        if (earlyError) throw earlyError
        const waiting=await pool.query(`SELECT pid FROM pg_stat_activity
          WHERE datname=current_database() AND usename=current_user
          AND wait_event_type='Lock' AND query LIKE 'SELECT id FROM accounts WHERE run=%'`)
        if (waiting.rowCount) break
        assert.ok(Date.now()<until,'No active lock wait to cancel')
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      assert.equal((await post({})).status,409)
      await request('run',{method:'DELETE'})
      assert.equal((await pending).status,409)
      pending=undefined
      const t=await (await post({})).json()
      check(t,'A')
      assert.deepEqual(await (await request('traces/'+t.id)).json(),t)
      assert.deepEqual(await (await request('evidence/'+t.run)).json(),t.report)
      assert.notEqual((await (await post({})).json()).run,t.run)
      assert.equal(pool.totalCount,pool.idleCount)
    } finally {
      if (pending) {
        await fetch(url+'run',{method:'DELETE',signal:AbortSignal.timeout(1500)}).catch(()=>{})
        await Promise.allSettled([pending])
      }
      await new Promise(resolve=>server.close(resolve))
    }
  })
})
