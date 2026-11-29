/**
 * test_sharded_counter.js - Comprehensive Single Consolidated Test Suite
 *
 * Validates Redis connectivity, random write striping, scatter-gather MGET aggregation,
 * background rollup eventual consistency, concurrent burst integrity, and Express API routes.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createRedisClient, defaultRedisClient, REDIS_HOST, REDIS_PORT, REDIS_USERNAME } from "./redisClient.js";
import { ShardedCounter } from "./ShardedCounter.js";
import { RollupWorker } from "./RollupWorker.js";
import { simulateBurst } from "./trafficGenerator.js";
import app, { counter, rollupWorker } from "./server.js";

test("Suite 1: Direct Inline Configuration & Redis Connection", async (t) => {
  const redis = createRedisClient();
  await redis.connect();

  await t.test("Redis client connects and responds with PONG", async () => {
    const res = await redis.ping();
    assert.equal(res, "PONG", "Expected PONG from live Redis instance");
  });

  await t.test("Direct inline credentials are non-empty strings and valid port", () => {
    assert.equal(typeof REDIS_HOST, "string", "REDIS_HOST must be a string");
    assert.equal(typeof REDIS_PORT, "number", "REDIS_PORT must be a number");
    assert.equal(typeof REDIS_USERNAME, "string", "REDIS_USERNAME must be a string");
    assert.ok(REDIS_PORT > 0 && REDIS_PORT < 65536, "REDIS_PORT must be a valid port number");
  });

  await redis.quit();
});

test("Suite 2: Single-Shard Atomic Increment & Reset", async (t) => {
  const redis = createRedisClient();
  await redis.connect();
  const counter = new ShardedCounter(redis, { numShards: 1 });
  const testId = "test:suite2:counter";

  await counter.reset(testId);

  await t.test("Incrementing by default delta (+1) returns correct shard count", async () => {
    const val1 = await counter.increment(testId);
    assert.equal(val1, 1, "First increment should return 1");

    const val2 = await counter.increment(testId);
    assert.equal(val2, 2, "Second increment should return 2");
  });

  await t.test("Incrementing by custom delta (+10) adds accurately", async () => {
    const val3 = await counter.increment(testId, 10);
    assert.equal(val3, 12, "Increment by 10 should yield 12");
  });

  await t.test("Reset clears all shard keys", async () => {
    await counter.reset(testId);
    const count = await counter.getExactCount(testId);
    assert.equal(count, 0, "Counter should be 0 after reset");
  });

  await redis.quit();
});

test("Suite 3: Multi-Shard Random Distribution", async (t) => {
  const redis = createRedisClient();
  await redis.connect();
  const numShards = 8;
  const counter = new ShardedCounter(redis, { numShards });
  const testId = "test:suite3:distribution";

  await counter.reset(testId);

  await t.test("Writing 200 increments distributes hits across multiple shards", async () => {
    for (let i = 0; i < 200; i++) {
      await counter.increment(testId, 1);
    }

    const shards = await counter.getShards(testId);
    assert.equal(shards.length, numShards, `Should return exactly ${numShards} shards`);

    // Verify that at least 4 distinct shards received traffic (statistically certain for 200 hits across 8 shards)
    const activeShards = shards.filter(s => s.count > 0);
    assert.ok(activeShards.length >= 4, `Expected at least 4 active shards, got ${activeShards.length}`);

    // Verify total sum across shards equals 200
    const totalSum = shards.reduce((acc, s) => acc + s.count, 0);
    assert.equal(totalSum, 200, "Sum of individual shard counts must equal 200");
  });

  await counter.reset(testId);
  await redis.quit();
});

test("Suite 4: Scatter-Gather Exact Sum Accuracy", async (t) => {
  const redis = createRedisClient();
  await redis.connect();
  const counter = new ShardedCounter(redis, { numShards: 16 });
  const testId = "test:suite4:exact";

  await counter.reset(testId);

  await t.test("getExactCount correctly aggregates non-uniform shard writes", async () => {
    // Manually increment specific shards
    await redis.incrby(counter.getShardKey(testId, 0), 25);
    await redis.incrby(counter.getShardKey(testId, 5), 50);
    await redis.incrby(counter.getShardKey(testId, 15), 75);

    const total = await counter.getExactCount(testId);
    assert.equal(total, 150, "Exact count should equal 25 + 50 + 75 = 150");
  });

  await counter.reset(testId);
  await redis.quit();
});

test("Suite 5: Background RollupWorker Eventual Consistency & Sync", async (t) => {
  const redis = createRedisClient();
  await redis.connect();
  const counter = new ShardedCounter(redis, { numShards: 16 });
  const worker = new RollupWorker(counter, redis, { intervalMs: 200 });
  const testId = "test:suite5:rollup";

  await counter.reset(testId);
  worker.track(testId);

  await t.test("syncNow immediately updates cached total", async () => {
    await counter.increment(testId, 42);
    const syncedTotal = await worker.syncNow(testId);
    assert.equal(syncedTotal, 42, "syncNow should return 42");

    const cachedTotal = await worker.getCachedTotal(testId);
    assert.equal(cachedTotal, 42, "getCachedTotal should reflect immediate sync");
  });

  await t.test("Background timer loop periodically refreshes cached total", async () => {
    worker.start();

    // Increment more without calling syncNow
    await counter.increment(testId, 58); // Total should become 100

    // Wait for the background worker loop to fire (interval is 200ms)
    await new Promise(resolve => setTimeout(resolve, 350));

    const backgroundCached = await worker.getCachedTotal(testId);
    assert.equal(backgroundCached, 100, "Background rollup worker should aggregate total to 100");

    worker.stop();
  });

  await counter.reset(testId);
  await redis.quit();
});

test("Suite 6: Concurrent Burst Writes with Zero Lost Updates", async (t) => {
  const redis = createRedisClient();
  await redis.connect();
  const counter = new ShardedCounter(redis, { numShards: 16 });
  const testId = "test:suite6:burst";

  await counter.reset(testId);

  await t.test("1,000 concurrent writes across 10 workers complete with zero loss", async () => {
    const totalWrites = 1000;
    const concurrency = 10;

    const result = await simulateBurst(counter, testId, totalWrites, concurrency);
    assert.equal(result.totalHits, totalWrites, "Should execute exactly 1,000 hits");
    assert.ok(result.qps > 0, "QPS should be positive");

    const exactCount = await counter.getExactCount(testId);
    assert.equal(exactCount, totalWrites, `Final aggregated count must match exact writes (${totalWrites})`);
  });

  await counter.reset(testId);
  await redis.quit();
});

test("Suite 7: Express HTTP Microservice API Routes on Port 3001", async (t) => {
  // Use Node test server instance
  let serverInstance;
  const TEST_PORT = 3001;

  await new Promise(resolve => {
    serverInstance = app.listen(TEST_PORT, resolve);
  });

  const baseUrl = `http://127.0.0.1:${TEST_PORT}`;
  const testId = "test:suite7:http";
  await counter.reset(testId);

  await t.test("POST /counter/:id/hit increments shard", async () => {
    const res = await fetch(`${baseUrl}/counter/${testId}/hit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ delta: 5 })
    });
    assert.equal(res.status, 200, "HTTP status must be 200");
    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.delta, 5);
  });

  await t.test("POST /counter/:id/sync forces rollup sync", async () => {
    const res = await fetch(`${baseUrl}/counter/${testId}/sync`, { method: "POST" });
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.synced, true);
    assert.equal(json.count, 5);
  });

  await t.test("GET /counter/:id returns cached count from rollup", async () => {
    const res = await fetch(`${baseUrl}/counter/${testId}`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.id, testId);
    assert.equal(json.count, 5);
    assert.equal(json.source, "rollup_cache");
  });

  await t.test("GET /counter/:id/exact returns scatter-gather count", async () => {
    const res = await fetch(`${baseUrl}/counter/${testId}/exact`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.count, 5);
    assert.equal(json.source, "exact_scatter_gather");
  });

  await t.test("GET /metrics returns service health", async () => {
    const res = await fetch(`${baseUrl}/metrics`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.status, "healthy");
    assert.equal(json.port, 3001);
  });

  await new Promise(resolve => serverInstance.close(resolve));
  rollupWorker.stop();
  try {
    await defaultRedisClient.quit();
  } catch {
    defaultRedisClient.disconnect();
  }
});
