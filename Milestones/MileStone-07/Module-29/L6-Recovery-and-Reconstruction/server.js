import express from 'express'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { Problem, pool } from './db.js'
import { experiment, scenarios } from './experiments.js'
import { audit } from './audit.js'

const recordings = JSON.parse(readFileSync(new URL('recordings.json',import.meta.url)))
const histories = JSON.parse(readFileSync(new URL('histories.json',import.meta.url)))
const recorded = new Map(histories.map(record=>[record.run,record]))
const faults = ['none','display','redirect','omit','unknown']
function input(body,required,optional=[]) {
  if (!body || typeof body!=='object' || Array.isArray(body) ||
    required.some(k=>!Object.hasOwn(body,k)) ||
    Object.entries(body).some(([k,v])=>![...required,...optional].includes(k) || typeof v!=='string'))
    throw new Problem('Check the request fields')
}

export function createApp({capacity=32,runCase=experiment}={}) {
  const app = express()
  const runs = new Map()
  let busy = false
  app.use(express.static(fileURLToPath(new URL('static/',import.meta.url))))
  app.use(express.json({limit:'2kb'}))
  app.use('/api',(_,res,next)=>{res.set('Cache-Control','no-store');next()})
  app.get('/api/cases',(_,res)=>res.json({scenarios,faults,capacity,
    saved:Object.fromEntries(histories.map(r=>[r.scenario,r.run])),
    retention:'Session memory. Export before restart or eviction.',recordings}))
  app.post('/api/runs',async (req,res)=>{
    input(req.body,['scenario'])
    if (!scenarios.includes(req.body.scenario)) throw new Problem('Unknown case')
    if (busy) throw new Problem('Another experiment is running',409)
    busy = true
    const controller = new AbortController()
    const timer = setTimeout(()=>controller.abort(),60000)
    res.once('close',()=>{if (!res.writableFinished) controller.abort()})
    try {
      const result = await runCase(req.body.scenario,controller.signal)
      controller.signal.throwIfAborted()
      if (runs.size>=capacity) runs.delete(runs.keys().next().value)
      runs.set(result.run,result)
      res.status(201).json(summary(result))
    } finally { clearTimeout(timer);busy=false }
  })
  const summary = ({version,run,scenario,source,unit,observations}) =>
    ({version,run,scenario,source,unit,steps:observations.map(v=>v.step)})
  app.param('id',(req,res,next,id)=>{
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id)) throw new Problem('Invalid run')
    req.record = recorded.get(id) ?? runs.get(id)
    if (!req.record) throw new Problem('Run unavailable or expired. Start a new case.',404)
    next()
  })
  function observation(record,step) {
    const view = record.observations.find(v=>v.step===step)
    if (!view) throw new Problem('Observation unavailable',404)
    return view
  }
  app.get('/api/runs/:id',(req,res)=>res.json(summary(req.record)))
  app.get('/api/runs/:id/observations/:step',(req,res)=>res.json(observation(req.record,req.params.step)))
  app.get('/api/runs/:id/export',(req,res)=>res.json(req.record))
  app.post('/api/runs/:id/audit',(req,res)=>{
    input(req.body,['base','target'],['fault'])
    const {base,target,fault='none'} = req.body
    if (!faults.includes(fault)) throw new Problem('Unknown fault')
    res.json(audit(observation(req.record,base),observation(req.record,target),fault))
  })
  app.use((err,req,res,next)=>{
    if (res.headersSent) return next(err)
    if (err instanceof Problem) return res.status(err.status).json({error:err.message})
    if (err.name==='AbortError') return res.status(409).json({error:'Cancelled. Check original evidence.'})
    if ([400,413,415].includes(err.status)) return res.status(err.status).json({error:'Check JSON'})
    res.status(503).json({error:'Evidence unavailable. Check the database connection and settings.',code:err.code})
  })
  return app
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const server = createApp().listen(3001,()=>console.log('Recovery API on port 3001'))
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>server.close(()=>pool.end()))
}
