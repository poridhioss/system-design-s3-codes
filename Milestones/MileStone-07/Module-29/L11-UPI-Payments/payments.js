import { one, post, requireThat } from './ledger.js'
import { route } from './routing.js'
import { receive } from './merchant.js'
import { lookupStatus } from './lookup.js'
import { next } from './inquiry.js'

// Each call runs inside one committed step. Phase is durable work for the next call.
export async function admit(c, b, { address, key }) {
  const path = route(b.app, b.account, address ?? b.options.selected)
  requireThat(path?.merchant === 'M17', 'Invalid or unexpected beneficiary')
  requireThat(/^A[12]$/.test(key), 'Use A1 or A2')
  const rows = (await c.query('SELECT * FROM payments WHERE run=$1 ORDER BY attempt', [b.run])).rows
  const old = rows.find((p) => p.attempt === key)
  if (old) {
    requireThat(
      old.account === b.account && old.app === b.app && old.address === path.address,
      'Changed request'
    )
    return {
      action: 'retry',
      source: 'checkout',
      audience: [b.app],
      details: { payment: old.payment }
    }
  }
  const n = rows.length + 1
  requireThat(key === 'A' + n)
  if (n === 2) {
    if (b.options.policy === 'protected') {
      const { state } = await one(c, 'SELECT state FROM provider_orders WHERE run=$1', [b.run])
      return {
        source: 'provider',
        action: 'reuse order',
        audience: ['merchant'],
        details: { booking: b.booking, state }
      }
    }
    requireThat(
      b.options.policy === 'independent' && rows[0].result === 'pending',
      'Check original or retrieve existing order'
    )
    requireThat(
      !(await one(c, 'SELECT 1 FROM receipts WHERE run=$1 AND binding=$2', [b.run, b.booking])),
      'Receipt already known'
    )
  }
  const payment = 'P' + n
  const binding = n === 2 && b.options.unlink ? null : b.booking
  await c.query("INSERT INTO payments VALUES($1,$2,$3,$4,$5,$6,$7,$8,'authorized','pending',$9)", [
    b.run,
    payment,
    key,
    'N' + n,
    b.app,
    b.account,
    path.address,
    b.due,
    binding
  ])
  return {
    source: b.app,
    action: 'authorized',
    audience: [b.app, b.app + 'PSP'],
    details: { payment, attempt: key, path }
  }
}

export async function step(c, b, p) {
  const id = [b.run, p.payment]
  const details = { payment: p.payment, network: p.network }
  async function move(phase, source, action, audience, data = {}, result = p.result) {
    await c.query('UPDATE payments SET phase=$3,result=$4 WHERE run=$1 AND payment=$2', [
      ...id,
      phase,
      result
    ])
    return { source, action, audience, details: { ...details, ...data } }
  }
  const fault = p.payment === 'P1' ? b.options.fault : 'none'
  switch (p.phase) {
    case 'authorized':
      return move(
        'routed',
        'switch',
        'routed',
        [p.app + 'PSP', 'network', 'payeePSP'],
        route(p.app, p.account, p.address)
      )
    case 'routed': {
      const account = await one(
        c,
        'SELECT balance FROM accounts WHERE run=$1 AND account=$2 FOR UPDATE',
        [p.run, p.account]
      )
      if (account.balance < p.amount)
        return move('declined', 'remitter', 'insufficient funds', ['bank', p.app], {}, 'failed')
      return move('debited', 'remitter', 'debited', ['bank'], await post(c, p, 'remitter', 'sale'))
    }
    case 'debited':
      if (fault === 'reject')
        return move('rejected', 'beneficiary', 'confirmed noncredit', ['receiver', 'network'])
      return move(
        'credited',
        'beneficiary',
        'credited',
        ['receiver'],
        await post(c, p, 'beneficiary', 'sale')
      )
    case 'rejected':
      return move(
        'reversed',
        'remitter',
        'reversed',
        ['bank', p.app],
        await post(c, p, 'remitter', 'reversal'),
        'failed'
      )
    case 'credited':
      if (b.options.policy === 'protected') {
        await c.query("UPDATE provider_orders SET state='paid' WHERE run=$1", [b.run])
        return move('providerPaid', 'provider', 'provider confirmation', ['provider'], {
          booking: b.booking
        })
      }
    // An independent request has no shared provider order.
    case 'providerPaid':
      if (fault === 'lost') return move('silent', 'switch', 'reply lost', ['network'])
      return move('answered', 'psp', 'success', [p.app, p.app + 'PSP', 'network'], {}, 'credited')
    case 'answered':
    case 'silent': {
      const origin = await one(
        c,
        "SELECT occurred::text FROM observations WHERE run=$1 AND action='credited' AND details->>'payment'=$2",
        id
      )
      return {
        ...(await move(
          'delivered',
          'beneficiary',
          'receipt observed',
          ['merchant'],
          await receive(c, p)
        )),
        occurred: origin.occurred
      }
    }
    default:
      requireThat(false, 'No remaining payment step')
  }
}

export async function inquire(c, p, { reference, action }) {
  const ids = [p.run, p.payment]
  const pending = await one(c, 'SELECT * FROM inquiries WHERE run=$1 AND payment=$2', ids)
  let status = p.result
  if (action === 'answer') {
    requireThat(pending && pending.reference === reference, 'No matching inquiry')
    status = await lookupStatus(c, p.run, reference)
    await c.query('DELETE FROM inquiries WHERE run=$1 AND payment=$2', ids)
    await c.query('UPDATE payments SET result=$3 WHERE run=$1 AND payment=$2', [...ids, status])
  }
  const state = next({
    original: p.network,
    reference,
    status,
    outstanding: !!pending && action !== 'answer',
    permitted: action === 'ask'
  })
  if (state === 'check')
    await c.query('INSERT INTO inquiries VALUES($1,$2,$3)', [...ids, reference])
  return {
    source: 'psp',
    action,
    audience: [p.app, p.app + 'PSP'],
    details: { payment: p.payment, state }
  }
}

export async function returnFunds(c, b, receipt) {
  const row = await one(
    c,
    'SELECT p.*,f.state FROM refunds f JOIN receipts r USING(run,receipt) JOIN payments p USING(run,payment) WHERE f.run=$1 AND f.receipt=$2',
    [b.run, receipt]
  )
  requireThat(row && row.state !== 'posted', 'No pending return')
  const first = row.state === 'requested'
  const owner = first ? 'beneficiary' : 'remitter'
  const data = await post(c, row, owner, 'refund')
  const state = first ? 'sent' : 'posted'
  await c.query('UPDATE refunds SET state=$3 WHERE run=$1 AND receipt=$2', [b.run, receipt, state])
  return {
    source: owner,
    action: 'refund ' + state,
    audience: first ? ['receiver', 'merchant'] : ['bank', 'merchant'],
    details: { receipt, state, paise: data.paise }
  }
}
