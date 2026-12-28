import { setTimeout as delay } from 'node:timers/promises'
import { pool, Problem } from './db.js'

export function gate() {
  let release
  const ready = new Promise(resolve => { release = resolve })
  return {release, async wait(signal) {
    signal.throwIfAborted()
    let cancel
    const aborted = new Promise((_,reject) => {
      cancel = () => reject(signal.reason)
      signal.addEventListener('abort',cancel,{once:true})
    })
    try { return await Promise.race([ready,aborted]) }
    finally { signal.removeEventListener('abort',cancel) }
  }}
}

export async function observe(a,b,signal,pattern) {
  const deadline = Date.now()+2400
  do {
    signal.throwIfAborted()
    const {rows:[row]} = await pool.query(`SELECT pg_backend_pid() AS observer,
      clock_timestamp() AS at, wait_event_type,wait_event,query,
      pg_blocking_pids(pid) AS blockers FROM pg_stat_activity WHERE pid=$1`,[b])
    if (row?.wait_event_type === 'Lock' && row.blockers.includes(a)) {
      if (typeof pattern === 'function') pattern(row.query)
      else if (!pattern.test(row.query)) throw new Problem('Unexpected or hidden blocking statement',503)
      return row
    }
    await delay(10,undefined,{signal})
  } while (Date.now()<deadline)
  throw new Problem('Required lock wait was not observed',503)
}

// Independent clients. The first holds its pending write until the observer
// sees the second blocked, or the independent control finishes.
export async function schedule(trace,worker,read,pattern,signal,independent=false,parallelReads=false) {
  const firstReady = gate(), secondReady = gate(), finish = gate()
  const [a,b] = trace.order
  const tasks = []
  // A failed writer may never reach its partner's checkpoint.
  const peers = new AbortController()
  const stop = () => peers.abort(signal.reason)
  signal.addEventListener('abort',stop,{once:true})
  if (signal.aborted) stop()
  function launch(id,first) {
    const task = worker(id,async client => {
      trace.pids[id] = client.processID
      if (!first) secondReady.release()
    },async () => {
      if (first) {
        firstReady.release()
        await finish.wait(signal)
      }
    },peers.signal)
    tasks.push(task)
    task.catch(()=>{})
    return task
  }
  const premature = task => task.then(()=>{throw new Error('Missing checkpoint')})
  try {
    const one = launch(a,true)
    let two
    if (parallelReads) two = launch(b,false)
    await Promise.race([firstReady.wait(signal),premature(one),...(two?[premature(two)]:[])])
    two ??= launch(b,false)
    await Promise.race([secondReady.wait(signal),premature(two)])
    if (independent) {
      const result = await two
      if (result.state !== 'created') throw new Error('Control did not commit')
      trace.independentCommittedFirst = true
    } else {
      const watching = observe(trace.pids[a],trace.pids[b],peers.signal,pattern)
      tasks.push(watching)
      trace.wait = await Promise.race([watching,premature(two)])
    }
    trace.outside = await read()
    signal.throwIfAborted()
    finish.release()
    trace.outcomes = {[a]:await one,[b]:await two}
  } finally {
    signal.removeEventListener('abort',stop)
    trace.cancelled = !trace.outcomes
    if (trace.cancelled) peers.abort()
    finish.release()
    await Promise.allSettled(tasks)
  }
}

export const forced = () => Object.assign(new Error('Controlled rollback'),{code:'ROLLBACK'})
export async function outcome(work) {
  try { return await work() }
  catch (e) {
    if (e.code==='ROLLBACK') return {state:'rolled back'}
    if (e.code==='23514') return {state:'constraint violation',code:e.code}
    if (e.code==='40P01') return {state:'deadlock victim',code:e.code}
    if (e instanceof Problem && e.message==='Insufficient funds') return {state:'declined'}
    throw e
  }
}
