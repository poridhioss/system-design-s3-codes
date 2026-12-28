import { randomUUID } from 'node:crypto'
import { pool, transaction } from './db.js'
import { sample } from './evidence.js'
import { gate, schedule, forced, outcome } from './schedule.js'

const statements = {
  overwrite:'UPDATE practice SET balance=$2,version=version+1 WHERE run=$1',
  subtract:'UPDATE practice SET balance=balance-$2,version=version+1 WHERE run=$1',
  guarded:'UPDATE practice SET balance=balance-$2,version=version+1 WHERE run=$1 AND balance >= $2',
  version:'UPDATE practice SET balance=balance-$2,version=version+1 WHERE run=$1 AND balance >= $2 AND version=$3'
}

export async function wallet(trace,signal) {
  const {mode,fixture,order,rollback} = trace
  const run = trace.run = randomUUID()
  trace.cost = fixture==='mina' ? {A:120000,B:100000} : {A:70000,B:fixture==='exact'?30000:70000}
  await pool.query('INSERT INTO practice(run,balance) VALUES($1,$2)',[run,fixture==='mina'?180000:100000])
  trace.sql = statements[mode]+' RETURNING balance'
  trace.before = {}
  trace.writes = {}
  const read = () => sample(run,true)
  // Establish both transaction snapshots before letting the first write.
  const both = gate()
  const written = gate()
  const worker = (id,start,hold,peerSignal) => outcome(()=>transaction(async client=>{
    trace.pids[id] = client.processID
    const old = trace.before[id] = await sample(run,true,client)
    if (Object.keys(trace.before).length===2) both.release()
    await both.wait(peerSignal)
    if (id===order[1]) await written.wait(peerSignal)
    await start(client)
    const cost = trace.cost[id]
    const args = [run,mode==='overwrite'?old.balance-cost:cost]
    if (mode==='version') args.push(old.version)
    trace.writes[id] = {value:args[1]}
    const result = await client.query(trace.sql,args)
    Object.assign(trace.writes[id],{count:result.rowCount,returned:result.rows.map(r=>Number(r.balance))})
    written.release()
    await hold()
    if (trace.cancelled || signal.aborted || (rollback && id===order[0])) throw forced()
    if (id===order[1]) trace.beforeSecondCommit = await read()
    return {state:'committed',count:result.rowCount}
  }))
  try {
    await schedule(trace,worker,read,/UPDATE practice/,signal,false,true)
    trace.final = await read()
    return trace
  } finally {
    await pool.query('DELETE FROM practice WHERE run=$1',[run])
  }
}
