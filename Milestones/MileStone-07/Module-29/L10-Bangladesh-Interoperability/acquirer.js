import { isDeepStrictEqual } from 'node:util'
import { Problem } from './db.js'
import { one, enqueue, post, observe } from './ledger.js'

export async function receive(c, { run, payment, data }, cfg) {
  const credited = !['failure', 'silent-empty'].includes(cfg.fault)
  const reference = 'C' + payment.slice(1)
  const row = await one(
    c,
    `INSERT INTO i29_receiver.results(run,payment,terms,credited,reference)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING posted`,
    [run, payment, data, credited, reference]
  )
  if (!row) {
    const prior = await one(
      c,
      'SELECT terms FROM i29_receiver.results WHERE run=$1 AND payment=$2',
      [run, payment]
    )
    if (!isDeepStrictEqual(prior.terms, data)) throw new Problem('Receiver terms conflict', 409)
    return
  }
  if (credited) {
    await post(c, run, payment, 'credit', 'incoming', data.recipient, data.amount)
    if (cfg.kind === 'qr')
      await enqueue(c, run, payment, 'history', { ...data, reference, posted: row.posted })
  }
  await observe(c, run, 'acquirer', 'receiver', credited ? 'posted' : 'declined', {
    reference,
    amount: data.amount,
    rrn: data.rrn
  })
  await enqueue(c, run, payment, cfg.destination === 'same' ? 'reply' : 'relay', { credited })
}

export async function history(c, { run, data }, cfg) {
  const { reference, posted, rrn, ...terms } = data
  await c.query('INSERT INTO i29_shop.credits VALUES($1,$2,$3)', [run, reference, terms])
  await observe(
    c,
    run,
    'merchant',
    'acquirer',
    'history credit',
    { reference, amount: terms.amount, linked: !!terms.binding },
    posted
  )
  if (cfg.fault !== 'alert') await alert(c, run, reference, posted)
}

export async function alert(c, run, reference, posted) {
  await observe(c, run, 'merchant', 'acquirer', 'notification', { reference }, posted)
}

export async function answer(c, { run, payment, step }, cfg) {
  const attempt = step === 'ask1' ? 1 : 2
  const silent = cfg.fault.startsWith('silent') || (cfg.fault === 'second' && attempt === 1)
  const row = await one(
    c,
    'SELECT credited FROM i29_receiver.results WHERE run=$1 AND payment=$2',
    [run, payment]
  )
  const result = silent || !row ? { attempt, missing: true } : { attempt, credited: row.credited }
  await observe(c, run, 'switch', 'NPSB', 'inquiry result', { payment, ...result })
  await enqueue(c, run, payment, 'answer' + attempt, result)
}
