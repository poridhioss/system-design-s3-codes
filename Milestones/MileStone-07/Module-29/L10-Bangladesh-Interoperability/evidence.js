import { Problem, transaction } from './db.js'
import { one } from './ledger.js'
import { authorize } from './scenarios.js'

export const roles = ['payer', 'issuer', 'merchant', 'switch', 'acquirer', 'settlement']

async function pages(c, sql, args) {
  const rows = []
  for (;;) {
    const page = await c.query(sql + ' LIMIT 2 OFFSET $' + (args.length + 1), [
      ...args,
      rows.length
    ])
    rows.push(...page.rows)
    if (page.rowCount < 2) return rows
  }
}

export async function view(auth, role) {
  return transaction(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const { active, decision, config } = await authorize(c, auth)
    const { run } = auth
    const audit = role === 'audit'
    if (!audit && !roles.includes(role)) throw new Problem('Unknown perspective', 404)
    if (!decision && (audit || (config.blind && !['issuer', 'payer'].includes(role))))
      throw new Problem('Record an issuer decision first', 403)
    const { cutoff } = await one(c, 'SELECT now() AS cutoff')
    const data = { run, role, active, cutoff }
    if (audit) {
      data.decision = decision
      data.jobs = await pages(
        c,
        'SELECT payment,step,created,done FROM jobs WHERE run=$1 ORDER BY id',
        [run]
      )
      data.trace = await pages(
        c,
        'SELECT audience,source,fact,details,occurred,observed FROM observations WHERE run=$1 ORDER BY seq',
        [run]
      )
      data.journal = await pages(
        c,
        `SELECT 'issuer' AS owner,payment,effect,debit,credit,amount FROM i29_sender.journal WHERE run=$1
 UNION ALL SELECT 'acquirer',payment,effect,debit,credit,amount FROM i29_receiver.journal WHERE run=$1 ORDER BY owner,payment,effect`,
        [run]
      )
      return data
    }
    data.trace = await pages(
      c,
      'SELECT source,fact,details,occurred,observed FROM observations WHERE run=$1 AND audience=$2 ORDER BY seq',
      [run, role]
    )
    if (role === 'issuer' || role === 'payer')
      data.balance = (
        await one(c, 'SELECT balance FROM i29_sender.wallet WHERE run=$1', [run])
      ).balance
    if (role === 'issuer') {
      data.payments = await pages(
        c,
        'SELECT payment,outcome,review,failed_at FROM i29_sender.payments WHERE run=$1 ORDER BY payment',
        [run]
      )
      data.cases = await pages(
        c,
        'SELECT payment,ticket,reason,action FROM i29_sender.cases WHERE run=$1 ORDER BY ticket',
        [run]
      )
    }
    if (role === 'merchant') {
      data.bills = await pages(
        c,
        `SELECT bill,merchant,amount,currency,reference FROM i29_shop.bills LEFT JOIN i29_shop.allocations USING(run,bill) WHERE run=$1 ORDER BY bill`,
        [run]
      )
      data.credits = await pages(
        c,
        `SELECT reference,terms->>'recipient' AS merchant,(terms->>'amount')::int AS amount,terms->>'currency' AS currency,bill AS bound_bill
 FROM i29_shop.credits LEFT JOIN i29_shop.bills ON bills.run=credits.run AND bills.binding::text=terms->>'binding' WHERE credits.run=$1 ORDER BY reference`,
        [run]
      )
    }
    return data
  })
}
