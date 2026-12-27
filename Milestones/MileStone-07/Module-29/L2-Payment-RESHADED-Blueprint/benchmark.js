import { spawnSync } from 'node:child_process'
import { baseline } from './workload.js'
import { simulate } from './simulation.js'

const cases = {
  baseline,
  mixed: { ...baseline, retryPct: 50, statusPct: 100, historyPct: 30, outageStartSec: 12, outageSec: 8 },
  limit: { ...baseline, durationSec: 600, drainSec: 300, intents: 100000, peakIntents: 50000,
    retryPct: 100, statusPct: 100, historyPct: 100, apiUnitsPerSec: 1 }
}
const name = process.argv[2]
if (!name) {
  for (const key of Object.keys(cases)) {
    const child = spawnSync(process.execPath, [process.argv[1], key], { stdio: 'inherit' })
    if (child.status !== 0) throw child.error ?? new Error('Failed run ' + key)
  }
} else {
  const scenario = cases[name]
  const run = () => JSON.stringify(simulate(scenario)).length
  run()
  const times = []
  let bytes
  for (let i = 0; i < 15; i++) {
    const start = performance.now()
    bytes = run()
    times.push(performance.now() - start)
  }
  times.sort((a,b) => a-b)
  console.log(JSON.stringify({ name, runs: times.length, medianMs: times[7], maxMs: times.at(-1),
    peakRssKiB: process.resourceUsage().maxRSS, bytes }))
}
