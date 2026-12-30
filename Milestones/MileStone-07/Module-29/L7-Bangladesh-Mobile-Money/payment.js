import { randomUUID } from 'node:crypto'
import { pool, transaction, Problem } from './db.js'
import { requireAmount } from './records.js'
import { reserve } from './drawer.js'
import { claim, recover, complete } from './receipts.js'
import { inbound, postInside } from './ledger.js'

export function check(ok, message, status = 409) {
  if (!ok) throw new Problem(message, status)
}
const role = (actual, expected) => check(actual === expected, 'Wrong participant', 403)
const operator = (x) => (x.kind === 'out' ? x.customer : 'AGENT')

async function clock(c, run) {
  const {
    rows: [r]
  } = await c.query('SELECT tick FROM runs WHERE run=$1 FOR SHARE', [run])
  check(r, 'Unknown run', 404)
  return r.tick
}

async function record(c, x, actor, action, state = x.state, deadline = x.deadline) {
  if (state !== x.state)
    await c.query('UPDATE exchanges SET state=$3,deadline=$4 WHERE run=$1 AND id=$2', [
      x.run,
      x.id,
      state,
      deadline
    ])
  await c.query('INSERT INTO events(run,exchange,actor,action,state) VALUES($1,$2,$3,$4,$5)', [
    x.run,
    x.id,
    actor,
    action,
    state
  ])
  return { exchange: x.id, state }
}

export function request(
  run,
  { actor, kind, customer, drawer = 'A', amount, currency = 'BDT', fee = 0 }
) {
  requireAmount(amount, fee)
  check(currency === 'BDT' && fee === 0, 'Only fee-free BDT', 400)
  check(
    ['A', 'B'].includes(drawer) && ['in', 'out', 'buy', 'sell'].includes(kind),
    'Invalid operation',
    400
  )
  const swap = ['buy', 'sell'].includes(kind)
  check(
    swap ? customer === 'DIST' : ['CUSTOMER', 'SISTER'].includes(customer),
    'Invalid counterparty',
    400
  )
  role(actor, kind === 'out' ? customer : 'AGENT')
  return transaction(async (c) => {
    await clock(c, run)
    const { rowCount } = await c.query('SELECT 1 FROM drawers WHERE run=$1 AND id=$2', [
      run,
      drawer
    ])
    check(rowCount, 'Unknown drawer', 404)
    const { rowCount: known } = await c.query('SELECT 1 FROM accounts WHERE run=$1 AND id=$2', [
      run,
      customer
    ])
    check(known, 'No distributor here', 404)
    const id = randomUUID()
    await c.query("INSERT INTO exchanges VALUES($1,$2,$3,$4,$5,$6,'requested',NULL)", [
      run,
      id,
      kind,
      customer,
      drawer,
      amount
    ])
    return record(c, { run, id, state: 'requested' }, actor, 'request')
  })
}

// These actions are training commands. They do not authenticate real participants.
export async function act(run, id, action, { actor, key, ...terms } = {}, hooks = {}) {
  check(['SISTER', 'CUSTOMER', 'AGENT', 'DIST', 'LAB'].includes(actor), 'Unknown role', 403)
  check(!Object.keys(terms).length, 'Use the original immutable request', 400)
  if (action === 'post') {
    check(
      typeof key === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(key),
      'Supply an Idempotency-Key',
      400
    )
    const attempt = await pool.query(
      `INSERT INTO attempts
      SELECT run,id,$3,$4,kind,$5 FROM exchanges WHERE run=$1 AND id=$2`,
      [run, id, randomUUID(), actor, key]
    )
    check(attempt.rowCount, 'Unknown exchange', 404)
  }
  const execute = async (c) => {
    const tick = await clock(c, run)
    const {
      rows: [x]
    } = await c.query('SELECT * FROM exchanges WHERE run=$1 AND id=$2 FOR NO KEY UPDATE', [run, id])
    check(x, 'Unknown exchange', 404)
    const amount = (x.amount = Number(x.amount))
    const input = inbound(x.kind)
    const source = input ? x.customer : x.drawer
    const target = input ? x.drawer : x.customer
    const is = (...states) => check(states.includes(x.state), 'Exchange is ' + x.state)
    const log = (state, deadline) => record(c, x, actor, action, state, deadline)
    const lockCash = () =>
      c.query(
        `SELECT id FROM drawers WHERE run=$1 AND id=ANY($2)
      ORDER BY id FOR NO KEY UPDATE`,
        [run, [source, target]]
      )
    const release = () =>
      c.query('UPDATE drawers SET held=held-$3 WHERE run=$1 AND id=$2', [run, source, amount])

    if (action === 'authorize') {
      role(actor, x.kind === 'out' ? x.customer : x.kind === 'buy' ? 'DIST' : 'AGENT')
      is('requested')
      return log('authorized', tick + 2)
    }
    if (action === 'reserve') {
      role(actor, 'AGENT')
      is('authorized')
      check(tick < x.deadline, 'Authorization expired')
      const available = await reserve(c, run, source, amount)
      // A distributor's source notes stay unavailable during the delivery delay.
      const deadline = x.customer === 'DIST' ? tick + 2 : x.deadline
      return { ...(await log('reserved', deadline)), available }
    }
    if (action === 'cancel' || action === 'expire') {
      if (action === 'expire') {
        role(actor, 'LAB')
        check(x.deadline !== null && tick >= x.deadline, 'Deadline pending')
      } else role(actor, operator(x))
      is('requested', 'authorized', 'reserved')
      if (x.state === 'reserved') await release()
      return log(action === 'expire' ? 'expired' : 'cancelled')
    }
    if (action === 'accept') {
      role(actor, 'AGENT')
      check(input, 'Only incoming notes')
      is('reserved')
      check(tick < x.deadline, 'Authorization expired')
      if (x.kind === 'sell') check(tick === x.deadline - 1, 'Distributor in transit')
      await lockCash()
      const received = await c.query(
        `UPDATE drawers SET actual=actual+$3,pending=pending+$3
        WHERE run=$1 AND id=$2 AND NOT frozen`,
        [run, target, amount]
      )
      check(received.rowCount, 'Count needs review')
      await c.query('UPDATE drawers SET actual=actual-$3 WHERE run=$1 AND id=$2', [
        run,
        source,
        amount
      ])
      return log('custody', null)
    }
    if (action === 'return') {
      role(actor, 'AGENT')
      is('custody')
      await lockCash()
      await c.query(
        'UPDATE drawers SET actual=actual-$3,pending=pending-$3 WHERE run=$1 AND id=$2',
        [run, target, amount]
      )
      await c.query('UPDATE drawers SET actual=actual+$3,held=held-$3 WHERE run=$1 AND id=$2', [
        run,
        source,
        amount
      ])
      return log('returned')
    }
    if (action === 'post') {
      role(actor, operator(x))
      await claim(c, x, actor, key)
      const saved = await recover(c, run, id)
      if (saved) return { ...(await log()), ...saved }
      is(input ? 'custody' : 'reserved')
      if (!input) check(tick < x.deadline, 'Authorization expired')
      if (x.kind === 'buy') check(tick === x.deadline - 1, 'Distributor in transit')
      await lockCash()
      const {
        rows: [drawer]
      } = await c.query('SELECT * FROM drawers WHERE run=$1 AND id=$2', [run, x.drawer])
      check(
        !drawer.frozen &&
          (input || BigInt(drawer.actual) - BigInt(drawer.pending) >= BigInt(drawer.held)),
        'Recount required'
      )
      const posted = await postInside(c, run, x, actor)
      await hooks.afterJournal?.()
      if (input) {
        await c.query('UPDATE drawers SET cash=cash-$3,held=held-$3 WHERE run=$1 AND id=$2', [
          run,
          source,
          amount
        ])
        await c.query('UPDATE drawers SET cash=cash+$3,pending=pending-$3 WHERE run=$1 AND id=$2', [
          run,
          target,
          amount
        ])
      }
      return {
        ...(await log(input ? 'completed' : 'posted', null)),
        ...(await complete(c, x, posted, tick))
      }
    }
    if (action === 'report' || action === 'interrupt') {
      is('posted')
      role(actor, action === 'report' ? 'AGENT' : 'LAB')
      await lockCash()
      const {
        rows: [d]
      } = await c.query('SELECT * FROM drawers WHERE run=$1 AND id=$2', [run, source])
      check(!d.frozen && BigInt(d.actual) - BigInt(d.pending) >= BigInt(d.held), 'Recount required')
      // Fault outcome is hidden from both phones until a deliberate reveal.
      const paid = action === 'report' || (hooks.paid ?? Math.random() < 0.5)
      if (paid) {
        await c.query('UPDATE drawers SET actual=actual-$3 WHERE run=$1 AND id=$2', [
          run,
          source,
          amount
        ])
        await c.query('UPDATE drawers SET actual=actual+$3 WHERE run=$1 AND id=$2', [
          run,
          target,
          amount
        ])
      }
      if (action === 'interrupt') {
        await c.query('INSERT INTO hidden VALUES($1,$2,$3)', [run, id, paid])
        await c.query('UPDATE drawers SET frozen=true WHERE run=$1 AND id=$2', [run, source])
        return log('unresolved')
      }
      await c.query('UPDATE drawers SET cash=cash-$3,held=held-$3 WHERE run=$1 AND id=$2', [
        run,
        source,
        amount
      ])
      await c.query('UPDATE drawers SET cash=cash+$3 WHERE run=$1 AND id=$2', [run, target, amount])
      return log('completed')
    }
    throw new Problem('Unknown action', 400)
  }
  try {
    return await transaction(execute)
  } catch (error) {
    // Log a business refusal separately from a rolled back financial change.
    if (
      error.status === 409 &&
      [
        'Insufficient notes',
        'Insufficient funds',
        'Distributor in transit',
        'Recount required',
        'Count needs review'
      ].includes(error.message)
    ) {
      try {
        await pool.query(
          `INSERT INTO events(run,exchange,actor,action,state)
          SELECT run,id,$3,$4,state FROM exchanges WHERE run=$1 AND id=$2`,
          [run, id, actor, 'refused: ' + error.message]
        )
      } catch (logError) {
        error.logFailure = logError.code
      }
    }
    throw error
  }
}

export function advance(run, steps = 1) {
  check(Number.isInteger(steps) && steps > 0 && steps <= 100, 'Invalid ticks', 400)
  return transaction(async (c) => {
    const {
      rows: [r]
    } = await c.query('UPDATE runs SET tick=tick+$2 WHERE run=$1 RETURNING tick', [run, steps])
    check(r, 'Unknown run', 404)
    await c.query(
      `DELETE FROM bodies b USING receipts r WHERE b.run=$1
      AND b.run=r.run AND b.exchange=r.exchange AND r.issued+24<=$2`,
      [run, r.tick]
    )
    return r
  })
}
