import { setTimeout as wait } from 'node:timers/promises'
import { lookup, account } from './provider.js'

// Share only overlapping reads in this worker. No settled result is cached.
export function coordinator(read = lookup) {
  const active = new Map()
  let calls = 0
  function inquire({
    run,
    attempt,
    ref,
    scope = account,
    share = true,
    delay = 0,
    deadline = 2000
  }) {
    const key = JSON.stringify([scope, run, attempt, ref ?? null])
    if (share && active.has(key)) return active.get(key)
    const timer = new AbortController()
    calls++
    const request = (async () => {
      if (delay) await wait(delay, undefined, { signal: timer.signal })
      return read(run, attempt, ref, scope)
    })()
    const timeout = wait(deadline, { error: 'timeout' }, { signal: timer.signal })
    const result = Promise.race([request, timeout]).finally(() => {
      timer.abort()
      if (share) active.delete(key)
    })
    if (share) active.set(key, result)
    return result
  }
  return { inquire, count: () => calls }
}
