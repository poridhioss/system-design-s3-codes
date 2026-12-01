/**
 * test_streaming_analytics.js - Single Consolidated Verification Suite
 *
 * Validates deterministic dataset generation, chunked NDJSON streaming,
 * Count-Min Sketch + HyperLogLog fixed-memory execution, pipelined Cloud Redis
 * HyperLogLog integration, comparison reporting, and end-to-end replay/reset.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRedisClient } from "./redisClient.js";
import { LogGenerator, generateLogFile } from "./LogGenerator.js";
import { parseLogLine, streamAccessLogs } from "./LogStreamer.js";
import { TopKTracker } from "./TopKTracker.js";
import { HyperLogLog } from "./HyperLogLog.js";
import { StreamingAnalyticsService } from "./StreamingAnalyticsService.js";

test("Suite 1: Deterministic LogGenerator Produces Reproducible Zipfian Events", async (t) => {
  await t.test("Two generators with identical seed emit identical event streams", () => {
    const g1 = new LogGenerator();
    const g2 = new LogGenerator();

    for (let i = 0; i < 500; i++) {
      assert.deepEqual(g1.nextEvent(i), g2.nextEvent(i));
    }
  });

  await t.test("generateLogFile writes exact line count in valid NDJSON", () => {
    const tmpFile = path.join(os.tmpdir(), `l7_test_gen_${Date.now()}.ndjson`);
    const summary = generateLogFile(tmpFile, 1200);
    assert.equal(summary.count, 1200);

    const lines = fs.readFileSync(tmpFile, "utf8").trim().split("\n");
    assert.equal(lines.length, 1200);
    const first = JSON.parse(lines[0]);
    assert.equal(typeof first.url, "string");
    assert.equal(typeof first.ip, "string");

    fs.unlinkSync(tmpFile);
  });
});

test("Suite 2: LogStreamer Bounded Chunked NDJSON Parsing", async (t) => {
  await t.test("parseLogLine accepts valid events and rejects blank or malformed lines", () => {
    assert.equal(parseLogLine("   "), null);
    assert.equal(parseLogLine("{bad-json"), null);
    assert.equal(parseLogLine(JSON.stringify({ url: "/only-url" })), null);

    const valid = parseLogLine(JSON.stringify({ ts: 100, ip: "45.1.2.3", method: "GET", url: "/pricing", status: 200 }));
    assert.deepEqual(valid, {
      ts: 100,
      ip: "45.1.2.3",
      method: "GET",
      url: "/pricing",
      status: 200
    });
  });

  await t.test("streamAccessLogs reads NDJSON in configured batch sizes and respects limit", async () => {
    const tmpFile = path.join(os.tmpdir(), `l7_test_stream_${Date.now()}.ndjson`);
    generateLogFile(tmpFile, 1000);
    fs.appendFileSync(tmpFile, "not-valid-json\n");

    const batches = [];
    const stats = await streamAccessLogs(
      tmpFile,
      async (batch) => {
        batches.push(batch.length);
      },
      { batchSize: 200, limit: 550 }
    );

    assert.equal(stats.validEvents, 550);
    assert.equal(stats.readBufferBytes, 64 * 1024);
    assert.deepEqual(batches, [200, 200, 150]);

    fs.unlinkSync(tmpFile);
  });
});

test("Suite 3: Inherited TopKTracker and HyperLogLog Fixed-Memory Integration", async (t) => {
  await t.test("Sketches keep exact fixed byte sizes and track heavy hitters plus duplicates", () => {
    const tracker = new TopKTracker(10, 0.001, 0.01, true);
    const hll = new HyperLogLog(14);

    assert.equal(tracker.getMemoryUsage(), 54380);
    assert.equal(hll.getMemoryUsage(), 16384);

    for (let i = 0; i < 500; i++) {
      tracker.process("/api/v1/feed", 1);
      hll.add("45.10.20.99"); // Same IP repeated 500 times
    }
    for (let i = 0; i < 120; i++) {
      tracker.process("/checkout", 1);
      hll.add(`45.10.30.${i % 50}`); // 50 distinct IPs
    }

    const top = tracker.getTopK();
    assert.equal(top[0].key, "/api/v1/feed");
    assert.ok(top[0].count >= 500);
    assert.ok(Math.abs(hll.count() - 51) <= 5, `Expected ~51 uniques, got ${hll.count()}`);
  });
});

test("Suite 4: StreamingAnalyticsService Pipelined Cloud Redis Integration", async (t) => {
  const redis = createRedisClient();
  t.after(async () => {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  });
  await redis.connect();
  const service = new StreamingAnalyticsService(redis, { redisKeyPrefix: "test:l7:suite4" });
  await service.reset({ clearRedis: true, trackExact: true });

  await t.test("ingestBatch updates local sketches and pipelines Redis PFADD + INCRBY", async () => {
    const generator = new LogGenerator();
    const events = [];
    for (let i = 0; i < 4000; i++) {
      events.push(generator.nextEvent(i));
    }

    const res = await service.ingestBatch(events, { trackExact: true });
    assert.equal(res.ingested, 4000);

    const uniqueStats = await service.getUniqueStats();
    assert.equal(uniqueStats.totalEventsLocal, 4000);
    assert.equal(uniqueStats.totalEventsRedis, 4000);
    assert.ok(uniqueStats.exactUniques > 0);
    assert.ok(uniqueStats.localErrorPct < 3.0, `Local HLL error too high: ${uniqueStats.localErrorPct}%`);
    assert.ok(uniqueStats.redisErrorPct < 3.0, `Redis HLL error too high: ${uniqueStats.redisErrorPct}%`);
  });

  await service.reset({ clearRedis: true, trackExact: false });
});

test("Suite 5: Side-by-Side Comparison Report Accuracy and Memory Reduction", async (t) => {
  const redis = createRedisClient();
  t.after(async () => {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  });
  await redis.connect();
  const service = new StreamingAnalyticsService(redis, { redisKeyPrefix: "test:l7:suite5" });
  await service.reset({ clearRedis: true, trackExact: true });

  await t.test("getComparisonReport computes recall, error deltas, and memory ratios", async () => {
    const generator = new LogGenerator();
    const events = [];
    for (let i = 0; i < 10000; i++) {
      events.push(generator.nextEvent(i));
    }
    await service.ingestBatch(events, { trackExact: true });

    const report = await service.getComparisonReport();
    assert.equal(report.eventsProcessed, 10000);
    assert.equal(report.localSketches.totalBytes, 70764);
    assert.ok(report.redisNativeHll.estimate > 0);
    assert.ok(report.exactBaseline.topKRecallPct >= 90);
    assert.ok(report.exactBaseline.memoryReductionFactor > 1);
  });

  await service.reset({ clearRedis: true, trackExact: false });
});

test("Suite 6: End-to-End File Stream Replay and Clean Reset Lifecycle", async (t) => {
  const redis = createRedisClient();
  const tmpFile = path.join(os.tmpdir(), `l7_test_replay_${Date.now()}.ndjson`);

  t.after(async () => {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  });

  await redis.connect();
  const service = new StreamingAnalyticsService(redis, { redisKeyPrefix: "test:l7:suite6" });
  await service.reset({ clearRedis: true, trackExact: true });

  generateLogFile(tmpFile, 6000);

  await t.test("streamAccessLogs feeds batches into StreamingAnalyticsService and aligns Redis + local HLL", async () => {
    const streamStats = await streamAccessLogs(
      tmpFile,
      async (batch) => {
        await service.ingestBatch(batch, { trackExact: true });
      },
      { batchSize: 2000 }
    );

    assert.equal(streamStats.validEvents, 6000);
    const report = await service.getComparisonReport();
    assert.equal(report.eventsProcessed, 6000);
    assert.equal(report.localSketches.totalBytes, 70764);
    assert.ok(report.cardinalityComparison.localErrorPct < 3.0);
    assert.ok(report.cardinalityComparison.redisErrorPct < 3.0);
  });

  await t.test("reset clears local sketches, exact maps, and Cloud Redis keys", async () => {
    await service.reset({ clearRedis: true, trackExact: false });
    const stats = await service.getUniqueStats();
    assert.equal(stats.totalEventsLocal, 0);
    assert.equal(stats.totalEventsRedis, 0);
    assert.equal(stats.localHllUniques, 0);
    assert.equal(stats.redisHllUniques, 0);
  });
});
