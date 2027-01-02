import { Problem } from './db.js'
import { observe, one } from './ledger.js'

export function instruction(cfg, binding) {
  if (cfg.kind === 'transfer')
    return {
      amount: 50000,
      fee: 425,
      currency: 'BDT',
      recipient: cfg.fault === 'mistake' ? 'account-72' : 'account-27'
    }
  return {
    amount: cfg.amount,
    fee: 0,
    currency: 'BDT',
    recipient: cfg.fault === 'mismatch' ? 'M99' : 'M10',
    binding
  }
}

export async function report(c, run, cfg, reason) {
  const p = await one(
    c,
    "SELECT outcome FROM i29_sender.payments WHERE run=$1 AND payment='P1' FOR UPDATE",
    [run]
  )
  const action =
    reason === 'mistake' && cfg.fault === 'mistake' && p?.outcome === 'success'
      ? 'contact receiving institution'
      : reason === 'silent' && p?.outcome === 'indeterminate'
        ? 'issuer chargeback'
        : reason === 'substitution' && cfg.kind === 'qr' && p?.outcome === 'success'
          ? 'investigate merchant identity'
          : null
  if (!action) throw new Problem('Check the route and outcome first', 409)
  const result = await one(
    c,
    "INSERT INTO i29_sender.cases VALUES($1,'P1','D1',$2,$3) ON CONFLICT DO NOTHING RETURNING ticket,reason,action",
    [run, reason, action]
  )
  if (!result) throw new Problem('Case already recorded', 409)
  await observe(c, run, 'payer', 'support', 'case opened', result)
  return result
}
