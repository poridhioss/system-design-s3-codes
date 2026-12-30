import { performance } from 'node:perf_hooks'
import { coordinator } from './connector.js'
import { lookup } from './provider.js'

// Time connector reads only. Repeated user requests never initiate new payments.
export async function wave(runs, share, delay = 15) {
  const reader = coordinator(lookup)
  const results = await Promise.all(
    runs.map(async (run) => {
      const start = performance.now()
      const result = await reader.inquire({ run, attempt: 'P17', share, delay, deadline: 5000 })
      return { ms: performance.now() - start, ok: result.state === 'captured', error: result.error }
    })
  )
  return {
    calls: reader.count(),
    requests: results.length,
    unresolved: results.filter((x) => !x.ok).length,
    latencies: results.map((x) => x.ms)
  }
}
