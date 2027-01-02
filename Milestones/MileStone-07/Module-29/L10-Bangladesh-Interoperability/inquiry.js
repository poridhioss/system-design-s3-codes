import { enqueue, observe } from './ledger.js'
import { decide } from './issuer.js'

// Each inquiry has its own ordinal but always refers to the original payment.
export function next(reply) {
  if (reply.code === '85') return 'ask1'
  if (reply.missing) return reply.attempt === 1 ? 'ask2' : 'indeterminate'
  if (reply.credited === true) return 'success'
  if (reply.credited === false) return 'failed'
  throw new Error('Incomplete reply')
}

export async function respond(c, { run, payment, data }, cfg) {
  const source = cfg.destination === 'same' ? 'internal' : 'NPSB'
  await observe(c, run, 'issuer', source, 'response', { payment, ...data })
  const action = next(data)
  if (action === 'ask1' || action === 'ask2') {
    await enqueue(c, run, payment, action)
    await observe(c, run, 'issuer', 'issuer', 'TSI', {
      payment,
      attempt: action === 'ask1' ? 1 : 2
    })
  } else await decide(c, run, payment, action, data.credited === false)
}
