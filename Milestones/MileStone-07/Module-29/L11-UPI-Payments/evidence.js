import { transaction, Problem } from './db.js'
import { one, requireThat } from './ledger.js'
import { totals } from './merchant.js'
import { route } from './routing.js'

const tables = [
  'accounts',
  'payments',
  'journal',
  'receipts',
  'allocations',
  'refunds',
  'notices',
  'inquiries',
  'provider_orders'
]
export async function authorize(c, token, write = false) {
  if (typeof token !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(token))
    throw new Problem('Access denied', 403)
  const b = await one(
    c,
    'SELECT r.*,k.audience FROM runs r JOIN access_keys k USING(run) WHERE k.token=$1' +
      (write ? ' FOR UPDATE OF r' : ''),
    [token]
  )
  if (!b || (write && b.audience !== 'operator')) throw new Problem('Access denied', 403)
  return b
}

// Capture actual committed-step candidates in the same transaction. Rollback removes the frame.
export async function record(c, b, { source, action, audience, details, occurred }) {
  const { seq } = await one(c, 'UPDATE runs SET seq=seq+1 WHERE run=$1 RETURNING seq', [b.run])
  await c.query(
    'INSERT INTO observations(run,seq,source,action,audience,details,occurred) VALUES($1,$2,$3,$4,$5,$6,coalesce($7::timestamptz,clock_timestamp()))',
    [b.run, seq, source, action, audience, details, occurred]
  )
  for (const t of tables) {
    await c.query(
      `INSERT INTO frames SELECT $1::uuid,$2,'${t}',coalesce(jsonb_agg(to_jsonb(t)-'run' ORDER BY to_jsonb(t)::text),'[]') FROM ${t} t WHERE run=$1`,
      [b.run, seq]
    )
  }
  return { seq, action, ...details }
}

export async function view(token, role, at) {
  return transaction(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const b = await authorize(c, token)
    const blind = b.options.mode === 'investigate' && !b.decision
    if (b.audience !== 'operator' && b.audience !== role) throw new Problem('Access denied', 403)
    const roles = [
      'PhonePe',
      'Paytm',
      'bank',
      'merchant',
      'PhonePePSP',
      'PaytmPSP',
      'payeePSP',
      'network',
      'receiver',
      'myupi',
      'provider',
      'audit'
    ]
    if (!roles.includes(role)) throw new Problem('Unknown view', 404)
    if (b.audience !== 'operator' && at !== undefined) throw new Problem('Access denied', 403)
    if (blind && (at !== undefined || !['bank', 'PhonePe', 'Paytm', 'merchant'].includes(role)))
      throw new Problem('Choose evidence first', 403)
    const seq = at === undefined ? b.seq : Number(at)
    requireThat(Number.isInteger(seq) && seq >= 1 && seq <= b.seq)
    const state = {}
    const scope = {
      merchant: ['receipts', 'allocations', 'refunds', 'notices'],
      bank: ['accounts', 'journal'],
      receiver: ['accounts', 'journal'],
      PhonePe: ['payments'],
      Paytm: ['payments'],
      myupi: ['payments'],
      provider: ['provider_orders'],
      audit: tables
    }
    for (const t of scope[role] ?? []) {
      // Keep even a growing journal or notice list within small database replies.
      let json = ''
      for (let start = 1; ; start += 500) {
        const { part } = await one(c,
          'SELECT substr(data::text,$4,500) AS part FROM frames WHERE run=$1 AND seq=$2 AND relation=$3',
          [b.run, seq, t, start]
        )
        json += part
        if (part.length < 500) break
      }
      state[t] = JSON.parse(json)
    }
    const out = { role }
    if (!blind && b.audience === 'operator') out.seq = seq
    if (role === 'audit' || role === 'merchant') {
      for (const k of ['receipts', 'allocations', 'refunds', 'notices']) out[k] = state[k]
      out.booking = b.booking
      out.totals = totals(b, state)
    }
    if (role === 'audit') {
      const { selected, ...options } = b.options
      Object.assign(out, state, { options })
      out.routes = state.payments.map((p) => route(p.app, p.account, p.address))
    }
    if (['bank', 'receiver'].includes(role)) {
      out.accounts = state.accounts.filter((a) => (a.account === 'M17') === (role === 'receiver'))
      out.entries = state.journal.filter(
        (j) => j.owner === (role === 'bank' ? 'remitter' : 'beneficiary')
      )
    }
    if (['PhonePe', 'Paytm', 'myupi'].includes(role)) {
      out.history = state.payments
        .filter((p) => role === 'myupi' || p.app === role)
        .map(({ app, network, account, amount, address, result, payment }) => ({
          app,
          network,
          account,
          amount,
          address,
          result,
          payment
        }))
    }
    if (role === 'provider') out.orders = state.provider_orders
    out.trace = []
    if (role !== 'myupi') {
      // Page within this snapshot. Audience filtering can leave gaps in seq.
      let cursor = 0
      while (cursor < seq) {
        const row = await one(c,
          "SELECT seq,source,action,details,occurred,observed FROM observations WHERE run=$1 AND seq<=$2 AND ($3='audit' OR $3=ANY(audience)) AND seq>$4 ORDER BY seq LIMIT 1",
          [b.run, seq, role, cursor]
        )
        if (!row) break
        cursor = row.seq
        if (role !== 'audit') delete row.seq
        if (blind) {
          delete row.occurred
          delete row.observed
        }
        out.trace.push(row)
      }
    }
    if (role === 'audit') {
      const selection = out.trace.findLast((row) => row.action === 'select')
      out.selected = selection?.details ?? route('PhonePe', 'A')
      out.decision = out.trace.find((row) => row.action === 'decide')?.details.choice ?? null
    }
    return out
  })
}
