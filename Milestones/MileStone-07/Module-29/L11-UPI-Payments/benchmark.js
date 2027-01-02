import { fork } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { pool, setup } from './db.js'
import { fresh, command } from './scenarios.js'
import { reader } from './lookup.js'

async function track(kind, share) {
  const { operator } = await fresh({ policy: 'independent', fault: 'lost' })
  const { run } = (await pool.query('SELECT run FROM access_keys WHERE token=$1', [operator]))
    .rows[0]
  await command(operator, { action: 'pay', key: 'A1' })
  if (kind === 'distinct') {
    await command(operator, { action: 'select', app: 'Paytm', account: 'A' })
    await command(operator, { action: 'pay', key: 'A2' })
    for (let i = 0; i < 4; i++) await command(operator, { action: 'step', payment: 'P2' })
  }
  const delay = 40,
    timeout = kind === 'timeout' ? 10 : 1000,
    callers = 24
  const r = reader({ share, delay, timeout })
  const start = performance.now()
  const results = await Promise.all(
    Array.from({ length: callers }, (_, i) =>
      r.read(run, kind === 'distinct' && i % 2 ? 'N2' : 'N1')
    )
  )
  const elapsedMs = +(performance.now() - start).toFixed(2)
  const errors = results.filter((x) => x === 'timeout').length
  const agree = results.every(
    (x, i) =>
      x === (kind === 'timeout' ? 'timeout' : kind === 'distinct' && i % 2 ? 'credited' : 'pending')
  )
  assert.ok(agree)
  assert.equal(r.count(), share ? (kind === 'distinct' ? 2 : 1) : callers)
  return { kind, share, callers, delay, timeout, calls: r.count(), errors, agree, elapsedMs }
}
try {
  if (process.argv[2] === 'worker') {
    process.send(await track(process.argv[3], process.argv[4] === 'shared'))
  } else {
    await setup()
    const rows = []
    for (const kind of ['pending', 'distinct', 'timeout'])
      for (const share of ['independent', 'shared']) {
        const child = fork(fileURLToPath(import.meta.url), ['worker', kind, share], {
          timeout: 60000
        })
        child.once('message', (row) => rows.push(row))
        const [exit] = await once(child, 'exit')
        assert.equal(exit, 0)
      }
    assert.equal(rows.length, 6)
    console.log(JSON.stringify(rows, null, 2))
  }
} finally {
  await pool.end()
}
