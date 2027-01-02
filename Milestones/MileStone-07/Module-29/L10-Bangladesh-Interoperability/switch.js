import { enqueue, observe } from './ledger.js'

export async function route(c, { run, payment, data }) {
  const rrn = 'R' + payment.slice(1),
    stan = 'S' + payment.slice(1)
  await c.query('INSERT INTO i29_network.routes VALUES($1,$2,$3,$4,$5)', [
    run,
    payment,
    rrn,
    stan,
    data.recipient
  ])
  await observe(c, run, 'switch', 'NPSB', 'routed', {
    payment,
    rrn,
    stan,
    destination: data.recipient
  })
  await enqueue(c, run, payment, 'receive', { ...data, rrn })
}

export async function relay(c, { run, payment, data }, cfg) {
  const timeout = ['lost', 'second', 'failure', 'silent-credit', 'silent-empty'].includes(cfg.fault)
  const reply = timeout ? { code: '85' } : data
  await observe(c, run, 'switch', 'NPSB', 'response', { payment, ...reply })
  await enqueue(c, run, payment, 'reply', reply)
}
