import { fileURLToPath } from 'node:url'
import express from 'express'
import { pathToFileURL } from 'node:url'
import { pool, Problem } from './db.js'
import { investigate, presets } from './experiments.js'
import { evidence } from './evidence.js'

export function createApp() {
  const app = express()
  const traces = new Map()
  app.use(express.static(fileURLToPath(new URL('./static/',import.meta.url))))
  let active
  app.use(express.json({limit:'2kb'}))
  app.get('/api/cases',(_,res)=>res.json(presets))
  app.get('/api/traces/:id',(req,res)=>{
    const trace = traces.get(req.params.id)
    if (!trace) throw new Problem('Trace unavailable. Run the case again.',404)
    res.json(trace)
  })
  app.get('/api/evidence/:run',async(req,res)=>{
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(req.params.run))
      throw new Problem('Invalid run')
    res.json(await evidence(req.params.run))
  })
  app.delete('/api/run',(_,res)=>{
    active?.abort()
    res.json({state:active?'cancelling':'idle'})
  })
  app.post('/api/run',async(req,res)=>{
    if (!req.body || Array.isArray(req.body) ||
        Object.keys(req.body).some(k=>!['fixture','mode','first','rollback'].includes(k)))
      throw new Problem('Send a fixed scenario as JSON')
    if (active) throw new Problem('Wait for the current run to finish',409)
    const controller = active = new AbortController()
    res.once('close',()=>{if (!res.writableFinished) controller.abort()})
    try {
      const trace = await investigate(req.body,controller.signal)
      controller.signal.throwIfAborted()
      if (traces.size>=32) traces.delete(traces.keys().next().value)
      traces.set(trace.id,trace)
      res.status(201).json(trace)
    } finally { active = undefined }
  })
  app.use((e,req,res,next)=>{
    if (e instanceof Problem) return res.status(e.status).json({error:e.message,code:e.code})
    if (e.name==='AbortError') return res.status(409).json({error:'Run cancelled'})
    if (e.status===400 || e.status===413) return res.status(e.status).json({error:'Check JSON'})
    res.status(503).json({error:'Experiment incomplete. Check the connection and settings.',code:e.code})
  })
  return app
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const server = createApp().listen(3001,()=>console.log('Payment investigation on port 3001'))
  for (const name of ['SIGTERM','SIGINT']) process.once(name,()=>server.close(()=>pool.end()))
}
