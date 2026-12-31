import { isDeepStrictEqual } from 'node:util'
import { transaction, Problem } from './db.js'
import { account } from './provider.js'

// Called only by the trusted intake adapter. Compare stable fields, not transport metadata.
export async function receive(run, b, hooks = {}) {
  if (
    !b ||
    b.account !== account ||
    !/^E\d{3}$/.test(b.event) ||
    typeof b.event !== 'string' ||
    !['processing', 'captured', 'failed'].includes(b.state) ||
    (b.state === 'captured' ? !b.capture : Boolean(b.capture)) ||
    !['P17', 'P18'].includes(b.attempt) ||
    !Number.isSafeInteger(b.amount) ||
    !['ref', 'order', 'currency', 'capture', 'state'].every((k) => typeof b[k] === 'string') ||
    Buffer.byteLength(JSON.stringify(b)) > 250
  )
    throw new Problem('Invalid notice')
  return transaction(async (c) => {
    const saved = await c.query(
      `INSERT INTO inbox(run,event_id,account,body) VALUES($1,$2,$3,$4)
   ON CONFLICT(run,account,consumer,event_id) DO NOTHING`,
      [run, b.event, b.account, b]
    )
    let result = 'accepted'
    if (!saved.rowCount) {
      // A new statement sees the winning transaction under Read Committed.
      const {
        rows: [existing]
      } = await c.query('SELECT body FROM inbox WHERE run=$1 AND event_id=$2', [run, b.event])
      result = isDeepStrictEqual(existing.body, b) ? 'duplicate' : 'conflict'
      if (result === 'conflict') await c.query('UPDATE orders SET review=true WHERE run=$1', [run])
    }
    await c.query('INSERT INTO arrivals(run,event_id,result,body) VALUES($1,$2,$3,$4)', [
      run,
      b.event,
      result,
      b
    ])
    await hooks.beforeCommit?.()
    return { event: b.event, result }
  })
}
