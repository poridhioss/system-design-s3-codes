import { simulate } from './simulation.js'
import { InputError } from './workload.js'

export function investigate(scenario, view, atMs) {
  const { trace, endMs } = simulate(scenario)
  if (!['screen', 'inquiry', 'history'].includes(view) ||
      !Number.isSafeInteger(atMs) || atMs < 0 || atMs > endMs) throw new InputError('Invalid observation')
  const oldAt = scenario.outageStartSec * 1000
  const offline = atMs >= oldAt && atMs < oldAt + scenario.outageSec * 1000
  const result = { reference: trace.reference, view, atMs }
  const seen = (when, limit = atMs) => when !== null && when <= limit
  if (!seen(trace.submittedMs)) return { ...result, state: 'not submitted' }
  if (view === 'screen') {
    const state = seen(trace.acknowledgedMs) ? 'accepted' : seen(trace.refusedMs) ? 'refused'
      : atMs - trace.submittedMs >= scenario.ackMs ? 'timeout' : 'waiting'
    return { ...result, state }
  }
  if (offline && view === 'inquiry') return { ...result, state: 'unknown' }
  const asOfMs = offline ? oldAt : atMs
  const posted = seen(trace.committedMs, asOfMs)
  const state = posted ? 'posted' : view === 'history' ? 'no visible entry'
    : seen(trace.declinedMs) ? 'declined' : seen(trace.acceptedMs) ? 'pending' : 'no accepted record'
  return { ...result, state, asOfMs, stale: offline,
    ...(posted ? { payerPoisha: -trace.fare, recipientPoisha: trace.fare, currency: 'BDT' } : {}) }
}

export function design(scenario) {
  const { series, ...report } = simulate(scenario)
  const { counts: c } = report
  const assumptions = {
    sector: 'Bangladesh Bank, Payment Systems Report 2025, Appendix 12. Monthly MFS volume in millions.',
    sale: 'Fictional ticket release. One intent per passenger. Retention assumes one identical sale per day.',
    rates: 'Illustrative work units per second. One attempt record per submission including retries.',
    money: 'Whole BDT poisha. Two account entries per completed transfer.',
    authority: 'Single posting authority. Safe policy pauses writes and refuses new acceptance during an outage.',
    retries: 'Extra attempts reuse an intent. No additional financial effect.',
    observation: '10 ms intervals. Deadlines start at first submission. Unknown and late replies remain visible.'
  }
  const summary = [
    'Gabtoli ticket office | ' + scenario.model,
    'Offered ' + c.offered + ', accepted ' + c.accepted + ', completed ' + c.completed,
    'Policy ' + scenario.policy + ', admission cap ' + (scenario.queueLimit || 'unlimited'),
    'Confirmed failures ' + c.failed + ', lost before acceptance ' + c.lostBeforeAcceptance,
    'Unfinished ' + c.pending + ', waiting for API ' + c.apiWaiting + ', refused ' + c.refused,
    ...Object.entries(report.targets).map(([key, v]) =>
      key + ': ' + v.onTime + '/' + v.total + ' on time, ' + v.open + ' still open'),
    'Peak queue ' + report.highWater + ', oldest wait sampled ' + report.maxAgeMs + ' ms',
    'Retained bytes at one sale/day ' + report.estimate.retainedBytesAtOneSalePerDay,
    'Deadline budgets (ms): acknowledgment ' + scenario.ackMs + ', completion ' + scenario.completionMs +
      ', status ' + scenario.statusMs + ', history ' + scenario.historyMs,
    ...Object.values(assumptions),
    ...report.warnings
  ].join('\n')
  return { scenario, assumptions, summary, report }
}
