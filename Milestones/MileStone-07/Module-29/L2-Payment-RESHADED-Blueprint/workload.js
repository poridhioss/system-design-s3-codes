import { readFileSync } from 'node:fs'

export const baseline = Object.freeze(JSON.parse(readFileSync(new URL('./baseline.json', import.meta.url))))
export const ranges = {}
function group(keys, min, max) {
  for (const key of keys.split(' ')) ranges[key] = [min, max]
}
group('declineSelected', 0, 1)
group('seed', 0, 2147483647)
group('fare', 1, 100000000)
group('intents selected', 1, 100000)
group('peakIntents queueLimit', 0, 100000)
group('durationSec', 2, 600)
group('peakSec', 1, 599)
group('outageStartSec outageSec', 0, 900)
group('drainSec', 0, 300)
group('sharePct retryPct statusPct historyPct', 0, 100)
group('apiUnitsPerSec postingUnitsPerSec', 1, 100000)
group('submitCost retryCost statusCost historyCost postingCost', 1, 100)
group('ackMs completionMs historyMs statusMs', 1, 60000)
group('paymentDays entryDays attemptDays', 1, 3650)
group('copies', 1, 5)
group('paymentBytes attemptBytes entryBytes indexBytesPerRow requestBytes responseBytes', 1, 65536)
export const choices = {
  sectorMonth: ['2025-06', '2025-12'],
  loss: ['none', 'beforeAcceptance', 'afterCommit'],
  policy: ['safe', 'ackBeforeSave', 'writeWithoutAuthority']
}
export class InputError extends Error {}
export function validate(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s) ||
      Object.keys(s).length !== Object.keys(baseline).length) throw new InputError('Expected a complete scenario')
  for (const [k, value] of Object.entries(baseline)) {
    const v = s[k]
    const valid = ranges[k] ? Number.isSafeInteger(v) && v >= ranges[k][0] && v <= ranges[k][1]
      : choices[k] ? choices[k].includes(v) : v === value
    if (!valid) throw new InputError('Invalid field: ' + k)
  }
  if (s.selected > s.intents || s.peakIntents > s.intents || s.peakSec >= s.durationSec ||
      s.outageStartSec + s.outageSec > s.durationSec + s.drainSec)
    throw new InputError('Inconsistent schedule or selected intent')
  return s
}

export function estimate(s, c) {
  const [volume, days] = s.sectorMonth === '2025-06' ? [795e6, 30] : [931e6, 31]
  const sectorPerSec = volume / (days * 86400)
  const rows = { payment: c.accepted, attempt: c.attempts, entry: 2 * c.completed }
  let dataBytes = 0, indexBytes = 0, retainedBytes = 0
  for (const [type, count] of Object.entries(rows)) {
    dataBytes += count * s[type + 'Bytes']
    indexBytes += count * s.indexBytesPerRow
    retainedBytes += count * (s[type + 'Bytes'] + s.indexBytesPerRow) * s[type + 'Days'] * s.copies
  }
  const requests = c.attempts + c.status + c.history
  return { sectorPerSec, sharePerSec: sectorPerSec * s.sharePct / 100, rows, dataBytes, indexBytes,
    saleBytesWithCopies: (dataBytes + indexBytes) * s.copies,
    retainedBytesAtOneSalePerDay: retainedBytes, offeredRequestBytes: requests * s.requestBytes,
    responseBudgetBytes: requests * s.responseBytes }
}
