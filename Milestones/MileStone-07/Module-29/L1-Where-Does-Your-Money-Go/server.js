import express from 'express'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { InputError, settle } from './records.js'
import { listRoutes, trace } from './routes.js'
import { listCases, investigate } from './investigation.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '8kb' }))
  app.get('/health', (_req, res) => res.json({ ready: true, model: 'routes-1' }))
  app.get('/api/routes', (_req, res) => res.json({ routes: listRoutes(), cases: listCases() }))
  app.get('/api/routes/:id', (req, res) => {
    const route = trace(req.params.id)
    if (!route) return res.status(404).json({ error: 'Unknown route.' })
    res.json(route)
  })
  for (const [path, run] of [['settlement', settle], ['investigate', investigate]]) {
    app.post('/api/' + path, (req, res) => {
      if (!req.is('application/json')) return res.status(415).json({ error: 'Send application/json.' })
      res.json(run(req.body))
    })
  }
  app.use(express.static(fileURLToPath(new URL('./static/', import.meta.url))))
  app.use((_req, res) => res.status(404).json({ error: 'Unknown path.' }))
  app.use((error, _req, res, _next) => {
    if (error instanceof InputError) return res.status(400).json({ error: error.message })
    const status = [400, 413, 415].includes(error.status) ? error.status : 500
    if (status === 500) console.error(error)
    res.status(status).json({ error: status === 500 ? 'Server error.' : 'Invalid request body or path.' })
  })
  return app
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3001)
  createApp().listen(port, () => console.log('Payment routes API listening on port ' + port))
}
