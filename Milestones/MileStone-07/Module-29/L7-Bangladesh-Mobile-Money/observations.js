import { transaction } from './db.js'
import { check } from './payment.js'

const pages = {
  accounts: 'id',
  drawers: 'id',
  statements: 'source',
  exchanges: 'id',
  events: 'seq',
  instructions: 'payment',
  journals: 'id',
  entries: 'entry_id',
  attempts: 'id',
  receipts: 'id',
  claims: 'actor,operation,key'
}

export function capture(run, onPage) {
  return transaction(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const {
      rows: [v]
    } = await c.query('SELECT * FROM runs WHERE run=$1', [run])
    check(v, 'Unknown run', 404)
    for (const [table, sort] of Object.entries(pages)) {
      const projection = table === 'drawers' ? 'run,id,cash,held,pending,frozen' : '*'
      v[table] = []
      for (;;) {
        const { rows } = await c.query(
          `SELECT ${projection} FROM ${table} WHERE run=$1
          ORDER BY ${sort} LIMIT 2 OFFSET $2`,
          [run, v[table].length]
        )
        for (const row of rows) {
          for (const field of ['balance', 'amount', 'fee', 'cash', 'held', 'pending'])
            if (field in row) row[field] = Number(row[field])
          v[table].push(row)
        }
        await onPage?.(table)
        if (rows.length < 2) break
      }
    }
    return v
  })
}

export function view(v, actor) {
  check(['AGENT', 'SISTER', 'CUSTOMER', 'DIST'].includes(actor), 'Unknown role', 403)
  const agent = actor === 'AGENT'
  const exchanges = v.exchanges.filter((x) => agent || x.customer === actor)
  const visible = (id) => exchanges.some((x) => x.id === id)
  const account = v.accounts.find((a) => a.id === actor)
  check(account, 'Missing participant', 404)
  return {
    run: v.run,
    tick: v.tick,
    actor,
    balance: account.balance,
    exchanges,
    receipts: v.receipts.filter((r) => visible(r.exchange)),
    events: v.events.filter((e) => visible(e.exchange)),
    drawers: agent ? v.drawers.filter((d) => ['A', 'B'].includes(d.id)) : undefined
  }
}

export function recount(run, id) {
  check(['A', 'B'].includes(id), 'Unknown drawer', 404)
  return transaction(async (c) => {
    const {
      rows: [row]
    } = await c.query(
      `UPDATE drawers SET frozen=frozen OR actual<>cash+pending
      WHERE run=$1 AND id=$2 RETURNING actual,cash,pending,frozen`,
      [run, id]
    )
    check(row, 'Unknown drawer', 404)
    return {
      observed: Number(row.actual),
      recorded: Number(row.cash),
      pending: Number(row.pending),
      frozen: row.frozen
    }
  })
}
