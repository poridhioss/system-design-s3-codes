import express from 'express'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { baseline, choices, ranges, InputError } from './workload.js'
import { simulate } from './simulation.js'
import { design, investigate } from './design.js'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.static(fileURLToPath(new URL('./static/', import.meta.url))))
  app.use(express.json({ limit: '16kb', inflate: false }))
  app.get('/health', (_req, res) => res.json({ ready: true, model: baseline.model }))
  app.get('/api/baseline', (_req, res) => res.json({ scenario: baseline, choices, ranges }))
  app.post('/api/:action', (req, res) => {
    if (!req.is('application/json')) return res.status(415).json({ error: 'JSON required' })
    const body = req.body
    const action = req.params.action
    if (action === 'simulate') return res.json(simulate(body))
    if (action === 'design') {
      // A saved report is untrusted. Only replay its validated inputs.
      if (body?.scenario && Object.keys(body).some(k => !['scenario','report','summary','assumptions'].includes(k)))
        throw new InputError('Unexpected export field')
      return res.json(design(body?.scenario ?? body))
    }
    if (action === 'observe') return res.json(investigate(body?.scenario, body?.view, body?.atMs))
    return res.status(404).json({ error: 'Unknown action' })
  })
  app.use((err, _req, res, _next) => {
    const status = err instanceof InputError ? 400 : [400,413,415].includes(err.status) ? err.status : 500
    res.status(status).json({ error: err instanceof InputError ? err.message : 'Request failed' })
  })
  return app
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  createApp().listen(3001, () => console.log('Payment capacity service on port 3001'))
