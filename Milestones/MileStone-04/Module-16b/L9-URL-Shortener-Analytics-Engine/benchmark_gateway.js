/**
 * benchmark_gateway.js - Progressive Isolated-Process Capstone Benchmark Suite
 *
 * Tracks:
 *   1. naive-vs-prod   : 1,000 Naive vs 50,000 Production live HTTP 302 redirects (separate server process)
 *   2. shard-crossover : 100,000 single-key INCR vs 16-shard ShardedCounter writes across sockets & pipelines
 *   3. accuracy-memory : 500,000 Zipfian clicks Exact Map/Set vs 69.11 KB CMS/HLL + Redis PFCOUNT
 *   4. burst-chaos     : 20,000 HTTP 302 burst under 30 ms slow-sink delay (separate server process)
 *   5. compare         : Spawns clean isolated child processes across Tracks 1-4
 */

import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { createRedisClient } from "./redisClient.js";
import { ClickEventGenerator } from "./ClickEventGenerator.js";
import { ShardedCounter } from "./ShardedCounter.js";
import { TopKTracker } from "./TopKTracker.js";
import { HyperLogLog } from "./HyperLogLog.js";
import { createGatewayContext } from "./server.js";

const __filename = fileURLToPath(import.meta.url);

function summarizeMs(samplesMs) {
  if (!samplesMs || samplesMs.length === 0) {
    return { avgMs: 0, p50Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = Float64Array.from(samplesMs).sort();
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    sum += sorted[i];
  }
  const p50 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.5))];
  const p99 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
  return {
    avgMs: Number((sum / sorted.length).toFixed(3)),
    p50Ms: Number(p50.toFixed(3)),
    p99Ms: Number(p99.toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(3))
  };
}

function sendKeepAliveRedirect(agent, port, shortCode, ip, mode) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: `/${shortCode}?mode=${mode}`,
        method: "GET",
        agent,
        headers: {
          "X-Forwarded-For": ip
        }
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

function httpJson(port, pathStr, method = "GET", body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathStr,
        method,
        headers: body ? { "Content-Type": "application/json" } : {}
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve(text ? JSON.parse(text) : {});
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

/**
 * Spawns an isolated Express gateway child process for clean client/server event-loop separation.
 */
function startIsolatedServer({ prefix, mode, sinkDelayMs = 0 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [__filename, "--serve-worker", prefix, mode, String(sinkDelayMs)],
      { stdio: ["ignore", "pipe", "pipe", "ipc"] }
    );

    let stderrBuf = "";
    child.stderr.on("data", (d) => {
      stderrBuf += d.toString();
    });

    child.on("message", (msg) => {
      if (msg.type === "ready") {
        resolve({
          port: msg.port,
          stopAndReport: () =>
            new Promise((resStop, rejStop) => {
              const onMsg = (m) => {
                if (m.type === "summary") {
                  child.off("message", onMsg);
                  resStop(m.data);
                }
              };
              child.on("message", onMsg);
              child.once("exit", (code) => {
                if (code !== 0) {
                  rejStop(new Error(`Server worker exited with code ${code}: ${stderrBuf}`));
                }
              });
              child.send({ type: "stop" });
            })
        });
      } else if (msg.type === "error") {
        reject(new Error(msg.message));
      }
    });

    child.once("exit", (code) => {
      if (code !== 0) {
        reject(new Error(`Server worker exited early (${code}): ${stderrBuf}`));
      }
    });
  });
}

async function runWorkerProcess() {
  const prefix = process.argv[3];
  const mode = process.argv[4] || "production";
  const sinkDelayMs = Number(process.argv[5]) || 0;

  const ctx = createGatewayContext({
    urlRedisPrefix: `${prefix}:url`,
    telemetryPrefix: prefix,
    seedCount: 1000,
    bufferCapacity: 4096,
    maxBatchSize: 200,
    flushIntervalMs: 50
  });

  await ctx.init();
  await ctx.telemetry.resetAnalytics({ clearRedis: true });
  await ctx.urlStore.evictCaches({ clearL1: true, clearL2: true });
  ctx.gateway.setMode(mode);
  ctx.telemetry.setSimulatedSinkDelay(sinkDelayMs);

  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();

  const server = ctx.app.listen(0);
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  const port = server.address().port;

  process.on("message", async (msg) => {
    if (msg.type === "stop") {
      histogram.disable();
      await new Promise((r) => server.close(r));
      await ctx.telemetry.batcher.shutdown();
      await ctx.telemetry.rollupWorker.rollupDirty();

      const ov = await ctx.telemetry.getOverviewAnalytics(10);
      const toMs = (ns) => (Number.isFinite(ns) && ns > 0 ? Number((ns / 1e6).toFixed(2)) : 0);
      const summary = {
        eventLoopDelayMs: {
          mean: toMs(histogram.mean),
          p99: toMs(histogram.percentile(99)),
          max: toMs(histogram.max)
        },
        overview: ov
      };

      await ctx.telemetry.resetAnalytics({ clearRedis: true });
      await ctx.urlStore.evictCaches({ clearL1: true, clearL2: true });
      await ctx.shutdown();

      process.send({ type: "summary", data: summary });
      process.exit(0);
    }
  });

  process.send({ type: "ready", port });
}

async function runHttpLoadPhase({ port, totalRequests, concurrency, mode, events }) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: concurrency });
  const latenciesMs = new Float64Array(totalRequests);

  let cursor = 0;
  let errors = 0;
  const startNs = process.hrtime.bigint();

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= totalRequests) break;
      const ev = events[idx % events.length];
      const t0 = process.hrtime.bigint();
      try {
        const status = await sendKeepAliveRedirect(agent, port, ev.shortCode, ev.ip, mode);
        if (status !== 302) {
          errors++;
        }
      } catch {
        errors++;
      }
      latenciesMs[idx] = Number(process.hrtime.bigint() - t0) / 1_000_000;
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  agent.destroy();

  return {
    totalRequests,
    errors,
    elapsedMs: Number(elapsedMs.toFixed(1)),
    throughputRps: Math.round((totalRequests / Math.max(0.001, elapsedMs)) * 1000),
    latencyMs: summarizeMs(latenciesMs)
  };
}

async function trackNaiveVsProd(isJson) {
  const naiveCount = 1000;
  const prodCount = 50000;
  const gen = new ClickEventGenerator({ codeUniverse: 1000, visitorPool: 20000 });
  const events = gen.generateBatch(prodCount);

  // Phase A: Naive Synchronous Gateway (Separate Child Process)
  const naiveWorker = await startIsolatedServer({
    prefix: "bench:l9:t1n",
    mode: "naive",
    sinkDelayMs: 0
  });
  const naiveStats = await runHttpLoadPhase({
    port: naiveWorker.port,
    totalRequests: naiveCount,
    concurrency: 25,
    mode: "naive",
    events
  });
  const naiveSummary = await naiveWorker.stopAndReport();

  // Phase B: Production Decoupled Gateway (50,000 HTTP 302s, Separate Child Process)
  const prodWorker = await startIsolatedServer({
    prefix: "bench:l9:t1p",
    mode: "production",
    sinkDelayMs: 0
  });
  const prodStats = await runHttpLoadPhase({
    port: prodWorker.port,
    totalRequests: prodCount,
    concurrency: 64,
    mode: "production",
    events
  });
  const prodSummary = await prodWorker.stopAndReport();

  const speedupX = Number((prodStats.throughputRps / Math.max(1, naiveStats.throughputRps)).toFixed(1));
  const payload = {
    track: "naive-vs-prod",
    naive: {
      ...naiveStats,
      eventLoopDelayMs: naiveSummary.eventLoopDelayMs,
      redisRoundTrips: naiveSummary.overview.redisNetworkRoundTrips
    },
    production: {
      ...prodStats,
      eventLoopDelayMs: prodSummary.eventLoopDelayMs,
      ringWrapCycles: Number((prodCount / 4096).toFixed(1)),
      flushCount: prodSummary.overview.batcher.flushCount,
      droppedEvents: prodSummary.overview.batcher.buffer.totalDropped,
      redisRoundTrips: prodSummary.overview.redisNetworkRoundTrips,
      redisCallsSavedPct: prodSummary.overview.redisCallsSavedPct,
      persistedRedisClicks: prodSummary.overview.totalPersistedClicksRedis
    },
    speedupX
  };

  if (isJson) {
    console.log(JSON.stringify(payload));
  } else {
    console.log("\n=== TRACK 1: NAIVE (1,000) vs PRODUCTION (50,000) LIVE HTTP 302 GATEWAY ===");
    console.log(`Naive Synchronous   : ${naiveStats.throughputRps.toLocaleString()} req/s | p50 ${naiveStats.latencyMs.p50Ms} ms | p99 ${naiveStats.latencyMs.p99Ms} ms | Loop p99 ${naiveSummary.eventLoopDelayMs.p99} ms | Redis RTTs: ${naiveSummary.overview.redisNetworkRoundTrips.toLocaleString()}`);
    console.log(`Production Buffered : ${prodStats.throughputRps.toLocaleString()} req/s | p50 ${prodStats.latencyMs.p50Ms} ms | p99 ${prodStats.latencyMs.p99Ms} ms | Loop p99 ${prodSummary.eventLoopDelayMs.p99} ms | Redis RTTs: ${prodSummary.overview.redisNetworkRoundTrips.toLocaleString()} (${prodSummary.overview.redisCallsSavedPct}% saved)`);
    console.log(`Ring Buffer Health  : ${payload.production.ringWrapCycles} full ring wraps | ${prodSummary.overview.batcher.flushCount} micro-batches | ${payload.production.droppedEvents} drops | ${prodSummary.overview.totalPersistedClicksRedis.toLocaleString()}/50,000 persisted`);
    console.log(`Throughput Speedup  : ${speedupX}x faster redirects (${naiveStats.latencyMs.p99Ms} ms -> ${prodStats.latencyMs.p99Ms} ms p99)\n`);
  }
}

async function trackShardCrossover(isJson) {
  // Open 8 independent Redis TCP connections to model concurrent gateway workers
  const socketCount = 8;
  const clients = await Promise.all(
    Array.from({ length: socketCount }, async () => {
      const c = createRedisClient();
      await c.connect();
      return c;
    })
  );

  const singleKey = "bench:l9:t2:single_key";
  const prefix = "bench:l9:t2:sharded";
  const counterId = "hot-link";
  const counters = clients.map((c) => new ShardedCounter(c, { numShards: 16, keyPrefix: prefix }));
  const totalOps = 100000;

  await clients[0].del(singleKey);
  await counters[0].reset(counterId);

  const phases = [];

  // A. Serial Unbatched (5,000 calls @ concurrency 1 -> pure RTT bound)
  {
    const ops = 5000;
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < ops; i++) {
      await clients[0].incr(singleKey);
    }
    const sMs = Number(process.hrtime.bigint() - t0) / 1_000_000;

    const t1 = process.hrtime.bigint();
    for (let i = 0; i < ops; i++) {
      await counters[0].increment(counterId, 1);
    }
    const shMs = Number(process.hrtime.bigint() - t1) / 1_000_000;

    phases.push({
      label: "Serial RTT (1 socket, 5k ops)",
      singleRps: Math.round((ops / Math.max(0.001, sMs)) * 1000),
      shardedRps: Math.round((ops / Math.max(0.001, shMs)) * 1000)
    });
  }

  await clients[0].del(singleKey);
  await counters[0].reset(counterId);

  // B. Multi-Socket Concurrent Unbatched (40,000 ops across 8 sockets x 8 workers = 64 in-flight)
  {
    const ops = 40000;
    const conc = 64;

    const runMultiSocket = async (mode) => {
      let c = 0;
      const t0 = process.hrtime.bigint();
      await Promise.all(
        Array.from({ length: conc }, async (_, workerIdx) => {
          const sockIdx = workerIdx % socketCount;
          while (c++ < ops) {
            if (mode === "single") {
              await clients[sockIdx].incr(singleKey);
            } else {
              await counters[sockIdx].increment(counterId, 1);
            }
          }
        })
      );
      return Number(process.hrtime.bigint() - t0) / 1_000_000;
    };

    const sMs = await runMultiSocket("single");
    const shMs = await runMultiSocket("sharded");

    phases.push({
      label: "8-Socket Concurrent (c=64, 40k ops)",
      singleRps: Math.round((ops / Math.max(0.001, sMs)) * 1000),
      shardedRps: Math.round((ops / Math.max(0.001, shMs)) * 1000)
    });
  }

  await clients[0].del(singleKey);
  await counters[0].reset(counterId);

  // C. Batch-Coalesced Pipeline (100,000 Writes across 500 batches of 200)
  {
    const batchSize = 200;
    const batches = totalOps / batchSize;

    const t0 = process.hrtime.bigint();
    for (let b = 0; b < batches; b++) {
      const p = clients[b % socketCount].pipeline();
      for (let i = 0; i < batchSize; i++) {
        p.incr(singleKey);
      }
      await p.exec();
    }
    const singlePipeMs = Number(process.hrtime.bigint() - t0) / 1_000_000;

    const t1 = process.hrtime.bigint();
    const hitsPerShard = new Int32Array(16);
    for (let b = 0; b < batches; b++) {
      hitsPerShard.fill(0);
      for (let i = 0; i < batchSize; i++) {
        hitsPerShard[i & 15]++;
      }
      await counters[b % socketCount].incrementBatch(counterId, hitsPerShard);
    }
    const shardedPipeMs = Number(process.hrtime.bigint() - t1) / 1_000_000;

    phases.push({
      label: "Coalesced Pipeline (100k, batch=200)",
      singleRps: Math.round((totalOps / Math.max(0.001, singlePipeMs)) * 1000),
      shardedRps: Math.round((totalOps / Math.max(0.001, shardedPipeMs)) * 1000)
    });
  }

  await clients[0].del(singleKey);
  await counters[0].reset(counterId);
  await Promise.all(clients.map((c) => c.quit().catch(() => c.disconnect())));

  const payload = { track: "shard-crossover", totalOps, phases };
  if (isJson) {
    console.log(JSON.stringify(payload));
  } else {
    console.log("\n=== TRACK 2: SINGLE REDIS KEY vs 16-SHARD COUNTER CROSSOVER (100,000 WRITES) ===");
    for (const p of phases) {
      const ratio = (p.shardedRps / Math.max(1, p.singleRps)).toFixed(2);
      console.log(`${p.label.padEnd(36)} | Single Key: ${p.singleRps.toLocaleString()} ops/s | 16-Shard: ${p.shardedRps.toLocaleString()} ops/s (${ratio}x)`);
    }
    console.log("");
  }
}

async function trackAccuracyMemory(isJson) {
  const eventCount = 500000;
  const gen = new ClickEventGenerator({
    codeUniverse: 1000,
    visitorPool: 250000,
    repeatPoolSize: 5000
  });
  const events = gen.generateBatch(eventCount);

  // 1. Exact Baseline (Map + Set)
  const heapBeforeExact = process.memoryUsage().heapUsed;
  const exactCounts = new Map();
  const exactVisitors = new Set();

  const tExact0 = process.hrtime.bigint();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    exactCounts.set(ev.shortCode, (exactCounts.get(ev.shortCode) || 0) + 1);
    exactVisitors.add(ev.ip);
  }
  const exactMs = Number(process.hrtime.bigint() - tExact0) / 1_000_000;
  const exactHeapBytes = Math.max(
    process.memoryUsage().heapUsed - heapBeforeExact,
    exactCounts.size * 96 + exactVisitors.size * 80
  );

  const trueTop10 = [...exactCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const trueTop10Set = new Set(trueTop10.map(([k]) => k));
  const trueUniqueCount = exactVisitors.size;

  exactCounts.clear();
  exactVisitors.clear();

  // 2. Fixed-Memory CMS (53.11 KB) + Local HLL (16.00 KB) + Cloud Redis PFADD
  const redis = createRedisClient();
  await redis.connect();
  const redisHllKey = "bench:l9:t3:visitors:hll";
  await redis.del(redisHllKey);

  const topKTracker = new TopKTracker(10, 0.001, 0.01, true);
  const localHll = new HyperLogLog(14);

  const tSketch0 = process.hrtime.bigint();
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    topKTracker.process(ev.shortCode, 1);
    localHll.add(ev.ip);
  }
  const localSketchMs = Number(process.hrtime.bigint() - tSketch0) / 1_000_000;

  const tRedis0 = process.hrtime.bigint();
  const pipe = redis.pipeline();
  for (let offset = 0; offset < events.length; offset += 5000) {
    const chunk = events.slice(offset, offset + 5000).map((e) => e.ip);
    pipe.pfadd(redisHllKey, ...chunk);
  }
  await pipe.exec();
  const redisHllMs = Number(process.hrtime.bigint() - tRedis0) / 1_000_000;

  const redisPfCount = await redis.pfcount(redisHllKey);
  let redisHllBytes = 0;
  try {
    redisHllBytes = (await redis.memory("USAGE", redisHllKey)) || 0;
  } catch {
    redisHllBytes = (await redis.strlen(redisHllKey)) || 0;
  }
  await redis.del(redisHllKey);
  await redis.quit();

  const approxTop10 = topKTracker.getTopK();
  const matchedTop10 = approxTop10.filter((item) => trueTop10Set.has(item.key)).length;
  const top10RecallPct = Number(((matchedTop10 / 10) * 100).toFixed(1));

  let maxCmsOverEst = 0;
  for (const [code, trueCount] of trueTop10) {
    const est = topKTracker.query(code);
    maxCmsOverEst = Math.max(maxCmsOverEst, est - trueCount);
  }

  const localHllCount = localHll.count();
  const localHllErrPct = Number(((Math.abs(localHllCount - trueUniqueCount) / trueUniqueCount) * 100).toFixed(3));
  const redisHllErrPct = Number(((Math.abs(redisPfCount - trueUniqueCount) / trueUniqueCount) * 100).toFixed(3));

  const cmsBytes = topKTracker.getMemoryUsage();
  const localHllBytes = localHll.getMemoryUsage();
  const totalSketchBytes = cmsBytes + localHllBytes;
  const memoryReductionX = Number((exactHeapBytes / totalSketchBytes).toFixed(1));

  const payload = {
    track: "accuracy-memory",
    eventCount,
    trueUniqueCount,
    exactHeapMB: Number((exactHeapBytes / (1024 * 1024)).toFixed(2)),
    exactMs: Number(exactMs.toFixed(1)),
    cmsKB: Number((cmsBytes / 1024).toFixed(2)),
    localHllKB: Number((localHllBytes / 1024).toFixed(2)),
    totalSketchKB: Number((totalSketchBytes / 1024).toFixed(2)),
    redisHllKB: Number((redisHllBytes / 1024).toFixed(2)),
    localSketchMs: Number(localSketchMs.toFixed(1)),
    redisHllMs: Number(redisHllMs.toFixed(1)),
    top10RecallPct,
    maxCmsOverEst,
    localHllCount,
    localHllErrPct,
    redisPfCount,
    redisHllErrPct,
    memoryReductionX
  };

  if (isJson) {
    console.log(JSON.stringify(payload));
  } else {
    console.log("\n=== TRACK 3: 500,000-EVENT EXACT vs FIXED-MEMORY SKETCHES & REDIS HLL ===");
    console.log(`Exact Map + Set     : ${payload.exactHeapMB} MB RAM | ${trueUniqueCount.toLocaleString()} exact uniques | ${payload.exactMs} ms`);
    console.log(`CMS + Local HLL(14) : ${payload.totalSketchKB} KB (${payload.cmsKB} KB CMS + ${payload.localHllKB} KB HLL) -> ${memoryReductionX}x less RAM`);
    console.log(`Top-10 Recall       : ${top10RecallPct}% | Max Top-10 CMS Overestimation: +${maxCmsOverEst}`);
    console.log(`Cardinality Accuracy: Local HLL = ${localHllCount.toLocaleString()} (${localHllErrPct}% err) | Redis PFCOUNT = ${redisPfCount.toLocaleString()} (${redisHllErrPct}% err, ${payload.redisHllKB} KB)\n`);
  }
}

async function trackBurstChaos(isJson) {
  const burstCount = 20000;
  const gen = new ClickEventGenerator({ codeUniverse: 1000, visitorPool: 20000 });
  const events = gen.generateBatch(burstCount);

  const worker = await startIsolatedServer({
    prefix: "bench:l9:t4",
    mode: "production",
    sinkDelayMs: 30
  });

  const burstStats = await runHttpLoadPhase({
    port: worker.port,
    totalRequests: burstCount,
    concurrency: 64,
    mode: "production",
    events
  });
  const summary = await worker.stopAndReport();
  const ov = summary.overview;

  const payload = {
    track: "burst-chaos",
    burstCount,
    simulatedSinkDelayMs: 30,
    ...burstStats,
    eventLoopDelayMs: summary.eventLoopDelayMs,
    peakBufferSize: ov.batcher.buffer.peakSize,
    bufferCapacity: ov.batcher.buffer.capacity,
    droppedEvents: ov.batcher.buffer.totalDropped,
    flushCount: ov.batcher.flushCount
  };

  if (isJson) {
    console.log(JSON.stringify(payload));
  } else {
    console.log("\n=== TRACK 4: 20,000 HTTP BURST UNDER 30ms SLOW-SINK CHAOS ===");
    console.log(`HTTP 302 Protected  : ${burstStats.throughputRps.toLocaleString()} req/s | p50 ${burstStats.latencyMs.p50Ms} ms | p99 ${burstStats.latencyMs.p99Ms} ms | Loop p99 ${summary.eventLoopDelayMs.p99} ms | Errors: ${burstStats.errors}`);
    console.log(`RingBuffer Bounded  : Peak ${payload.peakBufferSize} / ${payload.bufferCapacity} slots | Flushes: ${payload.flushCount} | Dropped: ${payload.droppedEvents}\n`);
  }
}

function runSubprocessTrack(trackName) {
  const res = spawnSync(process.execPath, [__filename, trackName, "--json"], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024
  });
  if (res.status !== 0) {
    throw new Error(`Subprocess '${trackName}' failed:\n${res.stderr || res.stdout}`);
  }
  const lines = res.stdout.trim().split("\n");
  return JSON.parse(lines[lines.length - 1]);
}

function runUnifiedCompare() {
  console.log("=".repeat(78));
  console.log("  ISOLATED PROCESS BENCHMARK: URL SHORTENER ANALYTICS GATEWAY");
  console.log("=".repeat(78));

  const t1 = runSubprocessTrack("naive-vs-prod");
  const t2 = runSubprocessTrack("shard-crossover");
  const t3 = runSubprocessTrack("accuracy-memory");
  const t4 = runSubprocessTrack("burst-chaos");

  console.log("\n[1] HTTP 302 Redirect Latency & Throughput (Naive 1k vs Production 50k)");
  console.log(`    Naive Synchronous   : ${t1.naive.throughputRps.toLocaleString()} req/s | p50 ${t1.naive.latencyMs.p50Ms} ms | p99 ${t1.naive.latencyMs.p99Ms} ms | Loop p99 ${t1.naive.eventLoopDelayMs.p99} ms | Redis RTTs: ${t1.naive.redisRoundTrips.toLocaleString()}`);
  console.log(`    Production Buffered : ${t1.production.throughputRps.toLocaleString()} req/s | p50 ${t1.production.latencyMs.p50Ms} ms | p99 ${t1.production.latencyMs.p99Ms} ms | Loop p99 ${t1.production.eventLoopDelayMs.p99} ms | Redis RTTs: ${t1.production.redisRoundTrips.toLocaleString()} (${t1.production.redisCallsSavedPct}% saved)`);
  console.log(`    Speedup & Wrapping  : ${t1.speedupX}x speedup | ${t1.production.ringWrapCycles} ring wraps | ${t1.production.droppedEvents} drops`);

  console.log("\n[2] Single Redis Key vs 16-Shard Counter Crossover (100,000 Writes)");
  for (const p of t2.phases) {
    const ratio = (p.shardedRps / Math.max(1, p.singleRps)).toFixed(2);
    console.log(`    ${p.label.padEnd(36)}: Single ${p.singleRps.toLocaleString()} ops/s vs 16-Shard ${p.shardedRps.toLocaleString()} ops/s (${ratio}x)`);
  }

  console.log("\n[3] 500,000-Event Exact Map/Set vs Fixed-Memory CMS + HyperLogLog");
  console.log(`    Exact Baseline RAM  : ${t3.exactHeapMB} MB (${t3.trueUniqueCount.toLocaleString()} unique visitors)`);
  console.log(`    Sketches Total RAM  : ${t3.totalSketchKB} KB (${t3.cmsKB} KB CMS + ${t3.localHllKB} KB Local HLL) -> ${t3.memoryReductionX}x smaller`);
  console.log(`    Accuracy Scorecard  : Top-10 Recall ${t3.top10RecallPct}% | Local HLL ${t3.localHllErrPct}% err | Redis PFCOUNT ${t3.redisHllErrPct}% err (${t3.redisHllKB} KB)`);

  console.log("\n[4] 20,000 HTTP Burst Under 30 ms Slow-Sink Chaos");
  console.log(`    HTTP 302 Protected  : ${t4.throughputRps.toLocaleString()} req/s | p50 ${t4.latencyMs.p50Ms} ms | p99 ${t4.latencyMs.p99Ms} ms | Peak Ring ${t4.peakBufferSize}/${t4.bufferCapacity} | Drops: ${t4.droppedEvents}\n`);
}

const cmd = process.argv[2] || "compare";
const isJson = process.argv.includes("--json");

if (cmd === "--serve-worker") {
  await runWorkerProcess();
} else if (cmd === "naive-vs-prod") {
  await trackNaiveVsProd(isJson);
} else if (cmd === "shard-crossover") {
  await trackShardCrossover(isJson);
} else if (cmd === "accuracy-memory") {
  await trackAccuracyMemory(isJson);
} else if (cmd === "burst-chaos") {
  await trackBurstChaos(isJson);
} else if (cmd === "compare") {
  runUnifiedCompare();
} else {
  console.error(`Unknown benchmark subcommand '${cmd}'. Use: naive-vs-prod | shard-crossover | accuracy-memory | burst-chaos | compare`);
  process.exit(1);
}
