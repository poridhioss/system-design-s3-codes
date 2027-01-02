import { randomUUID, randomInt } from 'node:crypto'
import { transaction } from './db.js'
import { one, requireThat } from './ledger.js'
import { admit, step, inquire, returnFunds } from './payments.js'
import { authorize, record } from './evidence.js'
import { handleMerchant } from './merchant.js'
import { route, discover } from './routing.js'

export async function fresh({
  mode = 'watch',
  policy = 'safe',
  fault = 'none',
  unlink = false
} = {}) {
  requireThat(
    ['watch', 'investigate'].includes(mode) && ['safe', 'independent', 'protected'].includes(policy)
  )
  requireThat(['none', 'lost', 'reject'].includes(fault) && typeof unlink === 'boolean')
  const run = randomUUID(),
    operator = randomUUID(),
    merchant = randomUUID()
  await transaction(async (c) => {
    const b = await one(c, 'INSERT INTO runs(run,options) VALUES($1,$2) RETURNING *', [
      run,
      { mode, policy, fault: mode === 'investigate' ? 'lost' : fault, unlink }
    ])
    await c.query("INSERT INTO access_keys VALUES($1,$2,'operator'),($3,$2,'merchant')", [
      operator,
      run,
      merchant
    ])
    await c.query("INSERT INTO accounts VALUES($1,'A',150000),($1,'B',50000),($1,'M17',0)", [run])
    if (policy === 'protected')
      await c.query("INSERT INTO provider_orders VALUES($1,'O17','pending')", [run])
    await record(c, b, {
      source: 'device',
      action: 'linked',
      audience: ['PhonePe', 'Paytm'],
      details: { accounts: discover('PhonePe', 'riya-device') }
    })
  })
  if (mode === 'investigate') {
    await execute(operator, { action: 'pay', key: 'A1' }, true)
    const count = randomInt(2) ? (policy === 'protected' ? 5 : 4) : 2
    for (let i = 0; i < count; i++) await execute(operator, { action: 'step', payment: 'P1' }, true)
  }
  return { operator, merchant }
}

export const command = (token, body) => execute(token, body, false)
async function execute(token, x, internal) {
  return transaction(async (c) => {
    const b = await authorize(c, token, true)
    const { action } = x
    const blind = b.options.mode === 'investigate' && !b.decision
    requireThat(!blind || internal || action === 'decide', 'Choose evidence first')
    let observation
    if (action === 'decide') {
      requireThat(blind && ['check beneficiary', 'unknown', 'pay again'].includes(x.choice))
      await c.query('UPDATE runs SET decision=$2 WHERE run=$1', [b.run, x.choice])
      observation = { source: 'learner', action, audience: [], details: { choice: x.choice } }
    } else if (action === 'select') {
      const path = route(x.app, x.account, x.address ?? b.options.selected)
      requireThat(path, 'Address not found')
      await c.query('UPDATE runs SET app=$2,account=$3,options=$4 WHERE run=$1', [
        b.run,
        x.app,
        x.account,
        { ...b.options, selected: path.address }
      ])
      observation = { source: 'device', action, audience: [x.app], details: path }
    } else if (action === 'pay') observation = await admit(c, b, x)
    else if (['step', 'ask', 'answer'].includes(action)) {
      const p = await one(c, 'SELECT * FROM payments WHERE run=$1 AND payment=$2', [
        b.run,
        x.payment
      ])
      requireThat(p, 'Unknown payment')
      observation = action === 'step' ? await step(c, b, p) : await inquire(c, p, x)
    } else if (action === 'return') observation = await returnFunds(c, b, x.receipt)
    else {
      requireThat(['allocate', 'notify', 'refund'].includes(action))
      observation = {
        source: 'merchant',
        action,
        audience: ['merchant'],
        details: await handleMerchant(c, b, x)
      }
    }
    return record(c, b, observation)
  })
}
