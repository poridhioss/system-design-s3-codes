import express from 'express'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { pool, Problem } from './db.js'
import { fresh, createInstruction } from './fixtures.js'
import { terms } from './records.js'
import { checkDraft, post } from './ledger.js'
import { balances, lookup, history } from './history.js'

export function createApp() {
  const app = express()
  app.use(express.static(fileURLToPath(new URL('./static/', import.meta.url))))
  // All numeric fields in this API are integers. Inspect number tokens
  // before JSON.parse can round a fractional poisha to an integer.
  app.use(express.json({limit:'8kb', verify(_req,_res,buffer,encoding) {
    if (encoding !== 'utf-8') throw new Problem('Use UTF-8')
    const tokens = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g
    for (const [token] of buffer.toString().matchAll(tokens)) {
      if (!token.startsWith('"') && !/^\d+$/.test(token)) throw new Problem('Use whole poisha')
    }
  }}))
  app.use((_req,res,next) => { res.set('Cache-Control','no-store'); next() })
  app.get('/health', async (_req,res) => {
    await pool.query('SELECT 1 FROM entries LIMIT 0')
    res.json({ready:true})
  })
  app.post('/cases', async (_req,res) => res.status(201).json({run:await fresh()}))
  const api = express.Router({mergeParams:true})
  app.use('/cases/:run', api)
  api.get('/accounts', async ({params:p},res) => res.json(await balances(p.run)))
  api.post('/instructions', async ({params:p,body},res) =>
    res.status(201).json({payment:await createInstruction(p.run,body)}))
  api.get('/instructions/:payment', async ({params:p},res) => {
    if (p.payment === 'OPEN') throw new Problem('Inspect the opening journal instead')
    res.json(await terms(pool,p.run,p.payment))
  })
  api.post('/instructions/:payment/check', async ({params:p,body},res) => {
    if (p.payment === 'OPEN') throw new Problem('Opening funds are fixed')
    const result = checkDraft(await terms(pool,p.run,p.payment),body?.entries)
    if (body.inspect !== true) delete result.matches
    res.json(result)
  })
  api.post('/instructions/:payment/post', async ({params:p,body},res) => {
    if (body?.confirm !== true || Object.keys(body).length !== 1)
      throw new Problem('Confirm the saved instruction only')
    res.status(201).json(await post(p.run,p.payment))
  })
  api.get('/journals/:payment', async ({params:p},res) => res.json(await lookup(p.run,p.payment)))
  api.get('/accounts/:id/history', async ({params:p,query:q},res) =>
    res.json(await history(p.run,p.id,Number(q.limit ?? 20),q.cursor)))
  app.use((err,_req,res,_next) => {
    if (err instanceof Problem) return res.status(err.status).json({error:err.message})
    if (err.code === '23505') return res.status(409).json({error:'Posting already exists'})
    if (err.type === 'entity.too.large') return res.status(413).json({error:'Request too large'})
    if (err.type === 'entity.parse.failed' || /^(22|23)/.test(err.code))
      return res.status(400).json({error:'Invalid request or financial constraint'})
    console.error('Database request failed:',err.code ?? err.message)
    res.status(503).json({error:'Cannot confirm state. Inspect the payment.'})
  })
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createApp().listen(3001, () => console.log('Ledger listening on 3001'))
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => server.close(() => pool.end()))
}
