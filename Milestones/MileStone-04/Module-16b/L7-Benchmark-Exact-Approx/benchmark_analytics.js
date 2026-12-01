/**
 * benchmark_analytics.js - Progressive 3-Way Analytics Benchmark Suite
 *
 * Isolates each architecture in its own clean Node.js process so V8 heap
 * measurements remain uncontaminated across tracks:
 *
 *   node benchmark_analytics.js exact        -> Track 1: In-Process Exact Map + Set
 *   node benchmark_analytics.js approx       -> Track 2: Local TopKTracker + HyperLogLog(14)
 *   node benchmark_analytics.js redis:rtt    -> Track 3A: Unpipelined Single-Await RTT Probe
 *   node benchmark_analytics.js redis:exact  -> Track 3B: Pipelined Redis HINCRBY + SADD
 *   node benchmark_analytics.js redis:hll    -> Track 3C: Pipelined Redis PFADD + PFCOUNT
 *   node benchmark_analytics.js redis        -> Runs Track 3A -> 3B -> 3C sequentially
 *   npm run benchmark                        -> Unified 3-way side-by-side scorecard (compare)
 */

import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRedisClient, REDIS_HOST, REDIS_PORT } from "./redisClient.js";
import { ensureLogFile, DEFAULT_LOG_FILE } from "./LogGenerator.js";
import { streamAccessLogs } from "./LogStreamer.js";
import { TopKTracker } from "./TopKTracker.js";
import { HyperLogLog } from "./HyperLogLog.js";

const __filename = fileURLToPath(import.meta.url);
const BATCH_SIZE = 5000;
const TOP_K = 10;

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

async function probeRedisKeyMemory(redis, key) {
  try {
    const usage = await redis.memory("USAGE", key);
    if (typeof usage === "number") {
      return { bytes: usage, metric: "MEMORY USAGE" };
    }
  } catch {
    // Some managed Redis ACLs restrict MEMORY command; probe payload length via STRLEN if string
  }

  try {
    const type = await redis.type(key);
    if (type === "string") {
      const len = await redis.strlen(key);
      return { bytes: Number(len) || 0, metric: "STRLEN" };
    }
  } catch {
    // Ignore secondary probe failure
  }

  return { bytes: null, metric: "unavailable" };
}

/**
 * Computes exact reference Top-10 URLs and true unique visitor count from disk.
 * Invoked only after target track memory is already captured.
 */
async function computeExactGroundTruth() {
  const urlMap = new Map();
  const ipSet = new Set();

  await streamAccessLogs(
    DEFAULT_LOG_FILE,
    async (batch) => {
      for (let i = 0; i < batch.length; i++) {
        const { url, ip } = batch[i];
        urlMap.set(url, (urlMap.get(url) || 0) + 1);
        ipSet.add(ip);
      }
    },
    { batchSize: BATCH_SIZE }
  );

  const top10 = [...urlMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_K)
    .map(([url, count]) => ({ url, count }));

  return {
    distinctUrls: urlMap.size,
    distinctVisitors: ipSet.size,
    top10
  };
}

/**
 * TRACK 1: In-Process Exact Baseline (JavaScript Map + Set)
 */
async function runExactBaseline(jsonMode) {
  ensureLogFile(DEFAULT_LOG_FILE);

  const exactUrls = new Map();
  const exactVisitors = new Set();

  // Warm up stream parser path slightly and snapshot clean baseline memory
  const memBefore = process.memoryUsage();
  let engineUpdateNs = 0n;

  const streamStats = await streamAccessLogs(
    DEFAULT_LOG_FILE,
    async (batch) => {
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < batch.length; i++) {
        const { url, ip } = batch[i];
        exactUrls.set(url, (exactUrls.get(url) || 0) + 1);
        exactVisitors.add(ip);
      }
      engineUpdateNs += process.hrtime.bigint() - t0;
    },
    { batchSize: BATCH_SIZE }
  );

  const memAfter = process.memoryUsage();
  const heapDeltaBytes = Math.max(0, memAfter.heapUsed - memBefore.heapUsed);
  const estimatedStructBytes = exactUrls.size * 96 + exactVisitors.size * 80;
  const engineUpdateMs = Number(engineUpdateNs) / 1_000_000;
  const engineOpsPerSec = Math.floor((streamStats.validEvents / engineUpdateMs) * 1000);
  const streamOpsPerSec = Math.floor((streamStats.validEvents / streamStats.elapsedMs) * 1000);

  const sortedTop10 = [...exactUrls.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_K)
    .map(([url, count]) => ({ url, count }));

  const result = {
    track: "Track 1: Exact In-Memory Baseline (Map + Set)",
    events: streamStats.validEvents,
    distinctUrls: exactUrls.size,
    distinctVisitors: exactVisitors.size,
    streamElapsedMs: Number(streamStats.elapsedMs.toFixed(2)),
    engineUpdateMs: Number(engineUpdateMs.toFixed(2)),
    streamOpsPerSec,
    engineOpsPerSec,
    heapDeltaBytes,
    estimatedStructBytes,
    top10: sortedTop10
  };

  if (jsonMode) {
    console.log(JSON.stringify(result));
    return result;
  }

  console.log("=".repeat(78));
  console.log("  TRACK 1: IN-PROCESS EXACT BASELINE (JAVASCRIPT MAP + SET)");
  console.log("=".repeat(78));
  console.log(`  Events Processed       : ${result.events.toLocaleString()} NDJSON lines`);
  console.log(`  Distinct URLs (Map)    : ${result.distinctUrls.toLocaleString()} keys`);
  console.log(`  Distinct IPs (Set)     : ${result.distinctVisitors.toLocaleString()} unique visitors`);
  console.log(`  Stream Pipeline Time   : ${result.streamElapsedMs.toFixed(2)} ms (${result.streamOpsPerSec.toLocaleString()} events/sec)`);
  console.log(`  Pure Map+Set Update    : ${result.engineUpdateMs.toFixed(2)} ms (${result.engineOpsPerSec.toLocaleString()} events/sec)`);
  console.log(`  V8 Heap Growth (Live)  : ${formatMB(result.heapDeltaBytes)}`);
  console.log(`  Estimated Map+Set RAM  : ${formatMB(result.estimatedStructBytes)}`);
  console.log("-".repeat(78));
  console.log("  Exact Top 5 URLs:");
  for (let i = 0; i < 5; i++) {
    const entry = sortedTop10[i];
    console.log(`    #${i + 1} ${entry.url.padEnd(28)} -> ${entry.count.toLocaleString()} hits`);
  }
  console.log("=".repeat(78));
  return result;
}

/**
 * TRACK 2: In-Process Approximate Sketches (Count-Min Sketch + HyperLogLog)
 */
async function runApproxSketches(jsonMode) {
  ensureLogFile(DEFAULT_LOG_FILE);

  const memBefore = process.memoryUsage();
  const topKTracker = new TopKTracker(TOP_K, 0.001, 0.01, true);
  const localHll = new HyperLogLog(14);
  let engineUpdateNs = 0n;

  const streamStats = await streamAccessLogs(
    DEFAULT_LOG_FILE,
    async (batch) => {
      const t0 = process.hrtime.bigint();
      for (let i = 0; i < batch.length; i++) {
        const { url, ip } = batch[i];
        topKTracker.process(url, 1);
        localHll.add(ip);
      }
      engineUpdateNs += process.hrtime.bigint() - t0;
    },
    { batchSize: BATCH_SIZE }
  );

  // Lock memory snapshot before verifying against exact ground truth
  const memAfter = process.memoryUsage();
  const heapDeltaBytes = Math.max(0, memAfter.heapUsed - memBefore.heapUsed);
  const arrayBuffersDeltaBytes = Math.max(0, memAfter.arrayBuffers - memBefore.arrayBuffers);

  const cmsBytes = topKTracker.getMemoryUsage();
  const hllBytes = localHll.getMemoryUsage();
  const totalTypedBytes = cmsBytes + hllBytes;
  const engineUpdateMs = Number(engineUpdateNs) / 1_000_000;
  const engineOpsPerSec = Math.floor((streamStats.validEvents / engineUpdateMs) * 1000);
  const streamOpsPerSec = Math.floor((streamStats.validEvents / streamStats.elapsedMs) * 1000);
  const estimatedUniques = localHll.count();
  const approxTop10 = topKTracker.getTopK();

  // Compute accuracy against deterministic truth post-measurement
  const truth = await computeExactGroundTruth();
  const trueTopKeys = new Set(truth.top10.map((t) => t.url));
  const topKMatches = approxTop10.filter((entry) => trueTopKeys.has(entry.key)).length;
  const topKRecallPct = Number(((topKMatches / TOP_K) * 100).toFixed(1));

  let cmsErrorSum = 0;
  let cmsMaxErr = 0;
  const truthLookup = new Map(truth.top10.map((t) => [t.url, t.count]));
  for (const entry of approxTop10) {
    const exact = truthLookup.get(entry.key);
    if (exact !== undefined) {
      const diff = entry.count - exact;
      cmsErrorSum += diff;
      if (diff > cmsMaxErr) cmsMaxErr = diff;
    }
  }

  const hllErrorPct = Number(
    ((Math.abs(estimatedUniques - truth.distinctVisitors) / truth.distinctVisitors) * 100).toFixed(3)
  );

  const result = {
    track: "Track 2: Local Approximate Sketches (CMS + HyperLogLog)",
    events: streamStats.validEvents,
    streamElapsedMs: Number(streamStats.elapsedMs.toFixed(2)),
    engineUpdateMs: Number(engineUpdateMs.toFixed(2)),
    streamOpsPerSec,
    engineOpsPerSec,
    cmsBytes,
    hllBytes,
    totalTypedBytes,
    arrayBuffersDeltaBytes,
    heapDeltaBytes,
    trueVisitors: truth.distinctVisitors,
    estimatedVisitors: estimatedUniques,
    hllErrorPct,
    topKMatches,
    topKRecallPct,
    cmsTop10TotalError: cmsErrorSum,
    cmsTop10MaxError: cmsMaxErr,
    top5: approxTop10.slice(0, 5).map((item) => ({
      url: item.key,
      estimate: item.count,
      exact: truthLookup.get(item.key) ?? null
    }))
  };

  if (jsonMode) {
    console.log(JSON.stringify(result));
    return result;
  }

  console.log("=".repeat(78));
  console.log("  TRACK 2: IN-PROCESS APPROXIMATE SKETCHES (CMS + HYPERLOGLOG)");
  console.log("=".repeat(78));
  console.log(`  Events Processed       : ${result.events.toLocaleString()} NDJSON lines`);
  console.log(`  Stream Pipeline Time   : ${result.streamElapsedMs.toFixed(2)} ms (${result.streamOpsPerSec.toLocaleString()} events/sec)`);
  console.log(`  Pure Sketch Update     : ${result.engineUpdateMs.toFixed(2)} ms (${result.engineOpsPerSec.toLocaleString()} events/sec)`);
  console.log(`  Count-Min Sketch RAM   : ${formatKB(result.cmsBytes)} (5 x 2,719 Uint32Array)`);
  console.log(`  HyperLogLog(14) RAM    : ${formatKB(result.hllBytes)} (16,384 Uint8Array registers)`);
  console.log(`  Combined Sketch Buffer : ${formatKB(result.totalTypedBytes)} (Fixed O(1) retained RAM)`);
  console.log(`  Temp Parse V8 Heap     : ${formatMB(result.heapDeltaBytes)} (transient JSON batch sweep)`);
  console.log("-".repeat(78));
  console.log("  Accuracy Verification Against Ground Truth:");
  console.log(`    True Unique Visitors : ${result.trueVisitors.toLocaleString()}`);
  console.log(`    HLL Estimate         : ${result.estimatedVisitors.toLocaleString()} (Error: ${result.hllErrorPct}%)`);
  console.log(`    Top-10 Recall        : ${result.topKRecallPct}% (${result.topKMatches}/${TOP_K} heavy hitters captured)`);
  console.log(`    Top-10 Total CMS Err : +${result.cmsTop10TotalError.toLocaleString()} counts (Max single URL error: +${result.cmsTop10MaxError})`);
  console.log("  Top 5 URLs (CMS Estimate vs Exact):");
  for (let i = 0; i < result.top5.length; i++) {
    const row = result.top5[i];
    const diff = row.exact !== null ? `+${row.estimate - row.exact}` : "n/a";
    console.log(`    #${i + 1} ${row.url.padEnd(28)} -> Est: ${String(row.estimate).padStart(6)} | Exact: ${String(row.exact).padStart(6)} (${diff})`);
  }
  console.log("=".repeat(78));
  return result;
}

/**
 * TRACK 3A: Unpipelined Single-Await Cloud Redis RTT Probe
 */
async function runRedisRttProbe(jsonMode) {
  ensureLogFile(DEFAULT_LOG_FILE);
  const redis = createRedisClient();
  const key = "bench:l7:rtt:probe";
  const sampleCount = 100;

  try {
    await redis.connect();
    await redis.del(key);

    // Warm up TCP socket with a single PING
    await redis.ping();

    const latenciesMs = new Array(sampleCount);
    const totalStartNs = process.hrtime.bigint();

    for (let i = 0; i < sampleCount; i++) {
      const t0 = process.hrtime.bigint();
      await redis.pfadd(key, `45.1.0.${i}`);
      latenciesMs[i] = Number(process.hrtime.bigint() - t0) / 1_000_000;
    }

    const totalMs = Number(process.hrtime.bigint() - totalStartNs) / 1_000_000;
    await redis.del(key);

    const sorted = [...latenciesMs].sort((a, b) => a - b);
    const avgMs = totalMs / sampleCount;
    const p95Ms = sorted[Math.floor(sampleCount * 0.95)];
    const opsPerSec = Math.floor((sampleCount / totalMs) * 1000);
    const extrapolated500kSeconds = (avgMs * 500_000) / 1000;

    const result = {
      track: "Track 3A: Unpipelined Cloud Redis RTT Probe",
      redisHost: `${REDIS_HOST}:${REDIS_PORT}`,
      sequentialCalls: sampleCount,
      totalMs: Number(totalMs.toFixed(2)),
      avgRttMs: Number(avgMs.toFixed(3)),
      p95RttMs: Number(p95Ms.toFixed(3)),
      opsPerSec,
      extrapolated500kSeconds: Number(extrapolated500kSeconds.toFixed(1)),
      extrapolated500kMinutes: Number((extrapolated500kSeconds / 60).toFixed(2))
    };

    if (jsonMode) {
      console.log(JSON.stringify(result));
      return result;
    }

    console.log("=".repeat(78));
    console.log("  TRACK 3A: CLOUD REDIS UNPIPELINED NETWORK RTT WALL");
    console.log("=".repeat(78));
    console.log(`  Target Redis           : ${result.redisHost}`);
    console.log(`  Sequential PFADD Calls : ${result.sequentialCalls} individual awaits`);
    console.log(`  Total Probe Duration   : ${result.totalMs.toFixed(2)} ms`);
    console.log(`  Average Network RTT    : ${result.avgRttMs.toFixed(3)} ms/op (p95: ${result.p95RttMs.toFixed(3)} ms)`);
    console.log(`  Unpipelined Throughput : ${result.opsPerSec.toLocaleString()} ops/sec`);
    console.log(`  500k Unbatched Est.    : ~${result.extrapolated500kSeconds.toLocaleString()} sec (~${result.extrapolated500kMinutes} min)`);
    console.log("=".repeat(78));
    return result;
  } finally {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  }
}

/**
 * TRACK 3B: Pipelined Redis Exact Storage (HINCRBY Hash + Variadic SADD Set)
 */
async function runRedisExact(jsonMode) {
  ensureLogFile(DEFAULT_LOG_FILE);
  const redis = createRedisClient();
  const urlHashKey = "bench:l7:urls:exact";
  const visitorSetKey = "bench:l7:visitors:exact";

  try {
    await redis.connect();
    await redis.del(urlHashKey, visitorSetKey);

    let pureRedisNs = 0n;
    let batches = 0;

    const streamStats = await streamAccessLogs(
      DEFAULT_LOG_FILE,
      async (batch) => {
        batches++;
        const ips = new Array(batch.length);
        const t0 = process.hrtime.bigint();
        const pipe = redis.pipeline();

        for (let i = 0; i < batch.length; i++) {
          pipe.hincrby(urlHashKey, batch[i].url, 1);
          ips[i] = batch[i].ip;
        }
        pipe.sadd(visitorSetKey, ...ips);

        const execResults = await pipe.exec();
        for (const [err] of execResults) {
          if (err) throw err;
        }
        pureRedisNs += process.hrtime.bigint() - t0;
      },
      { batchSize: BATCH_SIZE }
    );

    const [distinctVisitors, distinctUrls, hashMem, setMem] = await Promise.all([
      redis.scard(visitorSetKey),
      redis.hlen(urlHashKey),
      probeRedisKeyMemory(redis, urlHashKey),
      probeRedisKeyMemory(redis, visitorSetKey)
    ]);

    const pureRedisMs = Number(pureRedisNs) / 1_000_000;
    const pipelineOpsPerSec = Math.floor((streamStats.validEvents / pureRedisMs) * 1000);
    const totalRedisBytes =
      hashMem.bytes !== null && setMem.bytes !== null ? hashMem.bytes + setMem.bytes : null;

    await redis.del(urlHashKey, visitorSetKey);

    const result = {
      track: "Track 3B: Pipelined Redis Exact Storage (HINCRBY + SADD)",
      redisHost: `${REDIS_HOST}:${REDIS_PORT}`,
      events: streamStats.validEvents,
      batches,
      streamElapsedMs: Number(streamStats.elapsedMs.toFixed(2)),
      pureRedisMs: Number(pureRedisMs.toFixed(2)),
      pipelineOpsPerSec,
      distinctUrls,
      distinctVisitors,
      urlHashBytes: hashMem.bytes,
      visitorSetBytes: setMem.bytes,
      totalRedisBytes,
      memoryMetric: setMem.metric
    };

    if (jsonMode) {
      console.log(JSON.stringify(result));
      return result;
    }

    console.log("=".repeat(78));
    console.log("  TRACK 3B: PIPELINED CLOUD REDIS EXACT STORAGE (HINCRBY + SADD)");
    console.log("=".repeat(78));
    console.log(`  Target Redis           : ${result.redisHost}`);
    console.log(`  Events Pipelined       : ${result.events.toLocaleString()} (${result.batches} batches of ${BATCH_SIZE})`);
    console.log(`  Stream Pipeline Time   : ${result.streamElapsedMs.toFixed(2)} ms`);
    console.log(`  Pure Redis Pipeline    : ${result.pureRedisMs.toFixed(2)} ms (${result.pipelineOpsPerSec.toLocaleString()} events/sec)`);
    console.log(`  Exact URLs (HLEN)      : ${result.distinctUrls.toLocaleString()} keys`);
    console.log(`  Exact Visitors (SCARD) : ${result.distinctVisitors.toLocaleString()} members`);
    console.log(`  Redis Hash RAM         : ${result.urlHashBytes !== null ? formatMB(result.urlHashBytes) : "restricted"} (${result.memoryMetric})`);
    console.log(`  Redis Set RAM          : ${result.visitorSetBytes !== null ? formatMB(result.visitorSetBytes) : "restricted"} (${result.memoryMetric})`);
    console.log(`  Combined Redis RAM     : ${result.totalRedisBytes !== null ? formatMB(result.totalRedisBytes) : "restricted"}`);
    console.log("=".repeat(78));
    return result;
  } finally {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  }
}

/**
 * TRACK 3C: Pipelined Redis Native HyperLogLog (PFADD + PFCOUNT)
 */
async function runRedisHll(jsonMode) {
  ensureLogFile(DEFAULT_LOG_FILE);
  const redis = createRedisClient();
  const hllKey = "bench:l7:visitors:hll";

  try {
    await redis.connect();
    await redis.del(hllKey);

    let pureRedisNs = 0n;
    let batches = 0;

    const streamStats = await streamAccessLogs(
      DEFAULT_LOG_FILE,
      async (batch) => {
        batches++;
        const ips = new Array(batch.length);
        for (let i = 0; i < batch.length; i++) {
          ips[i] = batch[i].ip;
        }

        const t0 = process.hrtime.bigint();
        const pipe = redis.pipeline();
        pipe.pfadd(hllKey, ...ips);
        const execResults = await pipe.exec();
        for (const [err] of execResults) {
          if (err) throw err;
        }
        pureRedisNs += process.hrtime.bigint() - t0;
      },
      { batchSize: BATCH_SIZE }
    );

    const [pfcountEstimate, memUsage, rawStrLen] = await Promise.all([
      redis.pfcount(hllKey),
      probeRedisKeyMemory(redis, hllKey),
      redis.strlen(hllKey)
    ]);

    const pureRedisMs = Number(pureRedisNs) / 1_000_000;
    const pipelineOpsPerSec = Math.floor((streamStats.validEvents / pureRedisMs) * 1000);

    await redis.del(hllKey);

    const truth = await computeExactGroundTruth();
    const redisErrorPct = Number(
      ((Math.abs(pfcountEstimate - truth.distinctVisitors) / truth.distinctVisitors) * 100).toFixed(3)
    );

    const result = {
      track: "Track 3C: Pipelined Redis Native HyperLogLog (PFADD + PFCOUNT)",
      redisHost: `${REDIS_HOST}:${REDIS_PORT}`,
      events: streamStats.validEvents,
      batches,
      streamElapsedMs: Number(streamStats.elapsedMs.toFixed(2)),
      pureRedisMs: Number(pureRedisMs.toFixed(2)),
      pipelineOpsPerSec,
      trueVisitors: truth.distinctVisitors,
      pfcountEstimate,
      redisErrorPct,
      redisMemoryBytes: memUsage.bytes,
      memoryMetric: memUsage.metric,
      redisStrLenBytes: Number(rawStrLen)
    };

    if (jsonMode) {
      console.log(JSON.stringify(result));
      return result;
    }

    console.log("=".repeat(78));
    console.log("  TRACK 3C: PIPELINED CLOUD REDIS NATIVE HYPERLOGLOG (PFADD / PFCOUNT)");
    console.log("=".repeat(78));
    console.log(`  Target Redis           : ${result.redisHost}`);
    console.log(`  Events Pipelined       : ${result.events.toLocaleString()} (${result.batches} batches of ${BATCH_SIZE})`);
    console.log(`  Stream Pipeline Time   : ${result.streamElapsedMs.toFixed(2)} ms`);
    console.log(`  Pure Redis PFADD Time  : ${result.pureRedisMs.toFixed(2)} ms (${result.pipelineOpsPerSec.toLocaleString()} events/sec)`);
    console.log(`  True Unique Visitors   : ${result.trueVisitors.toLocaleString()}`);
    console.log(`  Redis PFCOUNT Estimate : ${result.pfcountEstimate.toLocaleString()} (Error: ${result.redisErrorPct}%)`);
    console.log(`  Redis HLL Payload Size : ${formatKB(result.redisStrLenBytes)} (STRLEN dense 6-bit registers)`);
    if (result.redisMemoryBytes !== null) {
      console.log(`  Redis Server RAM       : ${formatKB(result.redisMemoryBytes)} (${result.memoryMetric})`);
    }
    console.log("=".repeat(78));
    return result;
  } finally {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  }
}

/**
 * Runs all isolated tracks in fresh child processes and prints unified scorecard.
 */
function runSubprocessTrack(subcommand) {
  const stdout = execFileSync(process.execPath, [__filename, subcommand, "--json"], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024
  });
  const lines = stdout.trim().split("\n");
  return JSON.parse(lines[lines.length - 1]);
}

async function runUnifiedCompare() {
  ensureLogFile(DEFAULT_LOG_FILE);

  console.log("=".repeat(82));
  console.log("  UNIFIED 3-WAY STREAMING ANALYTICS BENCHMARK (500,000 ACCESS LOG EVENTS)");
  console.log("=".repeat(82));
  console.log("  Running each track in an isolated process for uncontaminated V8 heap data...\n");

  const t1 = runSubprocessTrack("exact");
  const t2 = runSubprocessTrack("approx");
  const t3a = runSubprocessTrack("redis:rtt");
  const t3b = runSubprocessTrack("redis:exact");
  const t3c = runSubprocessTrack("redis:hll");

  const localReduction = (t1.estimatedStructBytes / t2.totalTypedBytes).toFixed(0);
  const redisReduction =
    t3b.totalRedisBytes !== null && t3c.redisMemoryBytes !== null
      ? (t3b.totalRedisBytes / t3c.redisMemoryBytes).toFixed(0)
      : (t1.estimatedStructBytes / t3c.redisStrLenBytes).toFixed(0);
  const hllParityDeltaPct = (
    (Math.abs(t2.estimatedVisitors - t3c.pfcountEstimate) / t3c.pfcountEstimate) *
    100
  ).toFixed(3);
  const pipelineSpeedup = Math.floor((t3a.extrapolated500kSeconds * 1000) / t3c.pureRedisMs);

  console.log("  [1] MEMORY FOOTPRINT (EXACT vs APPROXIMATE BY RUNTIME)");
  console.log(`      Track 1 In-Process Exact (Map+Set) : ${formatMB(t1.estimatedStructBytes)} est (${formatMB(t1.heapDeltaBytes)} V8 heap delta)`);
  console.log(`      Track 2 In-Process Sketches (CMS+HLL): ${formatKB(t2.totalTypedBytes)} fixed (${localReduction}x smaller than Track 1)`);
  console.log(
    `      Track 3B Redis Exact (Hash + Set)    : ${
      t3b.totalRedisBytes !== null ? formatMB(t3b.totalRedisBytes) : "restricted"
    } on Redis server`
  );
  console.log(
    `      Track 3C Redis HLL (PFADD)           : ${formatKB(t3c.redisStrLenBytes)} payload (${
      t3c.redisMemoryBytes !== null ? formatKB(t3c.redisMemoryBytes) : "n/a"
    } server RAM, ${redisReduction}x smaller)`
  );

  console.log("\n  [2] EXECUTION AND NETWORK BOUNDARY (CPU CACHE vs TCP PIPELINE)");
  console.log(`      Track 1 Local Exact Engine Update    : ${t1.engineUpdateMs.toFixed(2)} ms (${t1.engineOpsPerSec.toLocaleString()} events/sec)`);
  console.log(`      Track 2 Local Sketch Engine Update   : ${t2.engineUpdateMs.toFixed(2)} ms (${t2.engineOpsPerSec.toLocaleString()} events/sec)`);
  console.log(`      Track 3A Unpipelined Single-Await RTT: ${t3a.avgRttMs.toFixed(3)} ms/op (~${t3a.extrapolated500kMinutes} min for 500k events)`);
  console.log(`      Track 3B Pipelined Redis Exact       : ${t3b.pureRedisMs.toFixed(2)} ms (${t3b.pipelineOpsPerSec.toLocaleString()} events/sec)`);
  console.log(`      Track 3C Pipelined Redis HLL         : ${t3c.pureRedisMs.toFixed(2)} ms (${t3c.pipelineOpsPerSec.toLocaleString()} events/sec, ~${pipelineSpeedup.toLocaleString()}x over unbatched)`);

  console.log("\n  [3] ACCURACY AND CROSS-ENGINE PARITY");
  console.log(`      True Distinct Visitors (Exact Set)   : ${t1.distinctVisitors.toLocaleString()}`);
  console.log(`      Homemade HyperLogLog(14) (16.00 KB)  : ${t2.estimatedVisitors.toLocaleString()} (Error: ${t2.hllErrorPct}%)`);
  console.log(`      Cloud Redis PFCOUNT (~12 KB HLL)     : ${t3c.pfcountEstimate.toLocaleString()} (Error: ${t3c.redisErrorPct}%)`);
  console.log(`      Homemade HLL vs Redis HLL Delta      : ${hllParityDeltaPct}%`);
  console.log(`      CMS Top-10 Heavy Hitter Recall       : ${t2.topKRecallPct}% (${t2.topKMatches}/${TOP_K} captured in ${formatKB(t2.cmsBytes)})`);
  console.log("=".repeat(82));
}

async function main() {
  const args = process.argv.slice(2);
  const jsonMode = args.includes("--json");
  const mode = args.find((a) => !a.startsWith("--")) || "compare";

  if (mode === "exact") {
    await runExactBaseline(jsonMode);
  } else if (mode === "approx") {
    await runApproxSketches(jsonMode);
  } else if (mode === "redis:rtt") {
    await runRedisRttProbe(jsonMode);
  } else if (mode === "redis:exact") {
    await runRedisExact(jsonMode);
  } else if (mode === "redis:hll") {
    await runRedisHll(jsonMode);
  } else if (mode === "redis") {
    await runRedisRttProbe(false);
    console.log("");
    await runRedisExact(false);
    console.log("");
    await runRedisHll(false);
  } else if (mode === "compare") {
    await runUnifiedCompare();
  } else {
    console.error(`Unknown benchmark mode '${mode}'. Use: exact | approx | redis:rtt | redis:exact | redis:hll | redis | compare`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("[ERROR] Benchmark failed:", err.message);
  process.exitCode = 1;
});
