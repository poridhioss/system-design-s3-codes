import express from 'express'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { pool, Problem } from './db.js'
import { fresh } from './fixtures.js'
import { request, act, advance, check } from './payment.js'
import { capture, view, recount } from './observations.js'
import { audit } from './audit.js'
import { shift } from './shift.js'

export function createApp() {
  const app = express()
  app.use(express.json({ limit: '8kb' }))
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  app.use(express.static(fileURLToPath(new URL('./static/', import.meta.url))))
  const root = '/api/runs',
    path = root + '/:run'
  for (const name of ['run', 'id'])
    app.param(name, (req, res, next, value) => {
      check(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value), 'Invalid ID', 400)
      next()
    })
  app.post('/api/shift', (req, res) => res.json(shift(req.body || {})))
  app.post(root, async (req, res) => res.status(201).json({ run: await fresh(req.body?.fixture) }))
  app.post(path + '/requests', async (req, res) => {
    const body = req.body || {}
    check(
      Object.keys(body).every((k) =>
        ['kind', 'customer', 'drawer', 'amount', 'actor', 'currency', 'fee'].includes(k)
      ),
      'Unknown request field',
      400
    )
    res.status(201).json(await request(req.params.run, body))
  })
  app.post(path + '/exchanges/:id/:action', async (req, res) => {
    const { run, id, action } = req.params
    res.json(await act(run, id, action, { ...req.body, key: req.get('Idempotency-Key') }))
  })
  app.post(path + '/advance', async (req, res) =>
    res.json(await advance(req.params.run, req.body?.steps))
  )
  app.post(path + '/count/:drawer', async (req, res) =>
    res.json(await recount(req.params.run, req.params.drawer))
  )
  app.get(path + '/views/:actor', async (req, res) =>
    res.json(view(await capture(req.params.run), req.params.actor))
  )
  app.get(path + '/evidence', async (req, res) => {
    const v = await capture(req.params.run)
    res.json({ snapshot: v, audit: audit(v) })
  })
  app.get(path + '/reveal/:id', async (req, res) => {
    const {
      rows: [row]
    } = await pool.query('SELECT paid FROM hidden WHERE run=$1 AND exchange=$2', [
      req.params.run,
      req.params.id
    ])
    check(row, 'No hidden outcome', 404)
    res.json({ simulated: true, ...row })
  })
  app.use((req, res) => res.status(404).json({ error: 'Unknown route' }))
  app.use((err, req, res, next) => {
    if (err instanceof Problem) return res.status(err.status).json({ error: err.message })
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')
      return res.status(400).json({ error: 'Check JSON request' })
    console.error(err.code || err.name)
    res.status(503).json({ error: 'Check the original exchange before retrying' })
  })
  return app
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createApp().listen(3001, () => console.log('Mobile money training API on port 3001'))
