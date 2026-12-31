import { recover } from './recovery.js'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { pool, Problem, setup, transaction } from './db.js'
import { fresh, second, processOne, scan } from './merchant.js'
import { advance, announce, expire, notice } from './provider.js'
import { dispatch, listener, interrupt, send, acknowledge } from './relay.js'
import { redrive, claim } from './queue.js'
import { view } from './evidence.js'
import { release } from './fulfillment.js'

export async function action(run, op, address, event = 'E901') {
  if (typeof event !== 'string' || !/^E[0-9]{3}$/.test(event)) throw new Problem('Invalid event ID')
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(run)) throw new Problem('Invalid run')
  if (['provider', 'merchant', 'audit'].includes(op)) return view(run, op)
  switch (op) {
    case 'recover':
      return recover(run, address)
    case 'late':
      return send(address, run, { ...notice('P17', 'E909'), state: 'processing', capture: '' })
    case 'failure':
      return send(address, run, { ...notice('P17', 'E910'), state: 'failed', capture: '' })
    case 'capture':
      await advance(run, 'P17', 'captured')
      break
    case 'second':
      await second(run)
      break
    case 'announce':
      await announce(run)
      break
    case 'expire':
      await expire(run, 'P17')
      break
    case 'dispatch':
    case 'lost':
    case 'drop':
      return dispatch(run, address, { fault: op })
    case 'interrupt':
      return interrupt(run, address)
    case 'interrupt-merchant':
      return interrupt(run, address, 1500, 'merchant')
    case 'verify':
      return processOne(run)
    case 'timeout':
      return processOne(run, { fault: 'timeout' })
    case 'conflict':
      return send(address, run, { ...notice(), amount: 49999 })
    case 'scan':
      return scan(run)
    case 'release':
      return release(run)
    case 'redrive-provider':
      return redrive(run, 'provider', event)
    case 'redrive-merchant':
      return redrive(run, 'merchant', event)
    case 'locked':
      return transaction(async (c) => {
        const lock = await c.query(
          'SELECT event_id FROM issuer29_bmt.outbox WHERE run=$1 AND delivered_at IS NULL FOR UPDATE',
          [run]
        )
        return {
          locked: lock.rowCount,
          claim: (await claim(run, 'provider'))?.event_id ?? null,
          pending: (await view(run, 'provider')).provider.outbox.filter((e) => !e.delivered_at)
            .length
        }
      })
    case 'takeover': {
      const old = await claim(run, 'provider', 100)
      if (!old) throw new Problem('No due event', 409)
      await send(address, run, old.body)
      await sleep(130)
      const next = await dispatch(run, address)
      return { next, old: await acknowledge(old) }
    }
    default:
      throw new Problem('Unknown action', 404)
  }
  return { run, op }
}
export async function scenario(address) {
  const run = await fresh()
  const log = []
  for (const op of ['capture', 'interrupt', 'audit', 'dispatch', 'verify', 'audit']) {
    if (op === 'dispatch') await sleep(1600)
    log.push({ op, result: await action(run, op, address) })
  }
  return { run, log }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [op, run] = process.argv.slice(2)
  let endpoint
  try {
    await setup()
    endpoint = await listener()
    let result
    if (op === 'new') result = { run: await fresh() }
    else if (op === 'scenario') result = await scenario(endpoint.address)
    else if (op === 'unsafe') {
      const id = await fresh()
      await advance(id, 'P17', 'captured', { unsafe: true })
      result = await view(id, 'audit')
    } else result = await action(run, op, endpoint.address, process.argv[4])
    console.log(JSON.stringify(result, null, 2))
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  } finally {
    await endpoint?.close()
    await pool.end()
  }
}
