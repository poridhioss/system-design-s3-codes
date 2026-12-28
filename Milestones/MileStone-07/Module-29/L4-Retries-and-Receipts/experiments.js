import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { pool, Problem, transaction } from './db.js'
import { fresh, authorize, fare } from './fixtures.js'
import { transfer } from './payment.js'
import { balances } from './history.js'

export function evidence(run) {
  return transaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    const accounts = await balances(run,client)
    const {rows:[counts]} = await client.query(`SELECT hours,
      (SELECT count(*)::int FROM attempts WHERE run=$1) attempts,
      (SELECT count(*)::int FROM receipts WHERE run=$1) receipts,
      (SELECT count(*)::int FROM bodies WHERE run=$1) bodies,
      (SELECT count(*)::int FROM journals WHERE run=$1 AND sealed AND payment<>'OPEN') fares
      FROM runs WHERE run=$1`,[run])
    return {run,...counts,accounts}
  })
}

// Release A even if the observer misses the wait or a participant fails.
export async function race(ending = 'commit') {
  if (!['commit','rollback','changed','timeout'].includes(ending))
    throw new Problem('Choose commit, rollback, changed or timeout')
  const run = await fresh()
  const second = ending === 'changed'
    ? await authorize(run,{...fare,recipient:'OP-1402'}) : 'T-827'
  let release, ready, writer, waiter, observed = false
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { ready = resolve })
  const timer = setTimeout(release,2400)
  const trace = []
  const first = transfer(run,'race','T-827',{
    async claimed(client) {
      writer = client.processID
      trace.push('A claimed the key')
      ready()
      await gate
      if (ending === 'rollback') throw new Problem('A rolled back',409)
    }
  })
  const next = async () => {
    await Promise.race([started,first])
    return transfer(run,'race',second,{
      async beforeClaim(client) {
        if (ending === 'timeout') await client.query("SET LOCAL lock_timeout='600ms'")
        waiter = client.processID
      }
    })
  }
  const both = Promise.allSettled([first,next()])
  try {
    const until = Date.now()+1800
    while (Date.now() < until && !observed) {
      if (waiter) {
        const {rows:[row]} = await pool.query('SELECT $1=ANY(pg_blocking_pids($2)) AS blocked',
          [writer,waiter])
        observed = row.blocked
      }
      if (!observed) await sleep(10)
    }
    trace.push(observed ? 'PostgreSQL confirmed B waited for A' : 'Wait unobserved')
    if (ending === 'timeout') await sleep(700)
  } finally {
    clearTimeout(timer)
    release()
  }
  const results = (await both).map(item => {
    if (item.status === 'fulfilled') return item.value
    if (!(item.reason instanceof Problem)) throw item.reason
    return {error:item.reason.message,status:item.reason.status}
  })
  return {ending,writer,waiter,observed,trace,results,evidence:await evidence(run)}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await race(process.argv[2])
    console.log(JSON.stringify(report,null,2))
    if (!report.observed) process.exitCode = 1
  } finally { await pool.end() }
}
