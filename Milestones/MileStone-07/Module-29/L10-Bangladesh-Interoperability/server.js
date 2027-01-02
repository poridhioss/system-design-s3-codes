import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { Problem, pool, setup } from './db.js'
import { fresh, command } from './scenarios.js'
import { view } from './evidence.js'

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    throw new Problem('Use JSON', 415)
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 2048) throw new Problem('Input too large', 413)
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    throw new Problem('Invalid JSON')
  }
}

// The run owner switches perspectives. The operation must name the acting desk.
// This is a lab capability, not a public banking authentication protocol.
const desks = {
  payer: ['pay', 'report'],
  merchant: ['allocate', 'refund'],
  issuer: ['decide'],
  settlement: ['calculate', 'submit', 'settle'],
  control: ['begin', 'resume', 'second', 'notify', 'reset']
}
async function request(req) {
  if (req.method === 'GET' && req.url === '/health') {
    await pool.query('SELECT id FROM runs LIMIT 0')
    return { service: 'bangladesh-interoperability', ready: true }
  }
  if (req.method === 'POST' && req.url === '/runs') return fresh(await body(req))
  const path = req.url.match(/^\/runs\/([0-9a-f-]{36})\/(actions|audit|views\/([a-z]+))$/)
  if (path) {
    const auth = {
      run: path[1],
      secret: req.headers.authorization?.match(/^Bearer ([0-9a-f-]{36})$/)?.[1]
    }
    if (req.method === 'POST' && path[2] === 'actions') {
      const input = await body(req)
      const desk = req.headers['x-lab-role']
      if (!Object.hasOwn(desks, desk) || !desks[desk].includes(input?.action))
        throw new Problem('Action unavailable to this desk', 403)
      return command(auth, input)
    }
    if (req.method === 'GET' && (path[2] === 'audit' || (path[3] && path[3] !== 'audit')))
      return view(auth, path[3] || 'audit')
  }
  throw new Problem('Unknown route', 404)
}

const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/counter.js', ['counter.js', 'text/javascript']],
  ['/counter.css', ['counter.css', 'text/css']],
  ['/counter.svg', ['counter.svg', 'image/svg+xml']]
])

export function app() {
  return createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    try {
      if (req.method === 'GET' && files.has(req.url)) {
        const [name, type] = files.get(req.url)
        const asset = await readFile(new URL('./static/' + name, import.meta.url))
        res.setHeader('content-type', type + '; charset=utf-8')
        res.setHeader('x-content-type-options', 'nosniff')
        return res.end(asset)
      }
      res.end(JSON.stringify(await request(req)))
    } catch (e) {
      res.statusCode = e instanceof Problem ? e.status : 503
      res.end(
        JSON.stringify({
          error:
            e instanceof Problem
              ? e.message
              : 'Service unavailable. Check the original command before retrying.'
        })
      )
    }
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  await setup()
  const server = app()
  server.listen(3001, '0.0.0.0', () => console.log('Interoperability API listening on port 3001'))
  const close = () => server.close(() => pool.end())
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}
