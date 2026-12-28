import { randomUUID } from 'node:crypto'
import { pool, transaction, Problem } from './db.js'
import { claim, complete, purchase, recover, scope } from './receipts.js'
import { save } from './fixtures.js'
import { postInside } from './ledger.js'

// Hooks are for controlled local experiments. HTTP callers cannot supply them.
export async function transfer(run, key, order, hooks = {}) {
  const identity = scope(run,key)
  const attempt = randomUUID()
  // An admitted attempt survives even if its financial transaction rolls back.
  await pool.query('INSERT INTO attempts VALUES($1,$2,$3)', [run,attempt,key])
  try {
    const outcome = await transaction(async client => {
      const wanted = await purchase(run,order,client)
      await hooks.beforeClaim?.(client)
      const id = await claim(client,identity)
      if (!id) return recover(client,identity,wanted)
      await hooks.claimed?.(client)

      const {rows:[row]} = await client.query(
        'UPDATE runs SET next_id=next_id+1 WHERE run=$1 RETURNING next_id-1 AS n', [run])
      const payment = 'PAY-' + row.n
      await save(client,run,payment,wanted.payer,wanted.recipient,
        wanted.amount,wanted.fee,order)
      const posted = await postInside(client,run,payment)
      await hooks.posted?.(client)
      return complete(client,posted,id,wanted)
    })
    return {attempt,...outcome}
  } catch (error) {
    if (error.code === '55P03')
      throw new Problem('Wait expired. Check or retry the same key.',503)
    throw error
  }
}
