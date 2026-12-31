import { randomInt } from 'node:crypto'
import express from 'express'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pool, Problem, setup } from './db.js'
import { fresh } from './merchant.js'
import { action } from './experiments.js'
import { listener } from './relay.js'
export function appFor(address) {
  const app = express()
  app.use(express.json({ limit: '2kb' }))
  app.use(express.static(fileURLToPath(new URL('./static/', import.meta.url))))
  app.use('/api', (_, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  app.post('/api/runs', async (req, res) => {
    const run = await fresh({
      missing: req.body?.missing === true,
      merchantLookup: req.body?.merchantLookup !== false
    })
    res.status(201).json({ run })
  })
  app.get('/api/runs/:run/:op', async (req, res) => {
    const { run, op } = req.params
    if (!['merchant', 'provider', 'audit'].includes(op)) throw new Problem('Unknown view', 404)
    res.json(await action(run, op, address))
  })
  let inFlight = 0
  app.post('/api/runs/:run/:op', async (req, res) => {
    if (inFlight >= 4) throw new Problem('Wait for the current lab actions to finish', 429)
    inFlight++
    try {
      // Give both histories the same public request and response. Only the audit
      // exposes the fault trace. The merchant can disclose a durable arrival.
      if (req.params.op === 'mystery') {
        const fault = randomInt(2) ? 'drop' : 'lost'
        const result = await action(req.params.run, fault, address)
        if (result.status !== 'retry') throw new Problem('Start with a fresh capture', 409)
        return res.json({ status: 'pending' })
      }
      res.json(await action(req.params.run, req.params.op, address, req.body?.event))
    } finally {
      inFlight--
    }
  })
  app.use((err, req, res, next) => {
    if (err instanceof Problem) return res.status(err.status).json({ error: err.message })
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')
      return res.status(400).json({ error: 'Invalid JSON' })
    res
      .status(err.code === '23505' ? 409 : 503)
      .json({ error: 'Action incomplete. Check the durable records.' })
  })
  return app
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await setup()
  const endpoint = await listener()
  const server = appFor(endpoint.address).listen(3001, () =>
    console.log('Payment event service on port 3001')
  )
  async function close() {
    server.close()
    await endpoint.close()
    await pool.end()
  }
  process.once('SIGTERM', close)
  process.once('SIGINT', close)
}
