// A fictional BDT provider. Nothing in this module reads merchant tables.
import { randomUUID } from 'node:crypto'
import { pool, transaction, Problem } from './db.js'

export const account = 'gateway/BMT'
export async function fund(run) {
  await pool.query('INSERT INTO gateway29_bmt.wallets VALUES($1,150000,0)', [run])
}

export async function openSession(run, attempt) {
  const ref = 'G' + attempt.slice(1)
  await pool.query(
    'INSERT INTO gateway29_bmt.sessions(run,attempt,ref) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [run, attempt, ref]
  )
  return ref
}

// Only a lab control advances the provider. A read never causes a debit.
export function advance(run, attempt, state, hooks = {}) {
  return transaction(async (c) => {
    const args = [run, attempt]
    const {
      rows: [s]
    } = await c.query(
      'SELECT state FROM gateway29_bmt.sessions WHERE run=$1 AND attempt=$2 FOR UPDATE',
      args
    )
    if (!s) throw new Problem('Missing provider session', 404)
    if (s.state === state) return
    const allowed = {
      created: ['processing', 'authorized', 'captured', 'failed'],
      processing: ['authorized', 'captured', 'failed'],
      authorized: ['captured', 'failed']
    }
    if (!allowed[s.state]?.includes(state)) throw new Problem('Invalid provider transition', 409)
    if (state === 'captured') {
      const debit = await c.query(
        `UPDATE gateway29_bmt.wallets SET payer=payer-50000,payee=payee+50000
        WHERE run=$1 AND payer>=50000`,
        [run]
      )
      if (!debit.rowCount) throw new Problem('Insufficient funds', 409)
      const capture = 'C' + (784 + Number(attempt.slice(1)))
      const receipt = randomUUID()
      await c.query(
        `INSERT INTO gateway29_bmt.journals VALUES($1,$2,$3,50000,'MINA','BMT','BDT',$4)`,
        [...args, capture, receipt]
      )
      await hooks.afterJournal?.()
      await c.query('INSERT INTO gateway29_bmt.replies VALUES($1,$2,$3)', [
        ...args,
        { receipt, capture, state }
      ])
    }
    await c.query('UPDATE gateway29_bmt.sessions SET state=$3 WHERE run=$1 AND attempt=$2', [
      ...args,
      state
    ])
  })
}

export async function lookup(run, attempt, ref) {
  const {
    rows: [s]
  } = await pool.query(
    `SELECT s.attempt,s.ref,s.state,j.capture,j.receipt,
    r.body IS NOT NULL AS replayable FROM gateway29_bmt.sessions s
    LEFT JOIN gateway29_bmt.journals j USING(run,attempt)
    LEFT JOIN gateway29_bmt.replies r USING(run,attempt)
    WHERE s.run=$1 AND (($3::text IS NULL AND s.attempt=$2) OR s.ref=$3)`,
    [run, attempt, ref ?? null]
  )
  if (!s) return { error: 'no match' }
  return { account, merchant: 'BMT', order: 'M42', amount: 50000, currency: 'BDT', ...s }
}

export function expire(run, attempt) {
  return pool.query('DELETE FROM gateway29_bmt.replies WHERE run=$1 AND attempt=$2', [run, attempt])
}
