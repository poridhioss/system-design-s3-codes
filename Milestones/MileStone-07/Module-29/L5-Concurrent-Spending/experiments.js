import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { pool, Problem } from './db.js'
import { fresh } from './fixtures.js'
import { transfer } from './payment.js'
import { evidence, sample } from './evidence.js'
import { gate, schedule, observe, forced, outcome } from './schedule.js'
import { wallet } from './wallet.js'

export const presets = {
  overwrite:['mina','counters'], subtract:['counters'], guarded:['counters','exact','mina'],
  version:['exact'], ledger:['mina','counters','exact','disjoint','opposite'],
  counter:['disjoint'], strong:['counters'], upgrade:['counters'],
  deadlock:['opposite'], retry:['retry']
}

export async function prepare(fixture) {
  const run = await fresh(fixture)
  if (fixture==='mina') await transfer(run,'first-fare','prior')
  return run
}

// Recognize the lab's account query without changing the SQL shown in the trace.
function checkAccountWait(query) {
  const sql = query.replace(/'([^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g,' ')
    .replace(/\s+/g,' ').trim().toLowerCase()
  if (/^insert into instructions\b/.test(sql))
    throw new Problem('The instruction insert blocked before the funds check. Check whether FOR UPDATE is blocking the foreign key check.',503)
  if (!/^select\b.*\bfrom (?:spend29\.)?"?accounts"?\s/.test(sql))
    throw new Problem('Expected a wait on the accounts query. Check the statement and session visibility.',503)
  if (!/\bfor no key update\b/.test(sql))
    throw new Problem('Check the account lock in spending.js. Use FOR NO KEY UPDATE on the transaction client.',503)
  if (!/\border by (?:\w+\s*\.\s*)?"?id"?(?: asc)? for no key update\b/.test(sql))
    throw new Problem('Lock the accounts in the same order for both payments. Check ORDER BY id in spending.js.',503)
}

async function pair(t,signal) {
  const {run,mode,fixture,order} = t
  const baseline = mode==='counter'
  const strong = mode==='strong'
  const pattern = baseline ? /UPDATE runs/ : strong ? /INSERT INTO instructions/ : checkAccountWait
  // Both ordinary reads finish before A or B can enter the protected path.
  // The observer never controls PostgreSQL's internal predicate recheck.
  const bothRead = gate(), posted = gate()
  t.pending = {}
  t.observedBeforeLock = {}
  const worker = (id,start,hold,peerSignal) => outcome(()=>transfer(run,id,id,{
    async claimed(client) {
      signal.throwIfAborted()
      t.observedBeforeLock[id] = await sample(run,false,client)
      if (Object.keys(t.observedBeforeLock).length===2) bothRead.release()
      await bothRead.wait(peerSignal)
      if (id===order[1]) await posted.wait(peerSignal)
      await start(client)
      if (baseline) await client.query('UPDATE runs SET next_id=next_id+1 WHERE run=$1 RETURNING next_id',[run])
    },
    async saved(client,wanted) {
      if (strong) await client.query('SELECT id FROM accounts WHERE run=$1 AND id=ANY($2) ORDER BY id FOR UPDATE',
        [run,[wanted.payer,wanted.recipient]])
    },
    async posted(client) {
      // Each value below is Mina's balance as seen by that transaction.
      t.pending[id] = await sample(run,false,client)
      posted.release()
      await hold()
      if (signal.aborted || t.cancelled || (t.rollback && id===order[0])) throw forced()
      if (id===order[1]) t.beforeSecondCommit = await sample(run)
    }
  }))
  await schedule(t,worker,()=>sample(run),pattern,signal,fixture==='disjoint' && !baseline,true)
}

// Deliberately create a cycle only in isolated fixtures. The protected
// service itself always requests participating rows in the same order.
async function cycle(t,signal) {
  const {run,order,mode} = t
  const [a,b] = order
  const both = gate(), allowSecond = gate()
  const lock = mode==='upgrade'
    ? 'SELECT id FROM accounts WHERE run=$1 AND id=$2 FOR UPDATE'
    : 'SELECT id FROM accounts WHERE run=$1 AND id=$2 FOR NO KEY UPDATE'
  t.locks = {}
  const tasks = order.map(id=>outcome(()=>transfer(run,id,id,{
    async saved(client,wanted) {
      const take = account => client.query(lock,[run,account])
      if (mode==='deadlock') await take(wanted.payer)
      t.locks[id] = mode==='upgrade' ? ['KEY SHARE',wanted.payer] : ['NO KEY UPDATE',wanted.payer]
      t.pids[id] = client.processID
      if (t.pids[a] && t.pids[b]) both.release()
      await both.wait(signal)
      if (id===b) await allowSecond.wait(signal)
      if (t.cancelled) throw forced()
      await take(mode==='upgrade' ? wanted.payer : wanted.recipient)
    },
    async posted() { if (t.cancelled || signal.aborted) throw forced() }
  })))
  const results = Promise.all(tasks)
  try {
    // Surface an early database error even if the other writer is still waiting.
    await Promise.race([both.wait(signal),results])
    t.wait = await observe(t.pids[b],t.pids[a],signal,/SELECT id FROM accounts/)
    allowSecond.release()
    const [left,right] = await results
    t.outcomes = {[a]:left,[b]:right}
    const victims = order.filter(id=>t.outcomes[id].code==='40P01')
    if (victims.length!==1) throw new Problem('No confirmed deadlock victim',503)
    const id = victims[0]
    t.beforeRecovery = await evidence(run)
    await delay(15+Math.floor(Math.random()*35),undefined,{signal})
    // One retry of the entire original payment without the artificial cycle.
    t.recovery = {id,result:await outcome(()=>transfer(run,id,id))}
  } finally {
    t.cancelled = !t.outcomes
    both.release()
    allowSecond.release()
    await Promise.allSettled(tasks)
  }
}

async function retry(t,signal) {
  const pay = id => {
    signal.throwIfAborted()
    return outcome(()=>transfer(t.run,id,id))
  }
  t.ticket = await pay('A')
  t.decline = await pay('B')
  t.afterDecline = await evidence(t.run)
  t.funding = await pay('fund')
  // This preset explicitly requests another attempt after funding.
  t.requestedAgain = await pay('B')
  t.replayed = await pay('B')
}

export async function investigate(input={},cancel) {
  const {mode='ledger',fixture='counters',first='A',rollback=false} = input
  if (typeof mode!=='string' || !Object.hasOwn(presets,mode) ||
      !presets[mode].includes(fixture) || !['A','B'].includes(first) ||
      typeof rollback!=='boolean' || (rollback && ['counter','strong','upgrade','retry','deadlock'].includes(mode))
      || (mode==='retry' && first!=='A')) throw new Problem('Unsupported investigation')
  const controller = new AbortController()
  const deadline = AbortSignal.timeout(25000)
  for (const source of [deadline,cancel].filter(Boolean)) {
    source.throwIfAborted()
    source.addEventListener('abort',()=>controller.abort(source.reason),{once:true})
  }
  const signal = controller.signal
  signal.throwIfAborted()
  const t = {id:randomUUID(),source:'PostgreSQL',units:'poisha',mode,fixture,rollback,
    order:first==='A'?['A','B']:['B','A'],pids:{}}
  t.database = (await pool.query(`SELECT current_setting('server_version') AS version,
    current_setting('lock_timeout') AS lock_timeout,current_setting('deadlock_timeout') AS deadlock_timeout`)).rows[0]
  t.isolation = 'read committed'
  if (['overwrite','subtract','guarded','version'].includes(mode)) return wallet(t,signal)
  t.run = await prepare(fixture)
  t.terms = (await pool.query("SELECT order_id,payer,recipient,amount::int FROM purchases WHERE run=$1 ORDER BY order_id",[t.run])).rows
  t.initial = await sample(t.run)
  signal.throwIfAborted()
  if (mode==='retry') await retry(t,signal)
  else if (mode==='deadlock' || mode==='upgrade') await cycle(t,signal)
  else await pair(t,signal)
  t.report = await evidence(t.run)
  return t
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [, ,mode,fixture,first,ending] = process.argv
  if (ending && !['commit','rollback'].includes(ending)) throw new Problem('Use commit or rollback')
  try { console.log(JSON.stringify(await investigate({mode,fixture,first,rollback:ending==='rollback'}),null,2)) }
  finally { await pool.end() }
}
