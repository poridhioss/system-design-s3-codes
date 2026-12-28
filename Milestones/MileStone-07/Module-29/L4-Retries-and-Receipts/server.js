import express from 'express'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { pool, Problem } from './db.js'
import { fresh, authorize } from './fixtures.js'
import { transfer } from './payment.js'
import { scope, recover, purchase, advance } from './receipts.js'
import { history, lookup } from './history.js'
import { race, evidence } from './experiments.js'

function only(body, ...keys) {
  if (!body || Object.keys(body).length !== keys.length || !keys.every(k => Object.hasOwn(body,k)))
    throw new Problem('Expected only ' + keys.join(', '))
}

export function createApp() {
  const app = express()
  app.use(express.static(fileURLToPath(new URL('./static/',import.meta.url))))
  app.use(express.json({limit:'4kb'}))
  app.use((_req,res,next) => { res.set('Cache-Control','no-store'); next() })
  app.get('/health',async (_req,res) => {
    await pool.query('SELECT 1 FROM runs LIMIT 1')
    res.json({ready:true})
  })
  app.post('/api/runs',async (_req,res) => res.status(201).json({run:await fresh(),order:'T-827'}))
  let active = false
  app.post('/api/race',async (req,res) => {
    only(req.body,'ending')
    if (active) throw new Problem('Experiment busy',429)
    active = true
    try { res.json(await race(req.body.ending)) } finally { active = false }
  })
  // A random run ID is the private exercise capability. No caller override.
  app.use('/api',async (req,_res,next) => {
    const run = req.get('X-Run')
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(run ?? '') ||
        !(await pool.query('SELECT 1 FROM runs WHERE run=$1',[run])).rowCount)
      throw new Problem('Supply a valid X-Run header',403)
    req.run = run
    next()
  })
  app.post('/api/orders',async (req,res) =>
    res.status(201).json({order:await authorize(req.run,req.body)}))
  app.get('/api/orders/:id',async (req,res) => res.json(await purchase(req.run,req.params.id)))
  app.post(['/api/payments','/api/experiments/lost-reply'],async (req,res) => {
    only(req.body,'order','confirm')
    if (req.body.confirm !== true) throw new Problem('Confirm the saved order')
    const result = await transfer(req.run,req.get('Idempotency-Key'),req.body.order)
    if (req.path.endsWith('/lost-reply')) return res.destroy()
    res.status({created:201,replayed:200,expired:410}[result.state]).json(result)
  })
  app.get('/api/receipt',async (req,res) => {
    const result = await recover(pool,scope(req.run,req.get('Idempotency-Key')))
    res.status(result.state === 'expired' ? 410 : 200).json(result)
  })
  app.post('/api/clock',async (req,res) => res.json(await advance(req.run,req.body?.hours)))
  app.get('/api/evidence',async (req,res) => res.json(await evidence(req.run)))
  app.get('/api/journals/:payment',async (req,res) =>
    res.json(await lookup(req.run,req.params.payment)))
  app.get('/api/history/:account',async (req,res) =>
    res.json(await history(req.run,req.params.account,Number(req.query.limit ?? 20),req.query.cursor)))
  app.use((err,_req,res,_next) => {
    if (err instanceof Problem) return res.status(err.status).json({error:err.message})
    if (err.status === 400 || err.status === 413)
      return res.status(err.status).json({error:'Check request body'})
    console.error('Request error',err.code)
    res.status(503).json({error:'Outcome uncertain. Check the original key.'})
  })
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp().listen(3001,() => console.log('Payment service listening on 3001'))
}
