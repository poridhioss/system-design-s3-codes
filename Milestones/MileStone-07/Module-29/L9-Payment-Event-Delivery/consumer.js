import { transaction } from './db.js'
import { key } from './queue.js'
import { verify } from './verification.js'

// Revalidate against current merchant terms after the independent lookup.
// The inbox outcome is the durable processing receipt. Scans have no event.
export function apply(run, id, evidence, job, hooks = {}) {
  return transaction(async (c) => {
    if (job) {
      const owned = await c.query(
        `SELECT 1 FROM inbox WHERE run=$1 AND event_id=$2
   AND token=$3 AND processed_at IS NULL FOR UPDATE`,
        key(job)
      )
      if (!owned.rowCount) return { status: 'stale' }
    }
    const {
      rows: [order]
    } = await c.query('SELECT * FROM orders WHERE run=$1 FOR UPDATE', [run])
    const {
      rows: [attempt]
    } = await c.query('SELECT * FROM attempts WHERE run=$1 AND id=$2', [run, id])
    const b = job?.body
    let verdict = verify(order, attempt, evidence)
    if (
      b &&
      (b.order !== order.id ||
        b.amount !== order.amount ||
        b.currency !== order.currency ||
        (attempt.provider_id && b.ref !== attempt.provider_id) ||
        (!evidence.error &&
          (b.ref !== evidence.ref ||
            (b.state === 'captured' && evidence.capture && b.capture !== evidence.capture))))
    )
      verdict = 'review'
    await c.query('INSERT INTO observations(run,attempt,verdict,evidence) VALUES($1,$2,$3,$4)', [
      run,
      id,
      verdict,
      evidence
    ])
    let review =
      order.review || verdict === 'review' || (b?.state === 'failed' && verdict === 'captured')
    let outcome = verdict
    if (verdict === 'captured') {
      const { account, capture, amount, ref } = evidence
      const added = await c.query(
        'INSERT INTO captures VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [run, account, capture, id, amount]
      )
      const { rows } = await c.query('SELECT * FROM captures WHERE run=$1', [run])
      const match = rows.some(
        (row) =>
          row.account === account &&
          row.id === capture &&
          row.attempt === id &&
          row.amount === amount
      )
      if (
        rows.length > 1 ||
        !match ||
        attempt.state === 'failed' ||
        (added.rowCount && order.state === 'released')
      )
        review = true
      if (match)
        await c.query(
          "UPDATE attempts SET state='captured',provider_id=$3 WHERE run=$1 AND id=$2",
          [run, id, ref]
        )
      outcome = !match ? 'review' : added.rowCount ? 'recorded' : 'already recorded'
    } else if (verdict === 'failed') {
      if (attempt.state === 'captured' || b?.state === 'captured') review = true
      else await c.query("UPDATE attempts SET state='failed' WHERE run=$1 AND id=$2", [run, id])
    }
    if (review) await c.query('UPDATE orders SET review=true WHERE run=$1', [run])
    await hooks.afterEffect?.()
    const terminal = ['captured', 'failed', 'review'].includes(verdict)
    if (job && terminal)
      await c.query(
        `UPDATE inbox SET outcome=$4,processed_at=now(),token=null,error=null
   WHERE run=$1 AND event_id=$2 AND token=$3`,
        [...key(job), outcome]
      )
    return { status: terminal ? 'complete' : 'pending', outcome, review }
  })
}
