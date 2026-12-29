import { isDeepStrictEqual as equal } from 'node:util'
import { Problem } from './db.js'
import { freeze } from './observations.js'
import { reconstruct } from './reconstruction.js'

function requireFact(test, reason, id) {
  if (!test) throw new Problem(reason + (id ? ' (' + id + ')' : ''),422)
}

function index(rows, key) {
  const map = new Map()
  for (const row of rows) {
    requireFact(row[key] && !map.has(row[key]), 'Missing or duplicate ' + key, row[key])
    map.set(row[key],row)
  }
  return map
}

const field = (rows,key) => Object.fromEntries(rows.map(row => [row.id,row[key]]))
const zero = kinds => ({balances:Object.fromEntries(Object.keys(kinds).map(id=>[id,0])),covered:[]})

// Verify the financial transaction independently of the account projection.
// OPEN has three entries and deliberately has no customer receipt.
function validate(view) {
  const {fixture,accounts,entries,claims,receipts,instructions,journals,orders} = view
  requireFact(Number.isSafeInteger(view.sequence) && view.sequence>=0 && view.reader==='primary',
    'Expected a named primary capture')
  requireFact(view.run && view.step && ['mina','opposite','disjoint','fee'].includes(fixture),
    'Unknown capture')
  const kinds = field(accounts,'kind')
  const expectedKinds = {MINA:'liability',SISTER:'liability',CASH:'asset',
    MEDICINE:'liability',TICKET:'liability',FEE:'revenue'}
  requireFact(view.currency==='BDT' && accounts.every(a=>a.currency==='BDT') &&
    equal(kinds,expectedKinds),'Account definitions changed')
  index(accounts,'id')
  index(entries,'entry_id')
  index(view.attempts,'id')
  index(journals,'id')
  index(journals,'payment')
  index(receipts,'id')
  const byPayment = index(receipts,'payment')
  const terms = index(instructions,'payment')
  const purchase = index(orders,'order_id')
  const byClaim = index(claims,'id')
  const used = new Set()
  const ordersPaid = new Set()
  requireFact(terms.has('OPEN') && journals.length===terms.size,'Missing journal or opening')
  requireFact(receipts.length===journals.length-1 && claims.length===receipts.length,
    'Payment coverage differs')
  const legs = new Map(journals.map(j=>[j.id,[]]))
  for (const e of entries) {
    requireFact(legs.has(e.journal) && e.currency==='BDT' &&
      Number.isSafeInteger(e.amount) && e.amount>0,'Invalid entry',e.entry_id)
    legs.get(e.journal).push(e)
  }
  const grouped = journals.map(j => {
    const t = terms.get(j.payment)
    requireFact(j.sealed && j.currency==='BDT' && t?.currency==='BDT','Unsealed or unknown journal',j.id)
    let expected
    if (j.payment==='OPEN') {
      const mina = fixture==='mina' ? 300000 : 100000
      requireFact(t.amount===mina+100000 && t.payer==='CASH' && t.recipient===null &&
        t.order_id==='OPEN' && t.caller_id==='treasury' && t.fee===0,'Opening terms changed')
      expected = [['CASH','D',t.amount],['MINA','C',mina],['SISTER','C',100000]]
    } else {
      const o = purchase.get(t.order_id)
      requireFact(!ordersPaid.has(t.order_id),'Multiple payments for the same fixed order',t.order_id)
      ordersPaid.add(t.order_id)
      const receipt = byPayment.get(t.payment)
      const c = byClaim.get(receipt?.id)
      requireFact(o && ['payer','recipient','amount','fee'].every(k=>o[k]===t[k]) &&
        t.fee>=0 && t.fee<t.amount && t.caller_id===t.payer.toLowerCase(),'Unauthorized terms',j.id)
      requireFact(c && c.caller===t.caller_id && c.operation==='transfer' &&
        view.attempts.some(a=>a.request_key===c.request_key),'Missing receipt or claim',j.id)
      const identity = JSON.stringify([c.caller,c.operation,c.request_key])
      requireFact(!used.has(identity),'Duplicate request identity',c.id)
      used.add(identity)
      expected = [[t.payer,'D',t.amount],[t.recipient,'C',t.amount-t.fee]]
      if (t.fee) expected.push(['FEE','C',t.fee])
    }
    const rows = legs.get(j.id)
    const actual = rows.map(e=>[e.account_id,e.side,e.amount])
    requireFact(equal(expected.sort(),actual.sort()),'Entry differs from authorized legs',j.id)
    return {...j,entries:rows}
  })
  index(view.totals,'id')
  const balances = field(accounts,'balance')
  const totals = field(view.totals,'balance')
  for (const a of accounts)
    requireFact(a.balance===totals[a.id],'Stored balance differs from SQL',a.id)
  requireFact(view.totals.length===accounts.length,'Unexpected SQL total')
  return {balances,kinds,grouped}
}

function checkResult(result,balances,ids) {
  requireFact(equal(result.balances,balances),'Reconstruction differs from independent SQL')
  requireFact(equal([...result.applied].sort(),[...ids].sort()),'Journal coverage differs')
}

export function prepareAudit(base,target) {
  requireFact(base.run===target.run && base.fixture===target.fixture &&
    base.sequence<=target.sequence && equal(base.orders,target.orders),'Incompatible history or cutoff')
  const start = validate(base)
  const end = validate(target)
  const covered = start.grouped.map(j=>j.id)
  const known = new Set(covered)
  const byID = index(end.grouped,'id')
  for (const j of start.grouped)
    requireFact(equal(j,byID.get(j.id)),'Covered journal changed',j.id)
  for (const key of ['instructions','claims','receipts','attempts']) {
    for (const row of base[key]) {
      // A response may expire. Its receipt must retain the same identity.
      const preserved = target[key].some(other=>{
        if (key!=='receipts') return equal(row,other)
        if (!row.available && other.available) return false
        return equal(row,{...other,available:row.available})
      })
      requireFact(preserved,'Covered evidence changed',row.id || row.payment)
    }
  }
  checkResult(reconstruct(zero(start.kinds),start.grouped,start.kinds),start.balances,covered)
  const remaining = end.grouped.filter(j=>!known.has(j.id))
  return freeze({checkpoint:{balances:start.balances,covered},remaining,...end})
}

export function audit(base,target,fault='none') {
  const {checkpoint,remaining,grouped,kinds,balances} = prepareAudit(base,target)
  const ids = remaining.map(j=>j.id)
  const rebuild = () => reconstruct(structuredClone(checkpoint),grouped,kinds)
  const first = rebuild()
  const second = rebuild()
  checkResult(first,balances,ids)
  checkResult(second,balances,ids)
  requireFact(equal(first,second),'Rebuilds disagree')
  const full = reconstruct(zero(kinds),grouped,kinds)
  checkResult(full,balances,grouped.map(j=>j.id))
  const result = {run:target.run,base:base.step,target:target.step,unit:'poisha',fault,
    verifiedSource:{first,second,full,sql:field(target.totals,'balance'),stored:balances}}
  if (fault==='none') return {...result,state:'matched'}
  // Faults below affect only an inspection copy, never the verified history.
  const copy = structuredClone(grouped)
  let candidate = copy
  const display = {...balances}
  if (fault==='omit' || fault==='unknown') {
    requireFact(target.fixture==='opposite' && copy.length===3,'Choose the completed opposite transfers')
    candidate = copy.filter(j=>j.payment==='OPEN')
  } else if (fault==='redirect' || fault==='display') {
    const t = target.instructions.find(t=>t.order_id==='B')
    requireFact(target.fixture==='mina' && t,'Choose a completed sister transfer')
    if (fault==='display') display.MINA += t.amount
    else copy.find(j=>j.payment===t.payment).entries.find(e=>e.side==='C').account_id='TICKET'
  } else throw new Problem('Unknown inspection')
  const witnesses = fault==='unknown' ? null : target
  const problems = compareCopy(candidate,display,witnesses)
  const trial = reconstruct(zero(kinds),candidate,kinds)
  const comparison = {source:'Simulated copy',from:'zero',balances:trial.balances,display,
    journalCount:candidate.length,entryCount:candidate.reduce((n,j)=>n+j.entries.length,0),
    allBalancesMatch:equal(display,trial.balances)}
  if (fault==='unknown') return {run:target.run,target:target.step,fault,unit:'poisha',
    state:'unresolved',comparison,problems}
  return {...result,state:problems.length ? 'mismatch' : 'matched',comparison,problems}
}

// Compare against separately captured evidence, without knowing the injected fault.
export function compareCopy(candidate,display,witnesses) {
  if (!witnesses) return [{issue:'Original payment references unavailable'}]
  const problems = []
  const byPayment = index(candidate,'payment')
  for (const r of witnesses.receipts) {
    const j = byPayment.get(r.payment)
    if (!j) {
      problems.push({issue:'Missing payment',payment:r.payment,receipt:r.id})
      continue
    }
    const terms = witnesses.instructions.find(t=>t.payment===r.payment)
    const recipient = j.entries.find(e=>e.side==='C' && e.account_id!=='FEE')
    if (recipient?.account_id!==terms.recipient)
      problems.push({issue:'Wrong recipient',journal:j.id,expected:terms.recipient,actual:recipient?.account_id})
  }
  for (const a of witnesses.accounts) {
    if (a.balance!==display[a.id])
      problems.push({issue:'Display differs at same cutoff',account:a.id,expected:a.balance,actual:display[a.id]})
  }
  return problems
}
