/**
 * benchmark_batcher.js - Progressive 3-Track Empirical Benchmark Suite
 *
 * Isolates each benchmark in a clean Node.js process so V8 heap and
 * monitorEventLoopDelay() histograms stay uncontaminated across tracks:
 *
 *   node benchmark_batcher.js queue-ops           -> Track 1: Array.shift() vs RingBuffer O(1) + V8 Slot Nulling
 *   node benchmark_batcher.js sync-vs-batch       -> Track 2: Synchronous 2 ms RTT vs Dual-Trigger EventBatcher
 *   node benchmark_batcher.js burst-backpressure  -> Track 3: Saturated 5,000-Event Burst (drop-oldest vs drop-newest)
 *   npm run benchmark                             -> Consolidated multi-track scorecard (compare)
 */

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RingBuffer } from "./RingBuffer.js";
import { EventBatcher } from "./EventBatcher.js";
import { ClickEventGenerator } from "./ClickEventGenerator.js";
import {
  createAsyncSink,
  runSynchronousBaseline,
  runBatchedWorkload
} from "./LoadSimulator.js";

const __filename = fileURLToPath(import.meta.url);

/**
 * TRACK 1: Array.shift() O(N) vs RingBuffer O(1) + V8 Slot Nulling Check
 */
function runQueueOpsBenchmark(jsonMode) {
  const backlogDepth = 30_000;
  const operations = 50_000;
  const gen = new ClickEventGenerator({ seed: 20261202 });
  const seedEvents = gen.generateBatch(backlogDepth + operations);

  // 1A. Naive Array.shift() FIFO queue at 10,000 standing backlog
  const naiveQueue = [];
  for (let i = 0; i < backlogDepth; i++) {
    naiveQueue.push(seedEvents[i]);
  }

  const shiftStart = process.hrtime.bigint();
  for (let i = 0; i < operations; i++) {
    naiveQueue.push(seedEvents[backlogDepth + i]);
    naiveQueue.shift();
  }
  const shiftMs = Number(process.hrtime.bigint() - shiftStart) / 1_000_000;
  const shiftOpsPerSec = Math.floor((operations / shiftMs) * 1000);

  // 1B. Pre-allocated RingBuffer O(1) at identical 10,000 standing backlog
  const ring = new RingBuffer(backlogDepth + 16);
  for (let i = 0; i < backlogDepth; i++) {
    ring.enqueue(seedEvents[i]);
  }

  const ringStart = process.hrtime.bigint();
  for (let i = 0; i < operations; i++) {
    ring.enqueue(seedEvents[backlogDepth + i]);
    ring.dequeue();
  }
  const ringMs = Number(process.hrtime.bigint() - ringStart) / 1_000_000;
  const ringOpsPerSec = Math.floor((operations / ringMs) * 1000);
  const speedup = Number((shiftMs / Math.max(0.001, ringMs)).toFixed(1));

  // 1C. V8 Slot Nulling Audit: drain 4,095 of 4,096 padded events
  const auditCapacity = 4096;
  const rbCleared = new RingBuffer(auditCapacity);
  const unNulledSlots = new Array(auditCapacity);
  let unNulledReadPtr = 0;

  for (let i = 0; i < auditCapacity; i++) {
    const heavyEvent = { ...seedEvents[i], padding: `ua-${i}-`.repeat(120) };
    rbCleared.enqueue(heavyEvent);
    unNulledSlots[i] = heavyEvent;
  }

  rbCleared.drainBatch(auditCapacity - 1);
  unNulledReadPtr = (unNulledReadPtr + (auditCapacity - 1)) % auditCapacity;

  const clearedNulledRefs = rbCleared.slots.filter((s) => s === undefined).length;
  const unNulledRetainedRefs = unNulledSlots.filter((s) => s !== undefined).length;

  const result = {
    track: "Track 1: Array.shift() vs RingBuffer O(1)",
    backlogDepth,
    operations,
    arrayShiftMs: Number(shiftMs.toFixed(2)),
    arrayShiftOpsPerSec: shiftOpsPerSec,
    ringBufferMs: Number(ringMs.toFixed(2)),
    ringBufferOpsPerSec: ringOpsPerSec,
    speedup,
    auditCapacity,
    clearedNulledRefs,
    unNulledRetainedRefs,
    unNulledReadPtr
  };

  if (jsonMode) {
    console.log(JSON.stringify(result));
    return result;
  }

  console.log("=".repeat(78));
  console.log("  TRACK 1: ARRAY.SHIFT() O(N) vs CIRCULAR RING BUFFER O(1)");
  console.log("=".repeat(78));
  console.log(`  Standing Backlog Depth  : ${backlogDepth.toLocaleString()} items`);
  console.log(`  Enqueue + Dequeue Cycles: ${operations.toLocaleString()} pairs`);
  console.log(`  Naive Array.shift()     : ${result.arrayShiftMs.toFixed(2)} ms (${result.arrayShiftOpsPerSec.toLocaleString()} ops/sec)`);
  console.log(`  Circular RingBuffer     : ${result.ringBufferMs.toFixed(2)} ms (${result.ringBufferOpsPerSec.toLocaleString()} ops/sec)`);
  console.log(`  Throughput Speedup      : ${result.speedup}x faster in O(1) slots`);
  console.log("-".repeat(78));
  console.log("  V8 Slot Nulling Audit (4,095 of 4,096 slots drained):");
  console.log(`  RingBuffer undefined    : ${clearedNulledRefs.toLocaleString()} slots cleared (1 active slot)`);
  console.log(`  Un-nulled Backing Array : ${unNulledRetainedRefs.toLocaleString()} live object pointers still retained`);
  console.log("=".repeat(78));
  return result;
}

/**
 * TRACK 2: Synchronous 2 ms RTT Baseline vs Decoupled Dual-Trigger EventBatcher
 */
async function runSyncVsBatchBenchmark(jsonMode) {
  const syncSampleCount = 500;
  const batchedCount = 10_000;
  const simulatedRttMs = 2;

  const gen = new ClickEventGenerator({ seed: 20261202 });
  const allEvents = gen.generateBatch(batchedCount);
  const syncEvents = allEvents.slice(0, syncSampleCount);

  // 2A. Naive Synchronous Baseline (500 sequential 2 ms sink awaits)
  const syncSink = createAsyncSink({ latencyMs: simulatedRttMs });
  const syncStats = await runSynchronousBaseline(syncEvents, syncSink.flushHandler);
  const projected10kSyncMs = Math.round((syncStats.elapsedMs / syncSampleCount) * batchedCount);

  // 2B. Decoupled RingBuffer + EventBatcher (10,000 events, maxBatchSize=200, flushInterval=50ms)
  const batchSink = createAsyncSink({ latencyMs: simulatedRttMs });
  const batcher = new EventBatcher(batchSink.flushHandler, {
    bufferCapacity: 16_384,
    maxBatchSize: 200,
    flushIntervalMs: 50,
    overflowPolicy: "drop-oldest",
    maxConcurrentFlushes: 1
  });

  // Yield every 500 events to mimic realistic concurrent event-loop arrival waves
  const batchRun = await runBatchedWorkload(allEvents, batcher, {
    yieldEvery: 500,
    yieldMs: 2
  });

  const batchSinkMetrics = batchSink.getMetrics();
  const sinkCallReductionPct = Number(
    (((batchedCount - batchSinkMetrics.callCount) / batchedCount) * 100).toFixed(2)
  );
  const reqLatencySpeedup = Number(
    (
      syncStats.requestLatencyUs.p99Us /
      Math.max(0.01, batchRun.enqueueLatencyUs.p99Us)
    ).toFixed(0)
  );

  const result = {
    track: "Track 2: Synchronous 2 ms Sink vs Dual-Trigger EventBatcher",
    simulatedRttMs,
    syncSampleCount,
    syncSampleMs: syncStats.elapsedMs,
    projected10kSyncMs,
    syncReqAvgUs: syncStats.requestLatencyUs.avgUs,
    syncReqP99Us: syncStats.requestLatencyUs.p99Us,
    syncThroughputPerSec: syncStats.throughputPerSec,
    batchedCount,
    batchedTotalMs: batchRun.elapsedMs,
    batchedEnqueueAvgUs: batchRun.enqueueLatencyUs.avgUs,
    batchedEnqueueP99Us: batchRun.enqueueLatencyUs.p99Us,
    eventLoopP99Ms: batchRun.eventLoopDelay.p99Ms,
    sinkCalls: batchSinkMetrics.callCount,
    sinkCallReductionPct,
    reqLatencySpeedup,
    deliveredEvents: batchSinkMetrics.totalDeliveredEvents,
    droppedEvents: batchRun.batcherStats.buffer.totalDropped,
    sizeTriggeredFlushes: batchRun.batcherStats.sizeTriggeredFlushes,
    timerTriggeredFlushes: batchRun.batcherStats.timerTriggeredFlushes,
    drainFlushes: batchRun.batcherStats.drainFlushes
  };

  if (jsonMode) {
    console.log(JSON.stringify(result));
    return result;
  }

  console.log("=".repeat(78));
  console.log("  TRACK 2: SYNCHRONOUS 2 ms SINK vs RING-BUFFERED MICRO-BATCHER");
  console.log("=".repeat(78));
  console.log(`  Simulated Sink RTT      : ${simulatedRttMs} ms per flush call`);
  console.log(`  [A] Synchronous Path    : ${syncSampleCount} clicks in ${syncStats.elapsedMs.toFixed(2)} ms (${syncStats.throughputPerSec.toLocaleString()} req/s)`);
  console.log(`      Sync Request P99    : ${syncStats.requestLatencyUs.p99Us.toFixed(2)} us (~${(projected10kSyncMs / 1000).toFixed(1)}s projected for 10,000 clicks)`);
  console.log(`  [B] EventBatcher Path   : ${batchedCount.toLocaleString()} clicks buffered + drained in ${batchRun.elapsedMs.toFixed(2)} ms`);
  console.log(`      Enqueue Avg / P99   : ${batchRun.enqueueLatencyUs.avgUs.toFixed(2)} us / ${batchRun.enqueueLatencyUs.p99Us.toFixed(2)} us (${reqLatencySpeedup.toLocaleString()}x faster p99)`);
  console.log(`      Event Loop Delay P99: ${batchRun.eventLoopDelay.p99Ms.toFixed(2)} ms`);
  console.log(`      Downstream Calls    : ${batchSinkMetrics.callCount} batches vs ${batchedCount.toLocaleString()} single calls (${sinkCallReductionPct}% reduction)`);
  console.log(`      Delivered / Dropped : ${batchSinkMetrics.totalDeliveredEvents.toLocaleString()} / ${result.droppedEvents}`);
  console.log("=".repeat(78));
  return result;
}

/**
 * TRACK 3: Saturated 5,000-Event Burst Against Slow 30 ms Sink (Drop Policies)
 */
async function runBurstBackpressureBenchmark(jsonMode) {
  const burstEvents = 5_000;
  const bufferCapacity = 500;
  const maxBatchSize = 100;
  const slowSinkMs = 30;

  const gen = new ClickEventGenerator({ seed: 20261202 });
  const events = gen.generateBatch(burstEvents);

  async function runPolicy(policy) {
    const sink = createAsyncSink({ latencyMs: slowSinkMs });
    const batcher = new EventBatcher(sink.flushHandler, {
      bufferCapacity,
      maxBatchSize,
      flushIntervalMs: 20,
      overflowPolicy: policy,
      maxConcurrentFlushes: 1
    });

    const run = await runBatchedWorkload(events, batcher);
    const stats = run.batcherStats;

    return {
      policy,
      burstEvents,
      bufferCapacity,
      slowSinkMs,
      elapsedMs: run.elapsedMs,
      enqueueAvgUs: run.enqueueLatencyUs.avgUs,
      enqueueP99Us: run.enqueueLatencyUs.p99Us,
      acceptedCount: stats.buffer.enqueuedCount,
      flushedCount: stats.totalFlushedEvents,
      droppedOldest: stats.buffer.droppedOldest,
      droppedNewest: stats.buffer.droppedNewest,
      totalDropped: stats.buffer.totalDropped,
      peakSize: stats.buffer.peakSize,
      sinkCalls: sink.getMetrics().callCount
    };
  }

  const dropOldest = await runPolicy("drop-oldest");
  const dropNewest = await runPolicy("drop-newest");

  const result = {
    track: "Track 3: Extreme Burst Backpressure (Slow 30 ms Sink)",
    burstEvents,
    bufferCapacity,
    slowSinkMs,
    dropOldest,
    dropNewest
  };

  if (jsonMode) {
    console.log(JSON.stringify(result));
    return result;
  }

  console.log("=".repeat(78));
  console.log("  TRACK 3: EXTREME BURST BACKPRESSURE (5,000 CLICKS / 500-SLOT RING)");
  console.log("=".repeat(78));
  console.log(`  Burst Volume / Capacity : ${burstEvents.toLocaleString()} events / ${bufferCapacity} slots (${slowSinkMs} ms slow sink)`);
  console.log(`  [drop-oldest] Peak RAM  : ${dropOldest.peakSize}/${bufferCapacity} slots | Enqueue P99: ${dropOldest.enqueueP99Us.toFixed(2)} us`);
  console.log(`                Flushed   : ${dropOldest.flushedCount.toLocaleString()} | Evicted Oldest: ${dropOldest.droppedOldest.toLocaleString()}`);
  console.log(`  [drop-newest] Peak RAM  : ${dropNewest.peakSize}/${bufferCapacity} slots | Enqueue P99: ${dropNewest.enqueueP99Us.toFixed(2)} us`);
  console.log(`                Flushed   : ${dropNewest.flushedCount.toLocaleString()} | Shed Newest   : ${dropNewest.droppedNewest.toLocaleString()}`);
  console.log("=".repeat(78));
  return result;
}

function invokeIsolatedTrack(trackName) {
  const stdout = execFileSync(process.execPath, [__filename, trackName, "--json"], {
    encoding: "utf8"
  });
  const lines = stdout.trim().split("\n");
  return JSON.parse(lines[lines.length - 1]);
}

function runCompare() {
  console.log("=".repeat(80));
  console.log("  UNIFIED EVENT BATCHING BENCHMARK SCORECARD (ISOLATED PROCESSES)");
  console.log("=".repeat(80));
  console.log("  Running Tracks 1, 2, and 3 in separate V8 processes for clean metrics...\n");

  const t1 = invokeIsolatedTrack("queue-ops");
  const t2 = invokeIsolatedTrack("sync-vs-batch");
  const t3 = invokeIsolatedTrack("burst-backpressure");

  console.log("  [1] DATA STRUCTURE & V8 MEMORY HYGIENE (30,000-ITEM BACKLOG, 50K OPS)");
  console.log(`      Naive Array.shift()       : ${t1.arrayShiftMs.toFixed(2)} ms (${t1.arrayShiftOpsPerSec.toLocaleString()} ops/sec)`);
  console.log(`      Circular RingBuffer O(1)  : ${t1.ringBufferMs.toFixed(2)} ms (${t1.ringBufferOpsPerSec.toLocaleString()} ops/sec, ${t1.speedup}x faster)`);
  console.log(`      Slot Nulling Audit (4,095): ${t1.clearedNulledRefs.toLocaleString()} cleared vs ${t1.unNulledRetainedRefs.toLocaleString()} leaked pointers`);
  console.log("");
  console.log("  [2] REQUEST-PATH PROTECTION (10,000 CLICKS / 2 ms SIMULATED SINK RTT)");
  console.log(`      Synchronous Sequential P99: ${t2.syncReqP99Us.toFixed(2)} us (~${(t2.projected10kSyncMs / 1000).toFixed(1)}s projected for 10,000 calls)`);
  console.log(`      EventBatcher Enqueue P99  : ${t2.batchedEnqueueP99Us.toFixed(2)} us (${t2.reqLatencySpeedup.toLocaleString()}x faster fast-path)`);
  console.log(`      Event Loop Delay P99      : ${t2.eventLoopP99Ms.toFixed(2)} ms`);
  console.log(`      Sink Call Reduction       : ${t2.sinkCalls} batches vs ${t2.batchedCount.toLocaleString()} calls (${t2.sinkCallReductionPct}% reduction, ${t2.droppedEvents} dropped)`);
  console.log("");
  console.log("  [3] BOUNDED BURST BACKPRESSURE (5,000 CLICKS / 500 SLOTS / 30 ms SINK)");
  console.log(`      drop-oldest               : Flushed ${t3.dropOldest.flushedCount.toLocaleString()} | Evicted ${t3.dropOldest.droppedOldest.toLocaleString()} oldest | Peak ${t3.dropOldest.peakSize}/${t3.bufferCapacity}`);
  console.log(`      drop-newest               : Flushed ${t3.dropNewest.flushedCount.toLocaleString()} | Shed    ${t3.dropNewest.droppedNewest.toLocaleString()} newest | Peak ${t3.dropNewest.peakSize}/${t3.bufferCapacity}`);
  console.log("=".repeat(80));
}

const command = process.argv[2] || "compare";
const jsonMode = process.argv.includes("--json");

if (command === "queue-ops") {
  runQueueOpsBenchmark(jsonMode);
} else if (command === "sync-vs-batch") {
  await runSyncVsBatchBenchmark(jsonMode);
} else if (command === "burst-backpressure") {
  await runBurstBackpressureBenchmark(jsonMode);
} else if (command === "compare") {
  runCompare();
} else {
  console.error(`Unknown benchmark subcommand: ${command}`);
  console.error("Usage: node benchmark_batcher.js [queue-ops|sync-vs-batch|burst-backpressure|compare]");
  process.exit(1);
}
