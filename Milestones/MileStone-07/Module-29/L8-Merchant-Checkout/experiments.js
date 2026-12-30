import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { pool, transaction, Problem } from './db.js'
import { fresh, prepare, submit, inquiry } from './checkout.js'
import { release } from './fulfillment.js'
import { history, merchantView, snapshot, page } from './evidence.js'
import { advance } from './provider.js'

// Instructor-only observation of both stores. Never used to authorize a release.
export function audit(run) {
  return snapshot(async (c) => {
    const merchant = await merchantView(c, run)
    const {
      rows: [wallet]
    } = await c.query('SELECT payer,payee FROM gateway29_bmt.wallets WHERE run=$1', [run])
    const journals = await page(
      c,
      run,
      `SELECT attempt,capture,amount,receipt FROM gateway29_bmt.journals
      WHERE run=$1 ORDER BY capture`
    )
    const entries = await page(
      c,
      run,
      `SELECT capture,account,side,amount,currency FROM gateway29_bmt.entries
      WHERE run=$1 ORDER BY capture,side`
    )
    const gross = journals.reduce((n, j) => n + j.amount, 0)
    const balanced =
      entries.length === 2 * journals.length &&
      journals.every((j) =>
        ['D', 'C'].every((side) =>
          entries.some(
            (e) =>
              e.capture === j.capture &&
              e.side === side &&
              e.account === (side === 'D' ? 'MINA' : 'BMT') &&
              e.amount === j.amount &&
              e.currency === 'BDT'
          )
        )
      )
    const consistent =
      balanced &&
      wallet.payer === 150000 - gross &&
      wallet.payee === gross &&
      merchant.captures.every((m) =>
        journals.some((j) => m.id === j.capture && m.attempt === j.attempt && m.amount === j.amount)
      ) &&
      Boolean(merchant.decision) === (merchant.order.state === 'released')
    return {
      merchant,
      wallet,
      journals,
      entries,
      gross,
      consistent,
      unobserved: journals
        .filter((j) => !merchant.captures.some((m) => m.id === j.capture))
        .map((j) => j.capture)
    }
  })
}

// Deliberately bypass normal admission to reproduce a previously unseen second charge.
export async function extraCapture(run) {
  await transaction(async (c) => {
    const {
      rows: [o]
    } = await c.query('SELECT id FROM orders WHERE run=$1 FOR UPDATE', [run])
    if (!o) throw new Problem('Unknown checkout', 404)
    const { rowCount } = await c.query("SELECT 1 FROM captures WHERE run=$1 AND attempt='P17'", [
      run
    ])
    if (!rowCount) throw new Problem('Verify P17 first', 409)
    await c.query(
      `INSERT INTO attempts(run,id,request_key,submitted)
      VALUES($1,'P18','anomaly',true) ON CONFLICT DO NOTHING`,
      [run]
    )
  })
  await prepare(run, 'P18')
  await advance(run, 'P18', 'captured')
  return inquiry(run, 'P18')
}

export async function ready() {
  const run = await fresh()
  await prepare(run, 'P17')
  await submit(run, 'P17', 'after')
  await inquiry(run, 'P17')
  return run
}

export async function race(ending) {
  if (!['commit', 'rollback'].includes(ending)) throw new Problem('Choose commit or rollback')
  const run = await ready()
  let second,
    blocked = false
  const undo = new Error('Controlled rollback')
  const result = await release(run, 'A', {
    beforeCommit: async (pid) => {
      let other
      second = release(run, 'B', {
        connected: (id) => {
          other = id
        }
      })
      second.catch(() => {})
      const until = Date.now() + 1800
      while (!blocked && Date.now() < until) {
        if (other) {
          const {
            rows: [r]
          } = await pool.query('SELECT $1::int=ANY(pg_blocking_pids($2)) AS waiting', [pid, other])
          blocked = r.waiting
        }
        if (!blocked) await wait(10)
      }
      if (ending === 'rollback') throw undo
    }
  }).catch((e) => {
    if (e !== undo) throw e
  })
  const b = await second
  const { decision } = await history(run)
  return {
    run,
    ending,
    blocked,
    provisionalRowsA: 1,
    committedA: Boolean(result),
    insertedB: Number(b.created),
    decision
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [action, id] = process.argv.slice(2)
    const output =
      action === 'audit'
        ? await audit(id)
        : action === 'extra'
          ? await extraCapture(id)
          : await race(action)
    console.log(JSON.stringify(output, null, 2))
  } finally {
    await pool.end()
  }
}
