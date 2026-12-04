/**
 * TelemetryPipeline.js - Unified Analytics Coordinator (RingBuffer + ShardedCounter + Sketches)
 *
 * Coordinates:
 *   1. Production non-blocking ingestion via EventBatcher + bounded RingBuffer
 *   2. Single-pipeline multi-URL batch flushing into 16-shard Redis counters + Redis PFADD
 *   3. Dirty-only pipelined background RollupWorker for O(1) total reads
 *   4. In-memory CountMinSketch Top-K (53.11 KB) + HyperLogLog(14) (16.00 KB)
 *   5. Explicit naive synchronous Redis baseline for side-by-side comparison
 */

import { ShardedCounter } from "./ShardedCounter.js";
import { RollupWorker } from "./RollupWorker.js";
import { TopKTracker } from "./TopKTracker.js";
import { HyperLogLog } from "./HyperLogLog.js";
import { EventBatcher } from "./EventBatcher.js";

export class TelemetryPipeline {
  /**
   * @param {import("ioredis").default} redisClient
   * @param {Object} [options]
   */
  constructor(redisClient, options = {}) {
    if (!redisClient) {
      throw new Error("TelemetryPipeline requires an active Redis client.");
    }

    this.redis = redisClient;
    this.numShards = options.numShards ?? 16;
    this.topK = options.topK ?? 10;
    this.epsilon = options.epsilon ?? 0.001;
    this.delta = options.delta ?? 0.01;
    this.hllPrecision = options.hllPrecision ?? 14;
    this.keyPrefix = options.keyPrefix || "l9";

    this.globalHllKey = `${this.keyPrefix}:visitors:hll`;
    this.totalClicksKey = `${this.keyPrefix}:clicks:total`;

    this.shardedCounter = new ShardedCounter(this.redis, {
      numShards: this.numShards,
      keyPrefix: `${this.keyPrefix}:counter`
    });

    this.rollupWorker = new RollupWorker(this.shardedCounter, this.redis, {
      intervalMs: options.rollupIntervalMs ?? 1000,
      keyPrefix: `${this.keyPrefix}:counter`
    });

    this.topKTracker = new TopKTracker(this.topK, this.epsilon, this.delta, true);
    this.localHll = new HyperLogLog(this.hllPrecision);

    this.simulatedSinkDelayMs = options.simulatedSinkDelayMs ?? 0;

    this.batcher = new EventBatcher(
      (batch, meta) => this.flushBatch(batch, meta),
      {
        bufferCapacity: options.bufferCapacity ?? 4096,
        maxBatchSize: options.maxBatchSize ?? 200,
        flushIntervalMs: options.flushIntervalMs ?? 50,
        overflowPolicy: options.overflowPolicy ?? "drop-oldest",
        maxConcurrentFlushes: 1,
        onError: (err) => {
          console.error("[TelemetryPipeline Flush Error]:", err.message);
        }
      }
    );

    this.totalAcceptedClicks = 0;
    this.naiveSyncClicks = 0;
    this.redisNetworkRoundTrips = 0;
    this.recentFlushes = [];
  }

  getLinkHllKey(shortCode) {
    return `${this.keyPrefix}:link:${shortCode}:hll`;
  }

  getNaiveLinkKey(shortCode) {
    return `${this.keyPrefix}:naive:${shortCode}:clicks`;
  }

  setSimulatedSinkDelay(delayMs) {
    const parsed = Math.max(0, Math.min(2000, Math.floor(Number(delayMs) || 0)));
    this.simulatedSinkDelayMs = parsed;
    return this.simulatedSinkDelayMs;
  }

  start() {
    this.batcher.start();
    this.rollupWorker.start();
  }

  async shutdown() {
    await this.batcher.shutdown();
    this.rollupWorker.stop();
    try {
      await this.rollupWorker.rollupDirty();
    } catch {
      // Ignore final rollup failures during teardown if Redis already disconnected
    }
  }

  /**
   * Challenge 1 (Category B): Single-Pipeline Multi-Sink Batch Flush
   *
   * Aggregates clicks across all distinct short codes in the drained batch,
   * dispatches all 16-shard counter INCRBY commands plus global and per-link Redis PFADD
   * commands in one single Redis pipeline, and updates local CMS + HLL sketches.
   *
   * @param {Array<{ snowflakeId: string, shortCode: string, ip: string, timestamp: number }>} batch
   * @param {Object} [meta]
   */
  async flushBatch(batch, meta = {}) {
    if (!batch || batch.length === 0) {
      return { flushed: 0, redisOps: 0, flushMs: 0 };
    }

    const startNs = process.hrtime.bigint();

    if (this.simulatedSinkDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.simulatedSinkDelayMs));
    }

    const shardCountsByCode = new Map();
    const totalByCode = new Map();
    const ipsByCode = new Map();
    const globalIps = new Set();

    for (let i = 0; i < batch.length; i++) {
      const { shortCode, ip } = batch[i];

      let shardArr = shardCountsByCode.get(shortCode);
      if (!shardArr) {
        shardArr = new Uint32Array(this.numShards);
        shardCountsByCode.set(shortCode, shardArr);
      }
      const shardSlot = Math.floor(Math.random() * this.numShards);
      shardArr[shardSlot]++;

      totalByCode.set(shortCode, (totalByCode.get(shortCode) || 0) + 1);

      const safeIp = String(ip || "0.0.0.0");
      globalIps.add(safeIp);

      let codeIpSet = ipsByCode.get(shortCode);
      if (!codeIpSet) {
        codeIpSet = new Set();
        ipsByCode.set(shortCode, codeIpSet);
      }
      codeIpSet.add(safeIp);
    }

    const pipeline = this.redis.pipeline();
    let redisOps = this.shardedCounter.appendMultiUrlOps(pipeline, shardCountsByCode);

    const uniqueGlobalIps = Array.from(globalIps);
    if (uniqueGlobalIps.length > 0) {
      pipeline.pfadd(this.globalHllKey, ...uniqueGlobalIps);
      redisOps++;
    }

    for (const [shortCode, codeIpSet] of ipsByCode.entries()) {
      const codeIps = Array.from(codeIpSet);
      if (codeIps.length > 0) {
        pipeline.pfadd(this.getLinkHllKey(shortCode), ...codeIps);
        redisOps++;
      }
    }

    pipeline.incrby(this.totalClicksKey, batch.length);
    redisOps++;

    const results = await pipeline.exec();
    for (const [err] of results) {
      if (err) {
        throw err;
      }
    }
    this.redisNetworkRoundTrips++;

    for (const [shortCode, count] of totalByCode.entries()) {
      this.topKTracker.process(shortCode, count);
      this.rollupWorker.markDirty(shortCode);
    }
    for (let i = 0; i < uniqueGlobalIps.length; i++) {
      this.localHll.add(uniqueGlobalIps[i]);
    }

    const flushMs = Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(2));

    this.recentFlushes.unshift({
      batchNumber: meta.batchNumber || this.batcher.flushCount,
      trigger: meta.trigger || "manual",
      batchSize: batch.length,
      distinctUrls: totalByCode.size,
      redisPipelineOps: redisOps,
      flushMs,
      timestamp: Date.now()
    });
    if (this.recentFlushes.length > 20) {
      this.recentFlushes.length = 20;
    }

    return { flushed: batch.length, redisOps, flushMs };
  }

  /**
   * Challenge 2A (Category B — Production Path): Sub-Microsecond Ring Buffer Enqueue
   *
   * @param {{ snowflakeId: string, shortCode: string, ip: string, timestamp: number }} event
   * @returns {{ accepted: boolean, enqueueMs: number }}
   */
  recordBuffered(event) {
    const startNs = process.hrtime.bigint();
    const accepted = this.batcher.enqueue(event);
    if (accepted) {
      this.totalAcceptedClicks++;
    }
    const enqueueMs = Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(4));
    return { accepted, enqueueMs };
  }

  /**
   * Challenge 2B (Category B — Naive Path): Blocking Per-Click Synchronous Redis Writes
   *
   * Holds the redirect handler open across serial Redis round trips without batching
   * or sharding, illustrating why unbuffered analytics destroy p99 redirect latency.
   *
   * @param {{ snowflakeId: string, shortCode: string, ip: string, timestamp: number }} event
   * @returns {Promise<{ syncWaitMs: number }>}
   */
  async recordSynchronous(event) {
    const startNs = process.hrtime.bigint();
    const safeIp = String(event.ip || "0.0.0.0");

    await this.redis.incr(this.getNaiveLinkKey(event.shortCode));
    await this.redis.pfadd(this.globalHllKey, safeIp);
    await this.redis.pfadd(this.getLinkHllKey(event.shortCode), safeIp);
    await this.redis.incr(this.totalClicksKey);

    this.redisNetworkRoundTrips += 4;
    this.naiveSyncClicks++;
    this.totalAcceptedClicks++;

    this.topKTracker.process(event.shortCode, 1);
    this.localHll.add(safeIp);

    const syncWaitMs = Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(3));
    return { syncWaitMs };
  }

  async _probeRedisKeyBytes(key) {
    try {
      const bytes = await this.redis.memory("USAGE", key);
      if (typeof bytes === "number") {
        return { bytes, source: "MEMORY USAGE" };
      }
    } catch {
      // ACL may restrict MEMORY USAGE on some managed Redis servers
    }

    try {
      const strBytes = await this.redis.strlen(key);
      return { bytes: Number(strBytes) || 0, source: "STRLEN" };
    } catch {
      return { bytes: 0, source: "unavailable" };
    }
  }

  /**
   * Queries per-link click rollup, exact shard sum, shard skew, and unique visitors.
   * @param {string} shortCode
   */
  async getLinkAnalytics(shortCode) {
    const [cachedRollupClicks, exactShardedClicks, naiveSingleKeyRaw, uniqueVisitors, shards] =
      await Promise.all([
        this.rollupWorker.getCachedTotal(shortCode),
        this.shardedCounter.getExactCount(shortCode),
        this.redis.get(this.getNaiveLinkKey(shortCode)),
        this.redis.pfcount(this.getLinkHllKey(shortCode)),
        this.shardedCounter.getShards(shortCode)
      ]);

    const naiveSingleKeyClicks = Number(naiveSingleKeyRaw) || 0;

    return {
      shortCode,
      cachedRollupClicks,
      exactShardedClicks,
      naiveSingleKeyClicks,
      totalPersistedClicks: exactShardedClicks + naiveSingleKeyClicks,
      cmsEstimatedClicks: this.topKTracker.query(shortCode),
      uniqueVisitorsRedis: uniqueVisitors,
      numShards: this.numShards,
      shards
    };
  }

  /**
   * Returns unified gateway telemetry for the dashboard and API inspection.
   */
  async getOverviewAnalytics(topLimit = this.topK) {
    const topRaw = this.topKTracker.getTopK().slice(0, Math.max(1, Math.min(50, topLimit)));
    const topCodes = topRaw.map((entry) => entry.key);

    const [cachedRollups, redisTotalRaw, redisGlobalUniques, redisHllMem] = await Promise.all([
      this.rollupWorker.getCachedTotals(topCodes),
      this.redis.get(this.totalClicksKey),
      this.redis.pfcount(this.globalHllKey),
      this._probeRedisKeyBytes(this.globalHllKey)
    ]);

    const topK = topRaw.map((entry, idx) => ({
      rank: idx + 1,
      shortCode: entry.key,
      cmsEstimate: entry.count,
      rollupClicks: cachedRollups.get(entry.key) || 0
    }));

    const batchStats = this.batcher.getStats();
    const naiveBaselineCalls = this.totalAcceptedClicks * 4;
    const savedCalls = Math.max(0, naiveBaselineCalls - this.redisNetworkRoundTrips);
    const redisCallsSavedPct =
      naiveBaselineCalls > 0
        ? Number(((savedCalls / naiveBaselineCalls) * 100).toFixed(2))
        : 0;

    const cmsBytes = this.topKTracker.getMemoryUsage();
    const localHllBytes = this.localHll.getMemoryUsage();

    return {
      totalAcceptedClicks: this.totalAcceptedClicks,
      totalPersistedClicksRedis: Number(redisTotalRaw) || 0,
      naiveSyncClicks: this.naiveSyncClicks,
      redisNetworkRoundTrips: this.redisNetworkRoundTrips,
      redisCallsSavedPct,
      uniqueVisitors: {
        localHllCount: this.localHll.count(),
        redisPfCount: redisGlobalUniques,
        theoreticalStdErrPct: Number((this.localHll.getStandardError() * 100).toFixed(3)),
        localHllKB: Number((localHllBytes / 1024).toFixed(2)),
        redisHllKB: Number((redisHllMem.bytes / 1024).toFixed(2)),
        redisMemoryMetric: redisHllMem.source
      },
      sketchMemory: {
        cmsBytes,
        cmsKB: Number((cmsBytes / 1024).toFixed(2)),
        hllBytes: localHllBytes,
        hllKB: Number((localHllBytes / 1024).toFixed(2)),
        totalLocalKB: Number(((cmsBytes + localHllBytes) / 1024).toFixed(2))
      },
      batcher: {
        ...batchStats,
        simulatedSinkDelayMs: this.simulatedSinkDelayMs,
        dirtyRollupPending: this.rollupWorker.dirtyIds.size
      },
      topK,
      recentFlushes: this.recentFlushes
    };
  }

  /**
   * Resets local sketches, batcher counters, and optionally removes Redis telemetry keys.
   */
  async resetAnalytics({ clearRedis = true } = {}) {
    this.topKTracker.clear();
    this.localHll.clear();
    this.batcher.buffer.clear();
    this.rollupWorker.dirtyIds.clear();
    this.totalAcceptedClicks = 0;
    this.naiveSyncClicks = 0;
    this.redisNetworkRoundTrips = 0;
    this.recentFlushes = [];

    if (clearRedis) {
      let cursor = "0";
      const patterns = [
        `${this.keyPrefix}:counter:*`,
        `${this.keyPrefix}:link:*`,
        `${this.keyPrefix}:naive:*`
      ];

      await this.redis.del(this.globalHllKey, this.totalClicksKey);
      for (const pattern of patterns) {
        cursor = "0";
        do {
          const [nextCursor, keys] = await this.redis.scan(cursor, "MATCH", pattern, "COUNT", 250);
          cursor = nextCursor;
          if (keys.length > 0) {
            await this.redis.del(...keys);
          }
        } while (cursor !== "0");
      }
    }
  }
}

export default TelemetryPipeline;
