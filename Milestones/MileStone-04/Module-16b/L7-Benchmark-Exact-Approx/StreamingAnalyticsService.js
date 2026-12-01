/**
 * StreamingAnalyticsService.js - Dual-Engine Streaming Analytics Coordinator
 *
 * Combines:
 * 1. Local TopKTracker (CountMinSketch 53.11 KB + BoundedMinHeap) for URL frequency
 * 2. Local HyperLogLog(14) (16.00 KB Uint8Array) for unique visitor estimation
 * 3. Pipelined Cloud Redis Native HyperLogLog (PFADD / PFCOUNT) for shared cluster cardinality
 */

import { TopKTracker } from "./TopKTracker.js";
import { HyperLogLog } from "./HyperLogLog.js";

export class StreamingAnalyticsService {
  /**
   * @param {import("ioredis").default} redisClient Connected or lazy ioredis client
   * @param {Object} options Service tuning options
   */
  constructor(redisClient, options = {}) {
    this.redis = redisClient;
    this.topK = options.topK ?? 10;
    this.epsilon = options.epsilon ?? 0.001;
    this.delta = options.delta ?? 0.01;
    this.hllPrecision = options.hllPrecision ?? 14;
    this.redisKeyPrefix = options.redisKeyPrefix || "analytics:l7";
    this.redisHllKey = `${this.redisKeyPrefix}:visitors:hll`;
    this.redisTotalKey = `${this.redisKeyPrefix}:events:total`;

    this.topKTracker = new TopKTracker(this.topK, this.epsilon, this.delta, true);
    this.localHll = new HyperLogLog(this.hllPrecision);

    this.totalIngested = 0;
    this.totalIngestMs = 0;

    // Optional exact verification state (disabled by default for fixed-memory operation)
    this.exactUrlMap = null;
    this.exactVisitorSet = null;
  }

  /**
   * Resets local sketches and optionally clears remote Redis analytics keys.
   * @param {Object} options
   */
  async reset(options = {}) {
    const clearRedis = options.clearRedis ?? true;
    const trackExact = options.trackExact ?? false;

    this.topKTracker = new TopKTracker(this.topK, this.epsilon, this.delta, true);
    this.localHll = new HyperLogLog(this.hllPrecision);
    this.totalIngested = 0;
    this.totalIngestMs = 0;

    if (trackExact) {
      this.exactUrlMap = new Map();
      this.exactVisitorSet = new Set();
    } else {
      this.exactUrlMap = null;
      this.exactVisitorSet = null;
    }

    if (clearRedis && this.redis) {
      await this.redis.del(this.redisHllKey, this.redisTotalKey);
    }
  }

  /**
   * Ingests a batch of access log events into local sketches and pipelined Redis HLL.
   *
   * @param {Array<{ url: string, ip: string }>} events
   * @param {Object} options
   * @returns {Promise<{ ingested: number, elapsedMs: number }>}
   */
  async ingestBatch(events, options = {}) {
    if (!events || events.length === 0) {
      return { ingested: 0, elapsedMs: 0 };
    }

    const trackExact = options.trackExact ?? (this.exactUrlMap !== null);
    if (trackExact && (!this.exactUrlMap || !this.exactVisitorSet)) {
      this.exactUrlMap = new Map();
      this.exactVisitorSet = new Set();
    }

    const startNs = process.hrtime.bigint();
    const ips = new Array(events.length);

    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const url = String(event.url);
      const ip = String(event.ip);

      this.topKTracker.process(url, 1);
      this.localHll.add(ip);
      ips[i] = ip;

      if (trackExact) {
        this.exactUrlMap.set(url, (this.exactUrlMap.get(url) || 0) + 1);
        this.exactVisitorSet.add(ip);
      }
    }

    // Batch Redis PFADD + INCRBY commands through a single pipelined round trip
    const pipeline = this.redis.pipeline();
    const chunkSize = 5000;
    for (let offset = 0; offset < ips.length; offset += chunkSize) {
      const slice = ips.slice(offset, offset + chunkSize);
      pipeline.pfadd(this.redisHllKey, ...slice);
    }
    pipeline.incrby(this.redisTotalKey, events.length);

    const results = await pipeline.exec();
    for (const [err] of results) {
      if (err) {
        throw err;
      }
    }

    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    this.totalIngested += events.length;
    this.totalIngestMs += elapsedMs;

    return { ingested: events.length, elapsedMs };
  }

  /**
   * Returns Top-K heavy-hitter URLs tracked by Count-Min Sketch + BoundedMinHeap.
   * @param {number} limit
   */
  getTopK(limit = this.topK) {
    const safeLimit = Math.max(1, Math.floor(limit));
    const entries = this.topKTracker.getTopK().slice(0, safeLimit);

    return entries.map((entry, idx) => {
      const base = {
        rank: idx + 1,
        url: entry.key,
        estimatedCount: entry.count
      };

      if (this.exactUrlMap) {
        const exactCount = this.exactUrlMap.get(entry.key) || 0;
        base.exactCount = exactCount;
        base.overestimation = entry.count - exactCount;
      }

      return base;
    });
  }

  /**
   * Reads physical byte usage of a Redis key using MEMORY USAGE with STRLEN fallback
   * if server ACL restricts the MEMORY command.
   * @param {string} key
   */
  async _probeRedisKeyBytes(key) {
    try {
      const bytes = await this.redis.memory("USAGE", key);
      if (typeof bytes === "number") {
        return { bytes, source: "MEMORY USAGE" };
      }
    } catch {
      // ACL may restrict MEMORY USAGE on some managed Redis instances
    }

    try {
      const strBytes = await this.redis.strlen(key);
      return { bytes: Number(strBytes) || 0, source: "STRLEN" };
    } catch {
      return { bytes: 0, source: "unavailable" };
    }
  }

  /**
   * Queries unique visitor estimates from both local HyperLogLog and Redis PFCOUNT.
   */
  async getUniqueStats() {
    const [redisUniques, redisTotalRaw, redisMem] = await Promise.all([
      this.redis.pfcount(this.redisHllKey),
      this.redis.get(this.redisTotalKey),
      this._probeRedisKeyBytes(this.redisHllKey)
    ]);

    const localUniques = this.localHll.count();
    const exactUniques = this.exactVisitorSet ? this.exactVisitorSet.size : null;

    const localVsRedisDeltaPct =
      redisUniques > 0
        ? Number(((Math.abs(localUniques - redisUniques) / redisUniques) * 100).toFixed(3))
        : 0;

    const localErrorPct =
      exactUniques && exactUniques > 0
        ? Number(((Math.abs(localUniques - exactUniques) / exactUniques) * 100).toFixed(3))
        : null;

    const redisErrorPct =
      exactUniques && exactUniques > 0
        ? Number(((Math.abs(redisUniques - exactUniques) / exactUniques) * 100).toFixed(3))
        : null;

    return {
      totalEventsLocal: this.totalIngested,
      totalEventsRedis: Number(redisTotalRaw) || 0,
      exactUniques,
      localHllUniques: localUniques,
      redisHllUniques: redisUniques,
      localErrorPct,
      redisErrorPct,
      localVsRedisDeltaPct,
      theoreticalStdErrPct: Number((this.localHll.getStandardError() * 100).toFixed(3)),
      localHllBytes: this.localHll.getMemoryUsage(),
      redisHllBytes: redisMem.bytes,
      redisHllMemoryMetric: redisMem.source
    };
  }

  /**
   * Builds a full side-by-side accuracy and memory comparison across local sketches,
   * Redis HyperLogLog, and exact ground truth (when exact verification mode ran).
   */
  async getComparisonReport() {
    const uniques = await this.getUniqueStats();
    const topK = this.getTopK(this.topK);

    const cmsBytes = this.topKTracker.getMemoryUsage();
    const localHllBytes = this.localHll.getMemoryUsage();
    const totalSketchBytes = cmsBytes + localHllBytes;

    let exactSummary = null;
    if (this.exactUrlMap && this.exactVisitorSet) {
      const sortedTrueTopK = [...this.exactUrlMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, this.topK);
      const trueTopKeys = new Set(sortedTrueTopK.map(([url]) => url));
      const matched = topK.filter((item) => trueTopKeys.has(item.url)).length;
      const estimatedExactBytes =
        this.exactUrlMap.size * 96 + this.exactVisitorSet.size * 80;

      exactSummary = {
        distinctUrls: this.exactUrlMap.size,
        distinctVisitors: this.exactVisitorSet.size,
        topKRecallPct: Number(((matched / this.topK) * 100).toFixed(1)),
        estimatedExactMemoryMB: Number((estimatedExactBytes / (1024 * 1024)).toFixed(2)),
        memoryReductionFactor: Number((estimatedExactBytes / totalSketchBytes).toFixed(1))
      };
    }

    return {
      eventsProcessed: this.totalIngested,
      ingestDurationMs: Number(this.totalIngestMs.toFixed(2)),
      localSketches: {
        cmsBytes,
        cmsKB: Number((cmsBytes / 1024).toFixed(2)),
        hllBytes: localHllBytes,
        hllKB: Number((localHllBytes / 1024).toFixed(2)),
        totalBytes: totalSketchBytes,
        totalKB: Number((totalSketchBytes / 1024).toFixed(2))
      },
      redisNativeHll: {
        key: this.redisHllKey,
        estimate: uniques.redisHllUniques,
        bytes: uniques.redisHllBytes,
        kb: Number((uniques.redisHllBytes / 1024).toFixed(2)),
        memoryMetric: uniques.redisHllMemoryMetric
      },
      cardinalityComparison: {
        exactUniques: uniques.exactUniques,
        localHllUniques: uniques.localHllUniques,
        redisHllUniques: uniques.redisHllUniques,
        localErrorPct: uniques.localErrorPct,
        redisErrorPct: uniques.redisErrorPct,
        localVsRedisDeltaPct: uniques.localVsRedisDeltaPct
      },
      exactBaseline: exactSummary,
      topKPreview: topK.slice(0, 5)
    };
  }
}

export default StreamingAnalyticsService;
