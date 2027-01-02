import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { pool, Problem } from './db.js'
import { fresh, command } from './scenarios.js'
import { view } from './evidence.js'

async function body(req) {
  let data = ''
  req.setEncoding('utf8')
  for await (const part of req) {
    data += part
    if (data.length > 2048) throw new Problem('Request too large', 413)
  }
  try {
    const x = JSON.parse(data)
    const fields = [
      'action',
      'key',
      'payment',
      'reference',
      'address',
      'receipt',
      'desk',
      'event',
      'choice',
      'app',
      'account',
      'mode',
      'policy',
      'fault',
      'unlink'
    ]
    if (
      !x ||
      Array.isArray(x) ||
      typeof x !== 'object' ||
      Object.entries(x).some(
        ([k, v]) =>
          !fields.includes(k) ||
          (k === 'unlink'
            ? typeof v !== 'boolean'
            : typeof v !== 'string' || v.length > 64 || v.includes('\0'))
      )
    )
      throw Error()
    return x
  } catch {
    throw new Problem('Use a JSON object with supported fields')
  }
}
async function dispatch(req) {
  const u = new URL(req.url, 'http://localhost')
  const token = req.headers.authorization?.match(/^Bearer ([\da-f-]+)$/)?.[1]
  if (req.method === 'GET' && u.pathname === '/health') {
    const r = await pool.query("SELECT to_regclass('upi29.frames') IS NOT NULL AS ready")
    return r.rows[0]
  }
  if (req.method === 'POST' && u.pathname === '/runs') return fresh(await body(req))
  if (req.method === 'POST' && u.pathname === '/actions') return command(token, await body(req))
  if (req.method === 'GET' && u.pathname.startsWith('/views/'))
    return view(token, u.pathname.slice(7), u.searchParams.get('at') ?? undefined)
  throw new Problem('Unknown endpoint', 404)
}
export function service() {
  return createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json')
    res.setHeader('cache-control', 'no-store')
    try {
      const path = req.url.split('?')[0]
      const file = path === '/' ? 'index.html' : path.slice(1)
      if (
        req.method === 'GET' &&
        /^(index\.html|style\.css|app\.js|ghat\.js|map\.js)$/.test(file)
      ) {
        const types = { css: 'text/css', html: 'text/html', js: 'text/javascript' }
        const data = await readFile(new URL('./static/' + file, import.meta.url))
        res.setHeader('content-type', types[file.split('.')[1]] + '; charset=utf-8')
        return res.end(data)
      }
      res.end(JSON.stringify(await dispatch(req)))
    } catch (e) {
      res.statusCode = e instanceof Problem ? e.status : 503
      if (!(e instanceof Problem)) console.error('Service error', e.code || e.name)
      res.end(
        JSON.stringify({
          error:
            e instanceof Problem
              ? e.message
              : 'Check PostgreSQL and inspect the original run before retrying'
        })
      )
    }
  })
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = service().listen(3001, () => console.log('UPI lab API on port 3001'))
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => app.close(() => pool.end()))
}
