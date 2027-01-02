import { isDeepStrictEqual } from 'node:util'
import { Problem } from './db.js'
import { enqueue, observe, one, post } from './ledger.js'
import { instruction } from './transfer.js'

export async function admit(c, run, payment, cfg) {
  const terms = instruction(cfg, cfg.binding)
  if (cfg.destination === 'unavailable' || cfg.fault === 'mismatch') {
    await observe(c, run, 'payer', 'issuer', 'stopped before debit', { recipient: terms.recipient })
    return { status: 'blocked' }
  }
  const added = await c.query(
    'INSERT INTO i29_sender.payments(run,payment,terms) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
    [run, payment, terms]
  )
  if (!added.rowCount) {
    const prior = await one(
      c,
      'SELECT terms FROM i29_sender.payments WHERE run=$1 AND payment=$2',
      [run, payment]
    )
    if (!isDeepStrictEqual(prior.terms, terms)) {
      await c.query('UPDATE i29_sender.payments SET review=true WHERE run=$1 AND payment=$2', [
        run,
        payment
      ])
      return { status: 'review' }
    }
    return { status: 'duplicate' }
  }
  await post(c, run, payment, 'debit', 'wallet', 'outgoing', terms.amount)
  if (terms.fee) await post(c, run, payment, 'fee', 'wallet', 'fees', terms.fee)
  const { binding, ...visible } = terms
  await observe(c, run, 'issuer', 'issuer', 'debit', { payment, ...visible })
  await observe(c, run, 'payer', 'issuer', 'debit', { payment, ...visible })
  await enqueue(c, run, payment, cfg.destination === 'same' ? 'receive' : 'route', terms)
  return { status: 'accepted', payment }
}

export async function decide(c, run, payment, outcome, nonReceipt) {
  const p = await one(
    c,
    'SELECT * FROM i29_sender.payments WHERE run=$1 AND payment=$2 FOR UPDATE',
    [run, payment]
  )
  if (!p) throw new Problem('Unknown original', 409)
  if (p.outcome === outcome) return 'duplicate'
  if (p.outcome !== 'pending' || p.review || (outcome === 'failed' && !nonReceipt)) {
    await c.query('UPDATE i29_sender.payments SET review=true WHERE run=$1 AND payment=$2', [
      run,
      payment
    ])
    await observe(c, run, 'issuer', 'counterparty', 'late evidence for review', {
      payment,
      outcome
    })
    return 'review'
  }
  await c.query(
    "UPDATE i29_sender.payments SET outcome=$3,failed_at=CASE WHEN $3='failed' THEN clock_timestamp() END WHERE run=$1 AND payment=$2",
    [run, payment, outcome]
  )
  await observe(c, run, 'issuer', 'issuer', 'outcome', { payment, outcome })
  await observe(c, run, 'payer', 'issuer', 'outcome', { payment, outcome })
  if (outcome === 'failed') await enqueue(c, run, payment, 'reverse')
  return outcome
}

export async function reverse(c, run, payment) {
  const p = await one(
    c,
    `SELECT failed_at,amount,review FROM i29_sender.payments JOIN i29_sender.journal USING(run,payment)
 WHERE run=$1 AND payment=$2 AND effect='debit' AND outcome='failed' FOR UPDATE`,
    [run, payment]
  )
  if (!p || !p.failed_at || p.review) throw new Problem('No confirmed reversible debit', 409)
  const created = await post(c, run, payment, 'return', 'outgoing', 'wallet', p.amount)
  if (created) {
    const details = { payment, amount: p.amount, confirmed: p.failed_at }
    await observe(c, run, 'issuer', 'issuer', 'reversal posted', details)
    await observe(c, run, 'payer', 'issuer', 'reversal posted', details)
  }
  return created
}
