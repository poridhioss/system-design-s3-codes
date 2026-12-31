import { transaction, Problem } from './db.js'

async function pages(c, run, sql) {
  const result = []
  for (;;) {
    const { rows } = await c.query(sql + ' LIMIT 2 OFFSET $2', [run, result.length])
    result.push(...rows)
    if (rows.length < 2) return result
  }
}
export function view(run, side) {
  return transaction(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const read = (sql) => pages(c, run, sql)
    const {
      rows: [{ cutoff }]
    } = await c.query('SELECT now() AS cutoff')
    const data = { run, cutoff }
    if (side === 'provider' || side === 'audit') {
      const [wallet] = await read('SELECT payer,payee FROM issuer29_bmt.wallets WHERE run=$1')
      if (!wallet) throw new Problem('Unknown run', 404)
      const journals = await read(
        'SELECT * FROM issuer29_bmt.journals WHERE run=$1 ORDER BY attempt'
      )
      const outbox =
        await read(`SELECT event_id,body->>'capture' AS capture,tries,created,due,token IS NOT NULL AND due>now() AS claimed,
 error,parked,delivered_at FROM issuer29_bmt.outbox WHERE run=$1 ORDER BY event_id`)
      const gross = journals.reduce((n, j) => n + j.amount, 0)
      const missing = journals
        .filter((j) => !outbox.some((e) => e.capture === j.capture))
        .map((j) => j.capture)
      const orphan = outbox
        .filter((e) => !journals.some((j) => j.capture === e.capture))
        .map((e) => e.event_id)
      data.provider = {
        wallet,
        journals,
        outbox,
        gross,
        balanced: wallet.payer === 150000 - gross && wallet.payee === gross,
        missing,
        orphan
      }
    }
    if (side === 'merchant' || side === 'audit') {
      const [order] = await read('SELECT * FROM orders WHERE run=$1')
      if (!order) throw new Problem('Unknown run', 404)
      data.merchant = {
        order,
        attempts: await read('SELECT id,provider_id,state FROM attempts WHERE run=$1 ORDER BY id'),
        arrivals: await read(
          'SELECT seq,event_id,result,body,received FROM arrivals WHERE run=$1 ORDER BY seq'
        ),
        inbox:
          await read(`SELECT event_id,body,tries,created,due,token IS NOT NULL AND due>now() AS claimed,error,parked,processed_at,outcome
 FROM inbox WHERE run=$1 ORDER BY event_id`),
        observations: await read(
          'SELECT seq,attempt,verdict,evidence FROM observations WHERE run=$1 ORDER BY seq'
        ),
        captures: await read('SELECT * FROM captures WHERE run=$1 ORDER BY id'),
        releases: await read('SELECT * FROM releases WHERE run=$1')
      }
    }
    if (side === 'audit')
      data.trace = await read('SELECT * FROM issuer29_bmt.trace WHERE run=$1 ORDER BY seq')
    if (!data.provider && !data.merchant) throw new Problem('Unknown view')
    return data
  })
}
