import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { fork } from 'node:child_process'
import { pool, Problem } from './db.js'
import { receive } from './inbox.js'
import { claim, key, retry } from './queue.js'

// Private loopback transport for this simulator. No caller-selected destinations.
export async function listener() {
  const secret = randomUUID()
  const server = createServer(async (req, res) => {
    const send = (code, data) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    if (
      req.method !== 'POST' ||
      req.url !== '/notify' ||
      req.headers.authorization !== 'Bearer ' + secret
    )
      return send(403, {})
    try {
      let text = ''
      for await (const part of req) {
        text += part
        if (text.length > 1024) throw new Problem('Invalid message')
      }
      const { run, body } = JSON.parse(text)
      const receipt = await receive(run, body)
      send(receipt.result === 'conflict' ? 409 : 200, receipt)
    } catch (e) {
      send(e instanceof Problem || e instanceof SyntaxError ? 400 : 503, {})
    }
  })
  server.requestTimeout = 5000
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve)
  )
  return {
    address: { url: 'http://127.0.0.1:' + server.address().port + '/notify', secret },
    close: () =>
      new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      })
  }
}
export async function send(address, run, body) {
  const response = await fetch(address.url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { authorization: 'Bearer ' + address.secret },
    body: JSON.stringify({ run, body })
  })
  return { code: response.status, ...(await response.json()) }
}
export async function trace(j, step) {
  await pool.query('INSERT INTO issuer29_bmt.trace(run,event_id,step) VALUES($1,$2,$3)', [
    j.run,
    j.event_id,
    step
  ])
}
export async function acknowledge(j) {
  const r = await pool.query(
    `UPDATE issuer29_bmt.outbox SET delivered_at=clock_timestamp(),token=null,error=null
 WHERE run=$1 AND event_id=$2 AND token=$3 AND delivered_at IS NULL`,
    key(j)
  )
  return { status: r.rowCount ? 'delivered' : 'stale', event: j.event_id }
}
export async function dispatch(run, address, { fault, lease, afterAck } = {}) {
  const j = await claim(run, 'provider', lease)
  if (!j) return { status: 'idle' }
  await trace(j, 'claimed')
  if (fault === 'drop') {
    await trace(j, 'request dropped')
    return retry('provider', j, 'no response')
  }
  let reply
  try {
    reply = await send(address, run, j.body)
  } catch {
    return retry('provider', j, 'transport error')
  }
  if (fault === 'lost') {
    await trace(j, 'reply discarded')
    return retry('provider', j, 'no response')
  }
  if (reply.code !== 200 || reply.event !== j.event_id)
    return retry('provider', j, 'HTTP ' + reply.code, reply.code < 500)
  await trace(j, 'success received')
  await afterAck?.()
  return acknowledge(j)
}

// Kill a real child at the selected boundary. The intake server stays alive.
export function interrupt(run, address, lease = 1500, side = 'provider') {
  return new Promise((resolve, reject) => {
    const child = fork(new URL('./interruption.js', import.meta.url), [], { execArgv: [] })
    let stopped = false
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000)
    child.on('message', (m) => {
      if (m === 'barrier') {
        stopped = true
        child.kill('SIGKILL')
      }
    })
    child.on('error', reject)
    child.on('exit', (_, signal) => {
      clearTimeout(timer)
      if (stopped && signal === 'SIGKILL') resolve({ status: 'interrupted', signal })
      else reject(new Problem('Worker did not reach the requested barrier', 409))
    })
    child.send({ run, address, lease, side })
  })
}
