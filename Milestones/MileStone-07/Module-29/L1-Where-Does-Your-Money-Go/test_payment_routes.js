import { describe, it, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from './server.js'
import { settle, InputError } from './records.js'
import { trace, listRoutes } from './routes.js'
import { assessShop, investigate, listCases } from './investigation.js'

const options = { timeout: 10_000 }
const net = (aToB, bToA) => settle({ currency: 'BDT', aToB, bToA })
const view = (caseId, step, keys, extra = {}) => ({
  caseId, step, evidence: keys.map(key => caseId + '/' + key), ...extra
})
const decision = (id, step, keys) => investigate(view(id, step, keys, { explain: true })).feedback.action

describe('Books and instructions', options, () => {
  it('compares five independent ways to pay the same price', () => {
    const purchases = listRoutes().filter(r => r.kind === 'purchase')
    assert.deepEqual(purchases.map(r => r.id), ['cash','wallet','debit','credit','bank'])
    for (const r of purchases) {
      assert.equal(r.amount, 50_000)
      assert.equal(r.currency, 'BDT')
      const rows = trace(r.id).records
      assert.ok(rows.every((row,i) => row.owner && row.reference && row.amount === r.amount &&
        (!i || row.observedAt > rows[i-1].observedAt)))
      for (const c of rows.flatMap(row => row.changes)) assert.equal(c.before + c.delta, c.after)
    }
  })
  it('separates physical cash from agent and customer balances', () => {
    const rows = trace('cash-in').records
    assert.deepEqual(rows.flatMap(r => r.changes.map(c => c.delta)), [-50000,50000,-50000,50000])
    for (const id of ['bank','wallet','cash']) {
      const deltas = trace(id).records.flatMap(r => r.changes.map(c => c.delta))
      assert.deepEqual(deltas, [-50000,50000])
    }
  })
  it('replaces a hold without reducing availability twice', () => {
    for (const id of ['credit','debit']) {
      const rows = trace(id).records
      const changes = rows.flatMap(r => r.changes)
      assert.deepEqual(changes.filter(c => c.account.includes('available')).map(c => c.delta), [-50000,0])
      assert.deepEqual(changes.filter(c => c.account === 'Held').map(c => c.after), [50000,0])
      assert.equal(rows.find(r => r.effect === 'posting').changes.at(-1).delta, id === 'credit' ? 50000 : -50000)
    }
  })
  it('preserves the two gross credits when banks settle their difference', () => {
    const result = net(100000,40000)
    assert.deepEqual(trace('payroll').clearing, result)
    assert.deepEqual(result.customerCredits.map(r => r.amount), [100000,40000])
    assert.equal(result.gross, 140000)
    assert.deepEqual(result.settlement, { from: 'A', to: 'B', amount: 60000 })
    assert.deepEqual(result.positions, { A: -60000, B: 60000 })
  })
  it('handles equal, reversed, one-sided and zero flows', () => {
    for (const a of [0,1,45678,100000]) for (const b of [0,1,45678,100000]) {
      const r = net(a,b)
      assert.equal(r.positions.A + r.positions.B, 0)
      assert.equal(r.customerCredits.reduce((s,c) => s + c.amount,0), a+b)
      assert.equal(r.settlement?.amount ?? 0, Math.abs(a-b))
      if (a === b) assert.equal(r.settlement, null)
      else assert.equal(r.settlement.from, a > b ? 'A' : 'B')
    }
  })
  it('rejects unsafe numbers, wrong units and totals that overflow', () => {
    for (const n of [null, {}, [], '50', -1, 1.1, Infinity, NaN, 2**53, Number.MAX_SAFE_INTEGER]) {
      assert.throws(() => net(n,1), InputError)
    }
    assert.throws(() => settle({ currency: 'INR', aToB: 1, bToA: 2 }), InputError)
  })
})

describe('Evidence, uncertainty and order ownership', options, () => {
  it('keeps every opening equivalent except for opaque IDs', () => {
    const states = listCases().filter(c => c.kind === 'shop').map(({ caseId }) =>
      JSON.stringify(investigate(view(caseId,0,[]))).replaceAll(caseId, 'ID'))
    assert.equal(new Set(states).size, 1)
    assert.deepEqual(JSON.parse(states[0]).records, [])
    assert.equal(JSON.parse(states[0]).feedback, undefined)
  })
  it('requires merchant evidence and the open order even with a debit', () => {
    assert.equal(decision('V7K',0,['attempt','order','receipt']), 'check')
    assert.equal(decision('V7K',0,['lookup']), 'check')
    assert.equal(decision('V7K',0,['order','lookup']), 'release')
    assert.equal(decision('F3W',0,['lookup','order']), 'withhold')
  })
  it('recovers from an old receipt using today’s actual payment reference', () => {
    assert.equal(decision('R2J',0,['receipt','order']), 'check')
    assert.equal(decision('R2J',0,['receipt','lookup','order']), 'release')
  })
  it('rejects each mismatched field independently', () => {
    const [order, lookup] = investigate(view('V7K',0,['order','lookup'])).records
    for (const [key,value] of Object.entries({ recipient:'Other', amount:49999, currency:'USD', orderId:'M43', reference:'P18' })) {
      assert.equal(assessShop({ order, lookup: { ...lookup, [key]: value } })[0], 'check')
    }
  })
  it('distinguishes identical initial timeouts by later evidence', () => {
    for (const [id,action] of [['N4H','withhold'],['Q8D','check'],['T9A','release']]) {
      assert.equal(decision(id,0,['order','lookup']), 'check')
      assert.equal(decision(id,1,['order','lookup','inquiry']), action)
      assert.equal(decision(id,2,['order','lookup']), 'check')
    }
  })
  it('keeps an expected reversal separate from a posted credit', () => {
    const early = investigate(view('N4H',1,['attempt','inquiry'])).records
    assert.equal(early[0].after, 70000)
    assert.equal(early[1].reversal, 'expected')
    assert.equal(early[1].after, undefined)
    const late = investigate(view('N4H',2,['attempt','inquiry','followup'])).records
    assert.deepEqual(late.slice(0,2),early)
    assert.equal(late[2].originalReference,early[0].reference)
    assert.equal(late[2].after,early[0].before)
  })
  it('requires recipient evidence for a remittance and permits skipping prediction', () => {
    assert.equal(decision('B6L',1,['bank','sender']), 'check')
    assert.equal(decision('B6L',2,['posting']), 'available')
    assert.equal(investigate(view('B6L',0,[],{ explain:true })).feedback.supported,null)
    assert.ok(investigate(view('B6L',0,[],{ hint:2 })).hint)
  })
  it('evaluates every evidence subset without premature release or invented credit', () => {
    let checked = 0
    for (const {caseId, kind, seconds} of listCases()) {
      for (const step of seconds.keys()) {
        const opening = investigate(view(caseId,step,[]))
        const ids = opening.options.map(o => o.id)
        for (let mask = 0; mask < 2 ** ids.length; mask++) {
          const evidence = ids.filter((_,i) => mask & (1 << i))
          const input = { caseId, step, evidence, explain:true }
          const { records, feedback } = investigate(input)
          assert.deepEqual(records.map(r => r.id),evidence)
          assert.deepEqual(investigate({...input,evidence:[...evidence].reverse()}).feedback,feedback)
          const effects = records.map(r => r.effect)
          if (kind === 'shop') {
            const canRelease = effects.includes('open') && effects.includes('credited')
            assert.equal(feedback.action === 'release',canRelease)
          } else {
            assert.equal(feedback.action === 'available',effects.includes('available'))
          }
          checked++
        }
      }
    }
    assert.equal(checked, 6 * (16 + 32 + 64) + 4 + 8 + 16)
  })
  it('keeps a second payment separate from a request for more evidence', () => {
    const input = view('Q8D',1,['order','lookup','inquiry'],{choice:'charge-again'})
    const { feedback } = investigate(input)
    assert.equal(feedback.supported,false)
    assert.match(feedback.consequence,/second payment/)
    assert.equal(investigate({...input,choice:'check'}).feedback.supported,true)
  })
  it('rejects invented, future, duplicated and foreign evidence', () => {
    for (const evidence of [['V7K/inquiry'],['X'],['N4H/order'],['V7K/order','V7K/order']]) {
      assert.throws(() => investigate({ caseId:'V7K',step:0,evidence }), InputError)
    }
    for (const extra of [{ credited:true },{ step:3 },{ step:-1 },{ step:0.1 },{ choice:'available' },{ hint:3 }]) {
      assert.throws(() => investigate(view('V7K',0,[],extra)), InputError)
    }
  })
})

describe('HTTP contract', options, () => {
  let server, base
  before(async () => {
    server = createApp().listen(0, '127.0.0.1')
    await once(server,'listening')
    base = 'http://127.0.0.1:' + server.address().port
  })
  after(async () => {
    const done = once(server,'close')
    server.close()
    server.closeAllConnections()
    await done
  })
  async function request(path, body, expected = 200, type = 'application/json') {
    const r = await fetch(base + path, body === undefined ? {} : {
      method:'POST', headers:{ 'content-type':type }, body:typeof body === 'string' ? body : JSON.stringify(body)
    })
    assert.equal(r.status,expected)
    assert.match(r.headers.get('content-type'),/application\/json/)
    const value = await r.json()
    if (expected >= 400) assert.ok(value.error)
    return value
  }
  it('serves the complete API without browser assets', async () => {
    assert.equal((await request('/health')).ready,true)
    const {routes,cases} = await request('/api/routes')
    assert.deepEqual(cases,listCases())
    for (const r of routes) assert.deepEqual(await request('/api/routes/'+r.id),trace(r.id))
    assert.deepEqual(await request('/api/settlement',{currency:'BDT',aToB:100000,bToA:40000}),net(100000,40000))
  })
  it('isolates concurrent learners and does not leak previously selected records', async () => {
    const read = keys => request('/api/investigate',view('V7K',0,keys,{choice:'release'}))
    const [a,b] = await Promise.all([read(['order','lookup']),read([])])
    assert.equal(a.feedback.supported,true)
    assert.equal(b.feedback.supported,false)
    assert.deepEqual(b.records,[])
    assert.deepEqual(await read([]),b)
  })
  it('returns bounded JSON errors for invalid requests', async () => {
    await request('/api/routes/nope',undefined,404)
    await request('/api/nope',undefined,404)
    await request('/api/investigate',view('bad',0,[]),400)
    await request('/api/investigate','{',400)
    await request('/api/settlement','{}',415,'text/plain')
    await request('/api/settlement',{invalid:'x'.repeat(9000)},413)
    await request('/api/settlement',{currency:'BDT',aToB:-1,bToA:0},400)
  })
})
