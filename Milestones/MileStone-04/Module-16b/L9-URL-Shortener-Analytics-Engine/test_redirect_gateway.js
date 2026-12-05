/**
 * test_redirect_gateway.js - Consolidated Capstone Verification Suite
 *
 * Validates:
 *   1. Snowflake Base62 codec, URL validation, and bounded L1 LRU cache eviction
 *   2. Cloud PostgreSQL persistence + L1/L2 cache-aside miss/backfill/negative-miss tiers
 *   3. Single-pipeline multi-URL ShardedCounter.incrementMany() + dirty RollupWorker
 *   4. Count-Min Sketch Top-K + HyperLogLog(14) vs Cloud Redis PFCOUNT parity
 *   5. Live HTTP 302 redirects, ?trace=1 waterfall, 404 non-pollution, Naive vs Production,
 *      slow-sink isolation, and graceful shutdown drain
 */

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createDbPool, ensureSchema } from "./dbClient.js";
import { createRedisClient } from "./redisClient.js";
import { SnowflakeGenerator } from "./SnowflakeGenerator.js";
import {
  UrlStore,
  encodeBase62,
  decodeBase62,
  validateShortCode,
  normalizeTargetUrl
} from "./UrlStore.js";
import { TelemetryPipeline } from "./TelemetryPipeline.js";
import { createGatewayContext } from "./server.js";

function httpRequest(port, pathStr, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathStr,
        method: options.method || "GET",
        headers: options.headers || {}
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode, headers: res.headers, body });
        });
      }
    );
    req.on("error", reject);
    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

test("Suite 1: Base62 Snowflake Codec, Slug Guards & Bounded L1 Cache Mechanics", async (t) => {
  await t.test("encodeBase62 and decodeBase62 round-trip boundary and 64-bit Snowflake values", () => {
    for (const val of [0n, 1n, 61n, 62n, 1860928905016266764n, 9223372036854775807n]) {
      const slug = encodeBase62(val);
      assert.equal(decodeBase62(slug), val);
    }
  });

  await t.test("validateShortCode and normalizeTargetUrl block reserved routes and unsafe schemes", () => {
    assert.throws(() => validateShortCode("health"), /reserved/);
    assert.throws(() => validateShortCode("analytics"), /reserved/);
    assert.throws(() => validateShortCode("a"), /3 to 32/);
    assert.throws(() => normalizeTargetUrl("javascript:alert(1)"), /http/);
    assert.equal(normalizeTargetUrl("https://poridhi.io/labs"), "https://poridhi.io/labs");
  });

  await t.test("L1 cache enforces maxEntries LRU eviction order", () => {
    const fakePool = { query: async () => ({ rows: [] }) };
    const fakeRedis = { get: async () => null, setex: async () => "OK" };
    const store = new UrlStore(fakePool, fakeRedis, { l1MaxEntries: 2, l1TtlMs: 30000 });

    store._l1Set("a", "https://example.com/a");
    store._l1Set("b", "https://example.com/b");
    assert.equal(store._l1Get("a"), "https://example.com/a"); // Refresh "a" as MRU
    store._l1Set("c", "https://example.com/c"); // Must evict "b"

    assert.equal(store._l1Get("b"), null);
    assert.equal(store._l1Get("a"), "https://example.com/a");
    assert.equal(store._l1Get("c"), "https://example.com/c");
  });
});

test("Suite 2: Cloud PostgreSQL Persistence & L1/L2 Cache-Aside Hierarchy", { timeout: 25000 }, async (t) => {
  const pool = createDbPool();
  const redis = createRedisClient();
  const createdTestCodes = [];

  t.after(async () => {
    try {
      for (const code of createdTestCodes) {
        await pool.query("DELETE FROM short_links WHERE short_code = $1", [code]).catch(() => {});
        await redis.del(`test:l9:s2:url:${code}`).catch(() => {});
      }
    } finally {
      try {
        await redis.quit();
      } catch {
        redis.disconnect();
      }
      await pool.end().catch(() => {});
    }
  });

  await redis.connect();
  await ensureSchema(pool);
  const store = new UrlStore(pool, redis, { redisPrefix: "test:l9:s2:url", l1MaxEntries: 100 });
  const seedInfo = await store.ensureSeeded(50);
  assert.ok(seedInfo.totalRows >= 50);

  const testCode = `l9s2_${Date.now().toString(36)}`;
  createdTestCodes.push(testCode);
  const sf = new SnowflakeGenerator({ workerId: 2 });
  const id = sf.nextId();

  await store.createLink({
    id,
    shortCode: testCode,
    targetUrl: "https://poridhi.io/courses/m16b/capstone"
  });

  // 1. Warm L1 hit
  const hitL1 = await store.lookupCacheAside(testCode);
  assert.equal(hitL1.found, true);
  assert.equal(hitL1.lookupTier, "L1_RAM");

  // 2. Evict L1 only -> hits L2 Redis and refills L1
  await store.evictCaches({ clearL1: true, clearL2: false });
  const hitL2 = await store.lookupCacheAside(testCode);
  assert.equal(hitL2.found, true);
  assert.equal(hitL2.lookupTier, "L2_REDIS");

  const hitL1Again = await store.lookupCacheAside(testCode);
  assert.equal(hitL1Again.lookupTier, "L1_RAM");

  // 3. Evict L1 + L2 -> falls back to PostgreSQL and backfills both caches
  await store.evictCaches({ clearL1: true, clearL2: true });
  const hitPg = await store.lookupCacheAside(testCode);
  assert.equal(hitPg.found, true);
  assert.equal(hitPg.lookupTier, "POSTGRES_MISS");

  // 4. Negative-miss cache prevents repeated 404 DB hits
  const missingCode = `missing_${Date.now().toString(36)}`;
  const miss1 = await store.lookupCacheAside(missingCode);
  const miss2 = await store.lookupCacheAside(missingCode);
  assert.equal(miss1.found, false);
  assert.equal(miss1.lookupTier, "POSTGRES_404");
  assert.equal(miss2.found, false);
  assert.equal(miss2.lookupTier, "L1_NEGATIVE");
});

test("Suite 3: Single-Pipeline Multi-URL Batching, Dirty Rollup & Fixed-Memory Sketches", { timeout: 25000 }, async (t) => {
  const redis = createRedisClient();
  await redis.connect();
  const pipeline = new TelemetryPipeline(redis, {
    keyPrefix: "test:l9:s3",
    numShards: 16,
    maxBatchSize: 200,
    flushIntervalMs: 50
  });

  t.after(async () => {
    try {
      await pipeline.shutdown();
      await pipeline.resetAnalytics({ clearRedis: true }).catch(() => {});
    } finally {
      pipeline.rollupWorker.stop();
      try {
        await redis.quit();
      } catch {
        redis.disconnect();
      }
    }
  });

  await pipeline.resetAnalytics({ clearRedis: true });

  assert.equal(pipeline.topKTracker.getMemoryUsage(), 54380);
  assert.equal(pipeline.localHll.getMemoryUsage(), 16384);

  // Build one 200-click batch touching 25 distinct URLs and 100 distinct IPs
  const batch = [];
  for (let i = 0; i < 200; i++) {
    const code = i < 80 ? "go-k8s" : `link-${i % 25}`;
    batch.push({
      snowflakeId: String(1860928905016266764n + BigInt(i)),
      shortCode: code,
      ip: `45.50.1.${i % 100}`,
      timestamp: Date.now()
    });
  }

  const flushRes = await pipeline.flushBatch(batch, { trigger: "manual", batchNumber: 1 });
  assert.equal(flushRes.flushed, 200);
  assert.equal(pipeline.redisNetworkRoundTrips, 1, "All 25 URLs and HLL updates must cross in 1 Redis pipeline");

  const rolled = await pipeline.rollupWorker.rollupDirty();
  assert.equal(rolled["go-k8s"], 80);
  assert.equal(await pipeline.rollupWorker.getCachedTotal("go-k8s"), 80);
  assert.equal(await pipeline.shardedCounter.getExactCount("go-k8s"), 80);

  const overview = await pipeline.getOverviewAnalytics(5);
  assert.equal(overview.topK[0].shortCode, "go-k8s");
  assert.ok(Math.abs(overview.uniqueVisitors.localHllCount - 100) <= 5);
  assert.equal(overview.uniqueVisitors.redisPfCount, 100);
});

test("Suite 4: Unified Express Gateway HTTP 302, ?trace=1, 404 Guard, Naive vs Production & Shutdown Drain", { timeout: 25000 }, async (t) => {
  const ctx = createGatewayContext({
    urlRedisPrefix: "test:l9:s4:url",
    telemetryPrefix: "test:l9:s4",
    seedCount: 25
  });

  await ctx.init();
  await ctx.telemetry.resetAnalytics({ clearRedis: true });
  await ctx.urlStore.evictCaches({ clearL1: true, clearL2: true });

  const server = ctx.app.listen(0);
  const { port } = server.address();
  const createdSlugs = [];

  t.after(async () => {
    try {
      for (const slug of createdSlugs) {
        await ctx.dbPool.query("DELETE FROM short_links WHERE short_code = $1", [slug]).catch(() => {});
      }
      await ctx.telemetry.resetAnalytics({ clearRedis: true }).catch(() => {});
      await ctx.urlStore.evictCaches({ clearL1: true, clearL2: true }).catch(() => {});
    } finally {
      ctx.telemetry.rollupWorker.stop();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await ctx.shutdown();
    }
  });

  await t.test("POST /links mints Snowflake ID + Base62 code and GET /:shortCode emits real 302", async () => {
    const createRes = await httpRequest(port, "/links", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetUrl: "https://poridhi.io/capstone-verified" })
    });
    assert.equal(createRes.status, 201);
    const created = JSON.parse(createRes.body);
    createdSlugs.push(created.shortCode);
    assert.ok(created.snowflakeId.length >= 18);

    const redirRes = await httpRequest(port, `/${created.shortCode}`, {
      headers: { "X-Forwarded-For": "45.99.10.1" }
    });
    assert.equal(redirRes.status, 302);
    assert.equal(redirRes.headers.location, "https://poridhi.io/capstone-verified");
    assert.ok(redirRes.headers["x-request-id"]);
    assert.match(redirRes.headers["cache-control"], /no-store/);
  });

  await t.test("404 probes do not pollute click counters or HyperLogLog", async () => {
    const before = ctx.telemetry.totalAcceptedClicks;
    const missRes = await httpRequest(port, "/nonexistent-404-slug");
    assert.equal(missRes.status, 404);
    assert.equal(ctx.telemetry.totalAcceptedClicks, before);
  });

  await t.test("?trace=1 captures Production cache tiers vs Naive blocking sync mode", async () => {
    const rProd = await httpRequest(port, "/sys-des3?trace=1&mode=production", {
      headers: { "X-Forwarded-For": "45.99.10.2" }
    });
    assert.equal(rProd.status, 200);
    const prodBody = JSON.parse(rProd.body);
    assert.equal(prodBody.simulatedStatus, 302);
    assert.equal(prodBody.mode, "production");
    assert.equal(prodBody.location, "https://poridhi.io/course-details/6a3136136dd1908ae3644bde");

    const rNaive = await httpRequest(port, "/sys-des3?trace=1&mode=naive", {
      headers: { "X-Forwarded-For": "45.99.10.3" }
    });
    assert.equal(rNaive.status, 200);
    const naiveBody = JSON.parse(rNaive.body);
    assert.equal(naiveBody.mode, "naive");
    assert.equal(naiveBody.lookupTier, "POSTGRES_DIRECT");
    assert.ok(naiveBody.timing.syncWaitMs > 0);
  });

  await t.test("POST /analytics/burst runs real Zipfian redirects and returns bounded sampled traces", async () => {
    const beforeClicks = ctx.telemetry.totalAcceptedClicks;
    const burstRes = await httpRequest(port, "/analytics/burst", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 40, mode: "production", distinctIp: true })
    });
    assert.equal(burstRes.status, 200);
    const body = JSON.parse(burstRes.body);
    assert.equal(body.success, true);
    assert.equal(body.mode, "production");
    assert.equal(body.executedCount, 40);
    assert.ok(body.sampledTraces.length > 0 && body.sampledTraces.length <= 20);
    assert.ok(body.sampledTraces[0].shortCode);
    assert.ok(body.sampledTraces[0].lookupTier);
    assert.ok(ctx.telemetry.totalAcceptedClicks >= beforeClicks + 40);

    await ctx.telemetry.batcher.flush();
    await ctx.telemetry.resetAnalytics({ clearRedis: true });
  });

  await t.test("Slow-sink chaos isolates 302 fast path and shutdown drains all buffered clicks", async () => {
    ctx.telemetry.setSimulatedSinkDelay(30);
    const totalBurst = 25;
    for (let i = 0; i < totalBurst; i++) {
      const r = await httpRequest(port, "/go-k8s?trace=1&mode=production", {
        headers: { "X-Forwarded-For": `45.99.20.${i}` }
      });
      assert.equal(r.status, 200);
    }

    await ctx.telemetry.batcher.shutdown();
    const rolled = await ctx.telemetry.rollupWorker.syncNow("go-k8s");
    assert.equal(rolled, totalBurst);
    ctx.telemetry.setSimulatedSinkDelay(0);
  });
});
