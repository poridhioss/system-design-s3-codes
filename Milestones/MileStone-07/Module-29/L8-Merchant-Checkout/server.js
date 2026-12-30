import express from 'express'
import { randomInt } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Problem } from './db.js'
import { fresh, prepare, admit, submit, inquiry } from './checkout.js'
import { history, reveal } from './evidence.js'
import { release } from './fulfillment.js'
import { advance, expire } from './provider.js'
import { compareWorkers } from './benchmark.js'
import { race, extraCapture, ready } from './experiments.js'

export function createApp() {
  const app = express()
  app.use(express.static(fileURLToPath(new URL('./static/', import.meta.url))))
  app.use(express.json({ limit: '4kb' }))
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    req.body ??= {}
    next()
  })
  const root = '/api/runs/:run'
  const base = root + '/attempts/:id'
  app.param('run', (req, res, next, run) =>
    next(
      /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(run)
        ? undefined
        : new Problem('Invalid run')
    )
  )
  app.param('id', (req, res, next, id) =>
    next(/^P[1-9]\d{1,7}$/.test(id) ? undefined : new Problem('Invalid attempt'))
  )
  app.post(['/api/runs', root + '/reset'], async (req, res) => {
    const previous = req.params.run ? await history(req.params.run) : null
    const run = await fresh(req.body.merchantLookup ?? previous?.order.merchant_lookup)
    res.status(201).json({ run, order: 'M42', attempt: 'P17' })
  })
  app.get(root, async (req, res) => res.json(await history(req.params.run)))
  app.post(root + '/attempts', async (req, res) => {
    const id = await admit(req.params.run, req.get('Idempotency-Key'), req.body.terms)
    res.json({ id })
  })
  app.post(base + '/open', async ({ params: p, body: b }, res) =>
    res.json({ ref: await prepare(p.run, p.id, b.loseReply === true) })
  )
  app.post(base + '/submit', async ({ params: p, body: b }, res) => {
    const hidden = ['before', 'transit', 'after', 'pending', 'decline']
    const choice = b.history ?? 'investigate'
    res.json(
      await submit(
        p.run,
        p.id,
        choice === 'investigate' ? hidden[randomInt(hidden.length)] : choice
      )
    )
  })
  app.get(base + '/reveal', async ({ params: p }, res) => res.json(await reveal(p.run, p.id)))
  app.post(base + '/inquiry', async ({ params: p, body: b }, res) =>
    res.json(await inquiry(p.run, p.id, { by: b.by, fault: b.fault }))
  )
  app.post(root + '/release', async ({ params: p }, res) => res.json(await release(p.run)))
  // Explicit simulation controls. Browser clients cannot supply payment evidence.
  app.post(base + '/simulate', async ({ params: p, body: b }, res) => {
    if (b.state === 'expire') await expire(p.run, p.id)
    else {
      if (!['failed', 'authorized', 'captured', 'processing'].includes(b.state))
        throw new Problem('Invalid state')
      const view = await history(p.run)
      if (!view.attempts.some((a) => a.id === p.id && a.submitted))
        throw new Problem('Submit first', 409)
      await advance(p.run, p.id, b.state)
    }
    res.json({ applied: true })
  })
  app.post(root + '/extra-capture', async ({ params: p }, res) =>
    res.json(await extraCapture(p.run))
  )
  app.post('/api/race', async ({ body: b }, res) => res.json(await race(b.ending)))
  let measuring = false
  app.post('/api/load', async ({ body: b }, res) => {
    const workers = b.workers ?? 1
    if (![1, 20].includes(b.keys) || typeof b.share !== 'boolean' || ![1, 2].includes(workers))
      throw new Problem('Choose 1 or 20 keys, sharing, and 1 or 2 workers')
    if (measuring) throw new Problem('A measurement is running', 409)
    measuring = true
    try {
      const runs = []
      for (let i = 0; i < b.keys; i++) runs.push(await ready())
      res.json(
        await compareWorkers(
          Array.from({ length: 20 }, (_, i) => runs[i % b.keys]),
          b.share,
          workers
        )
      )
    } finally {
      measuring = false
    }
  })
  app.use((e, req, res, next) => {
    if (e instanceof Problem) return res.status(e.status).json({ error: e.message })
    if (e.status === 400 || e.status === 413)
      return res.status(e.status).json({ error: 'Invalid JSON request' })
    console.error('Checkout error', e.code ?? 'unexpected')
    res.status(503).json({ error: 'Operation unconfirmed. Inspect the original record.' })
  })
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  createApp().listen(3001, () => console.log('Merchant checkout API on port 3001'))
