import { pathToFileURL } from 'node:url'
import { pool, transaction, Problem } from './db.js'
import { fresh } from './fixtures.js'
import { transfer } from './payment.js'
import { recover, purchase, advance, scope } from './receipts.js'
import { capture, freeze } from './observations.js'
import { audit } from './audit.js'

export const scenarios = Object.freeze(['mina','rollback','lost-reply','disjoint','opposite','fee'])

async function readAcrossCommit(run,signal) {
  return transaction(async reader=>{
    await reader.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return transaction(async control=>{
      const read = async client => {
        const {rows:[row]} = await client.query(
          "SELECT balance FROM accounts WHERE run=$1 AND id='MINA'",[run])
        return Number(row.balance)
      }
      const before = [await read(reader),await read(control)]
      signal.throwIfAborted()
      await transfer(run,'send','B')
      return {before,repeatableRead:await read(reader),readCommitted:await read(control),
        fresh:await read(pool)}
    })
  })
}

export async function experiment(scenario,signal=AbortSignal.timeout(60000)) {
  if (!scenarios.includes(scenario)) throw new Problem('Choose a listed case')
  signal.throwIfAborted()
  const fixture = ['disjoint','opposite','fee'].includes(scenario) ? scenario : 'mina'
  const observations = []
  const {rows:[database]} = await pool.query(`SELECT
    current_setting('server_version') AS version, pg_is_in_recovery() AS standby,
    current_setting('fsync') AS fsync, current_setting('full_page_writes') AS full_page_writes,
    current_setting('synchronous_commit') AS session_commit_setting`)
  if (database.standby) throw new Problem('Fresh experiments require a writable primary',503)
  const run = await fresh(fixture)
  const details = {database}
  const take = async step => {
    signal.throwIfAborted()
    const view = await capture(run,step,observations.length,signal)
    signal.throwIfAborted()
    observations.push(view)
    return view
  }
  await take('opening')
  if (fixture==='mina') {
    await transfer(run,'first-fare','prior')
    await take('fare')
    if (scenario==='mina') {
      details.readers = await readAcrossCommit(run,signal)
    } else if (scenario==='rollback') {
      const stop = new Error('Injected interruption before receipt')
      try {
        await transfer(run,'send','B',{posted:async client=>{
          const {rows:[row]} = await client.query(
            "SELECT balance FROM accounts WHERE run=$1 AND id='MINA'",[run])
          details.uncommitted = Number(row.balance)
          throw stop
        }})
      } catch (error) {
        if (error!==stop) throw error
        details.injection = 'Rollback before receipt. No database crash.'
      }
    } else {
      // Discard the application reply after PostgreSQL confirms the commit.
      await transfer(run,'send','B')
      details.injection = 'Application reply withheld after commit'
      const lookup = () => transaction(async c=>recover(c,scope(run,'send'),await purchase(run,'B',c)))
      details.lookup = await lookup()
      await take('posted')
      await advance(run,24)
      details.afterExpiry = await lookup()
    }
    await take(scenario==='rollback'?'rolled-back':scenario==='mina'?'posted':'expired')
  } else if (fixture==='disjoint') {
    // The hook itself is the barrier. A commits only after the independent
    // writer and the snapshot have finished. Exceptions roll back A.
    await transfer(run,'a','A',{posted:async()=>{
      await transfer(run,'b','B')
      await take('b-visible')
    }})
    const last = await take('both')
    const previous = observations[1].entries.map(e=>e.entry_id)
    const maximum = BigInt(previous.at(-1))
    const arrived = last.entries.map(e=>e.entry_id).filter(id=>!previous.includes(id))
    details.cutoff = {previous,arrived,missed:arrived.filter(id=>BigInt(id)<=maximum)}
  } else {
    await transfer(run,'a','A')
    await take('first')
    if (fixture==='opposite') {
      await transfer(run,'b','B')
      await take('both')
    }
  }
  signal.throwIfAborted()
  return freeze({version:1,source:'Live PostgreSQL',run,scenario,unit:'poisha',details,observations})
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    for (const scenario of process.argv.length>2 ? process.argv.slice(2) : scenarios) {
      const {run,observations,details} = await experiment(scenario)
      const target = observations.at(-1)
      const result = audit(observations[1]===target ? observations[0] : observations[1],target)
      console.log(JSON.stringify({run,scenario,steps:observations.map(v=>v.step),details,
        balancesPoisha:result.verifiedSource.first.balances,entries:target.entries.length,
        receipts:target.receipts.length,state:result.state}))
    }
  } finally { await pool.end() }
}
