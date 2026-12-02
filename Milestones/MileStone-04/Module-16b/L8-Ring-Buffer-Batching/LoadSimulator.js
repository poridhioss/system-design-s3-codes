/**
 * LoadSimulator.js - Downstream Latency Sink & Event-Loop Delay Profiler
 *
 * Simulates realistic network round-trip delays (e.g., 2 ms Cloud Redis RTT or
 * 30 ms degraded downstream sinks) and wraps workloads with Node.js native
 * monitorEventLoopDelay() histograms to verify request-path isolation.
 */

import { monitorEventLoopDelay } from "node:perf_hooks";

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Computes average and percentile latency (microseconds) over sorted or raw samples.
 * @param {Float64Array|number[]} samplesUs
 */
export function summarizeLatenciesUs(samplesUs) {
  if (!samplesUs || samplesUs.length === 0) {
    return { avgUs: 0, p50Us: 0, p99Us: 0, maxUs: 0 };
  }

  const sorted = Float64Array.from(samplesUs).sort();
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i];
  }

  const p50Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.5));
  const p99Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99));

  return {
    avgUs: Number((sum / sorted.length).toFixed(2)),
    p50Us: Number(sorted[p50Idx].toFixed(2)),
    p99Us: Number(sorted[p99Idx].toFixed(2)),
    maxUs: Number(sorted[sorted.length - 1].toFixed(2))
  };
}

/**
 * Creates a simulated async downstream sink (modeling pipelined Redis or OLAP writes).
 * @param {Object} [options]
 * @param {number} [options.latencyMs=2] Simulated network RTT per flush call
 * @param {number} [options.failEvery=0] Throw transient error every Nth call (0 disables)
 */
export function createAsyncSink(options = {}) {
  const latencyMs = options.latencyMs ?? 2;
  const failEvery = options.failEvery ?? 0;

  let callCount = 0;
  let totalEventsReceived = 0;
  let totalDeliveredEvents = 0;
  let errorCount = 0;
  const batchSizes = [];

  async function flushHandler(batch) {
    callCount++;
    totalEventsReceived += batch.length;
    batchSizes.push(batch.length);

    if (latencyMs > 0) {
      await delay(latencyMs);
    }

    if (failEvery > 0 && callCount % failEvery === 0) {
      errorCount++;
      throw new Error(`Simulated transient sink error on call #${callCount}`);
    }

    totalDeliveredEvents += batch.length;
    return { ok: true, count: batch.length };
  }

  function getMetrics() {
    return {
      callCount,
      totalEventsReceived,
      totalDeliveredEvents,
      errorCount,
      batchSizes
    };
  }

  return { flushHandler, getMetrics };
}

/**
 * Executes an async function while recording Node.js event-loop delay statistics.
 * @param {Function} fn
 * @param {number} [resolutionMs=10]
 */
export async function measureEventLoop(fn, resolutionMs = 10) {
  const histogram = monitorEventLoopDelay({ resolution: resolutionMs });
  histogram.enable();

  const startNs = process.hrtime.bigint();
  let result;
  try {
    result = await fn();
  } finally {
    histogram.disable();
  }
  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;

  const toMs = (ns) => (Number.isFinite(ns) && ns > 0 ? Number((ns / 1e6).toFixed(2)) : 0);

  return {
    result,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    eventLoopDelay: {
      minMs: toMs(histogram.min),
      meanMs: toMs(histogram.mean),
      p99Ms: toMs(histogram.percentile(99)),
      maxMs: toMs(histogram.max)
    }
  };
}

/**
 * Naive blocking baseline: waits sequentially for the downstream sink per request.
 * @param {Array<Object>} events
 * @param {Function} sinkHandler
 */
export async function runSynchronousBaseline(events, sinkHandler) {
  const latenciesUs = new Float64Array(events.length);

  const measured = await measureEventLoop(async () => {
    for (let i = 0; i < events.length; i++) {
      const t0 = process.hrtime.bigint();
      await sinkHandler([events[i]], { trigger: "sync", batchNumber: i + 1 });
      latenciesUs[i] = Number(process.hrtime.bigint() - t0) / 1000;
    }
  });

  return {
    eventsProcessed: events.length,
    elapsedMs: measured.elapsedMs,
    throughputPerSec: Math.floor((events.length / Math.max(0.001, measured.elapsedMs)) * 1000),
    requestLatencyUs: summarizeLatenciesUs(latenciesUs),
    eventLoopDelay: measured.eventLoopDelay
  };
}

/**
 * Non-blocking batched workload: pushes events into EventBatcher on the fast path,
 * then drains cleanly on shutdown.
 * @param {Array<Object>} events
 * @param {import("./EventBatcher.js").EventBatcher} batcher
 * @param {Object} [options]
 * @param {number} [options.yieldEvery=0] Yield back to the event loop every N events to simulate paced traffic
 * @param {number} [options.yieldMs=1] Milliseconds to wait per yield checkpoint
 */
export async function runBatchedWorkload(events, batcher, options = {}) {
  const yieldEvery = options.yieldEvery ?? 0;
  const yieldMs = options.yieldMs ?? 1;
  const enqueueLatenciesUs = new Float64Array(events.length);

  batcher.start();

  const measured = await measureEventLoop(async () => {
    for (let i = 0; i < events.length; i++) {
      const t0 = process.hrtime.bigint();
      batcher.enqueue(events[i]);
      enqueueLatenciesUs[i] = Number(process.hrtime.bigint() - t0) / 1000;

      if (yieldEvery > 0 && (i + 1) % yieldEvery === 0) {
        await delay(yieldMs);
      }
    }

    await batcher.shutdown();
  });

  return {
    eventsSubmitted: events.length,
    elapsedMs: measured.elapsedMs,
    throughputPerSec: Math.floor((events.length / Math.max(0.001, measured.elapsedMs)) * 1000),
    enqueueLatencyUs: summarizeLatenciesUs(enqueueLatenciesUs),
    eventLoopDelay: measured.eventLoopDelay,
    batcherStats: batcher.getStats()
  };
}

export default {
  delay,
  summarizeLatenciesUs,
  createAsyncSink,
  measureEventLoop,
  runSynchronousBaseline,
  runBatchedWorkload
};
