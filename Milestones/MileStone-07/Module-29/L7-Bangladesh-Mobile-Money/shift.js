// Deterministic demand model, independent of the PostgreSQL service.
import { Problem } from './db.js'
export function shift({ orders, cash = 20000, agent = 80000, amount = 50000 }) {
  if (
    typeof orders !== 'string' ||
    !/^[IO]{1,100}$/.test(orders) ||
    ![cash, agent, amount].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e10) ||
    !amount
  )
    throw new Problem('Use I or O and whole poisha')
  let served = 0
  const history = [...orders].map((kind) => {
    const delta = kind === 'I' ? amount : -amount
    const reason = cash + delta < 0 ? 'notes' : agent - delta < 0 ? 'agent balance' : null
    if (!reason) {
      cash += delta
      agent -= delta
      served++
    }
    return { kind, reason, cash, agent }
  })
  return { model: true, served, refused: orders.length - served, cash, agent, history }
}
