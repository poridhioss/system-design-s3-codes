import { estimate, validate } from './workload.js'

const tick = 10
function score(total, onTime, open, targetPct) {
  const missed = total - onTime - open
  return { total, onTime, missed, open, targetPct,
    met: !total || open ? null : onTime * 100 >= total * targetPct }
}

// A batch arrives at the start of each interval. API work and posting
// can both use that interval. Carry fractional capacity only while busy.
export function simulate(input) {
  const s = validate(input)
  const end = (s.durationSec + s.drainSec) * 100
  const peak = s.peakSec * 100
  const sale = s.durationSec * 100
  const down = t => t >= s.outageStartSec * 100 && t < (s.outageStartSec + s.outageSec) * 100
  const cumulative = t => t <= peak ? Math.floor(t * s.peakIntents / peak)
    : s.peakIntents + Math.floor((t - peak) * (s.intents - s.peakIntents) / (sale - peak))
  const every = (n, pct, salt) => Math.floor((n * pct + (s.seed + salt) % 100) / 100)
  const c = { offered: 0, attempts: 0, status: 0, history: 0, accepted: 0, refused: 0,
    lostBeforeAcceptance: 0, completed: 0, failed: 0, missingAcks: 0, unsafeWrites: 0, falseAcks: 0 }
  const trace = { reference: 'PAY-' + s.selected, fare: s.fare, submittedMs: null,
    acceptedMs: null, acknowledgedMs: null, committedMs: null, declinedMs: null, refusedMs: null }
  const api = [], queue = new Int32Array(s.intents), series = []
  let front = 0, apiFree = 0, credit = 0, highWater = 0, clearedMs = null
  let ack = 0, ackOpen = 0, complete = 0, completeOpen = 0
  const reads = { status: { ok: 0, open: 0 }, history: { ok: 0, open: 0 } }
  let oldestMs = 0, maxAgeMs = 0
  for (let t = 0; t < end; t++) {
    const now = t * tick
    const time = now + tick
    const offline = down(t)
    if (t < sale) {
      const first = c.offered
      const last = cumulative(t + 1)
      const n = last - first
      if (n) {
        const extra = (pct, salt) => every(last, pct, salt) - every(first, pct, salt)
        const repeats = extra(s.retryPct, 0)
        const status = extra(s.statusPct, 37)
        const history = extra(s.historyPct, 71)
        c.offered = last
        c.attempts += n + repeats
        c.status += status
        c.history += history
        if (first < s.selected && last >= s.selected) trace.submittedMs = now
        const work = n*s.submitCost + repeats*s.retryCost + status*s.statusCost + history*s.historyCost
        apiFree = Math.max(t * s.apiUnitsPerSec, apiFree) + work * 100
        const ready = Math.ceil(apiFree / s.apiUnitsPerSec)
        api.push({ first, last, now, ready })
        for (const [key, count] of [['status', status], ['history', history]]) {
          const deadline = now + s[key + 'Ms']
          if (ready <= end && ready*tick <= deadline && !down(ready-1)) reads[key].ok += count
          else if (ready > end && deadline > end*tick) reads[key].open += count
        }
      }
    }
    while (front < api.length && api[front].ready <= t + 1) {
      const batch = api[front++]
      for (let id = batch.first + 1; id <= batch.last; id++) {
        const mine = id === s.selected
        if (mine && s.loss === 'beforeAcceptance') {
          c.lostBeforeAcceptance++
          continue
        }
        if ((offline && s.policy !== 'writeWithoutAuthority') ||
            (s.queueLimit && c.accepted - c.completed - c.failed >= s.queueLimit)) {
          c.refused++
          if (mine) trace.refusedMs = time
          if (offline && s.policy === 'ackBeforeSave') {
            c.falseAcks++
            if (mine) trace.acknowledgedMs = time
          }
          continue
        }
        if (mine) trace.acceptedMs = time
        if (mine && s.loss === 'afterCommit') c.missingAcks++
        else {
          if (time - batch.now <= s.ackMs) ack++
          if (mine) trace.acknowledgedMs = time
        }
        // Negative values tag the selected passenger without a second queue.
        const stamp = batch.now + 1
        queue[c.accepted++] = mine ? -stamp : stamp
      }
    }
    if (!offline || s.policy === 'writeWithoutAuthority') {
      credit += s.postingUnitsPerSec
      const cost = s.postingCost * 100
      while (credit >= cost && c.completed + c.failed < c.accepted) {
        const stamp = queue[c.completed + c.failed]
        credit -= cost
        if (stamp < 0 && s.declineSelected) {
          trace.declinedMs = time
          c.failed++
          continue
        }
        c.completed++
        if (offline) c.unsafeWrites++
        if (stamp < 0) trace.committedMs = time
        if (time - (Math.abs(stamp)-1) <= s.completionMs) complete++
      }
    }
    const pending = c.accepted - c.completed - c.failed
    if (!pending) credit = 0
    oldestMs = pending ? time - (Math.abs(queue[c.completed + c.failed])-1) : 0
    maxAgeMs = Math.max(maxAgeMs, oldestMs)
    highWater = Math.max(highWater, pending)
    if (t+1 === peak && pending) clearedMs = -1
    if (clearedMs === -1 && !pending) clearedMs = time
    if ((t+1) % 100 === 0) series.push({ second: (t+1)/100, offered: c.offered, attempts: c.attempts,
      accepted: c.accepted, refused: c.refused, completed: c.completed, failed: c.failed, pending, oldestMs,
      apiWaiting: c.offered - c.accepted - c.refused - c.lostBeforeAcceptance })
  }
  for (let i = c.completed + c.failed; i < c.accepted; i++)
    if (end*tick - (Math.abs(queue[i])-1) < s.completionMs) completeOpen++
  if (c.missingAcks && end*tick - trace.submittedMs < s.ackMs) ackOpen++
  c.pending = c.accepted - c.completed - c.failed
  c.apiWaiting = series.at(-1).apiWaiting
  c.pendingPoisha = c.pending * s.fare
  c.completedPoisha = c.completed * s.fare
  const targets = {
    acknowledgment: score(c.accepted, ack, ackOpen, 95),
    completion: score(c.accepted, complete, completeOpen, 99),
    status: score(c.status, reads.status.ok, reads.status.open, 95),
    history: score(c.history, reads.history.ok, reads.history.open, 95)
  }
  const warnings = []
  if (c.failed) warnings.push('Confirmed decline without a transfer')
  if (c.missingAcks || c.lostBeforeAcceptance) warnings.push('Missing response requires inquiry')
  if (s.policy !== 'safe') warnings.push('Isolated unsafe comparison')
  if (c.falseAcks) warnings.push('Acknowledgment without acceptance')
  if (c.unsafeWrites) warnings.push('Posting without authority')
  if (c.refused) warnings.push('Some passengers were refused')
  if (c.pending || c.apiWaiting) warnings.push('Work remains at observation end')
  if (s.outageSec) warnings.push('History can be stale during the outage')
  for (const [name, result] of Object.entries(targets))
    if (result.met === false) warnings.push(name + ' target missed')
  return { series, trace, counts: c, targets, warnings, estimate: estimate(s,c),
    admissionFraction: c.accepted/c.offered, highWater, maxAgeMs, endMs: end*tick,
    recoveryMs: clearedMs > 0 ? clearedMs - peak*tick : null }
}
