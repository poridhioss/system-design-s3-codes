/**
 * server.js - Production URL Shortener & Real-Time Analytics Gateway (Port 3001)
 *
 * Combines:
 *   - Durable PostgreSQL short_links (Snowflake 64-bit BIGINT primary keys)
 *   - Multi-tier Cache-Aside (L1 bounded LRU/TTL -> L2 Cloud Redis -> PostgreSQL)
 *   - Non-blocking EventBatcher + RingBuffer decoupling HTTP 302 redirects from telemetry
 *   - Single-pipeline 16-shard counters, dirty-only RollupWorker, CMS Top-K, and HLL
 *   - Minimal split-screen Chrome DevTools Waterfall UI (static/index.html)
 */

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDbPool, ensureSchema, diagnosePgError } from "./dbClient.js";
import { createRedisClient } from "./redisClient.js";
import { SnowflakeGenerator } from "./SnowflakeGenerator.js";
import { UrlStore } from "./UrlStore.js";
import { TelemetryPipeline } from "./TelemetryPipeline.js";
import { RedirectGateway } from "./RedirectGateway.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const staticDir = path.join(__dirname, "static");

export const PORT = Number(process.env.PORT) || 3001;

const BURST_CODES = [
  "go-k8s",
  "sys-des3",
  "redis-lab",
  "node-perf",
  "cms-docs",
  "hll-paper",
  "kafka-tips",
  "otel-guide",
  "fluent-bit",
  "ring-buf"
];

function pickZipfBurstCode() {
  const r = Math.random();
  if (r < 0.35) return BURST_CODES[0];
  if (r < 0.56) return BURST_CODES[1];
  if (r < 0.70) return BURST_CODES[2];
  if (r < 0.80) return BURST_CODES[3];
  return BURST_CODES[Math.floor(Math.random() * BURST_CODES.length)];
}

/**
 * Extracts client IP safely behind reverse proxies or simulated load tests.
 * @param {import("express").Request} req
 * @returns {string}
 */
export function extractClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim().length > 0) {
    return forwarded.split(",")[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return String(forwarded[0]).split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "127.0.0.1";
}

/**
 * Builds an isolated gateway context (Express app + stores + lifecycle hooks).
 * Useful for both standalone CLI startup and automated HTTP integration tests.
 *
 * @param {Object} [options]
 */
export function createGatewayContext(options = {}) {
  const dbPool = options.dbPool || createDbPool(options.dbOptions);
  const redis = options.redis || createRedisClient(options.redisOptions);
  const ownedDb = !options.dbPool;
  const ownedRedis = !options.redis;

  const snowflake = new SnowflakeGenerator({ workerId: options.workerId ?? 1 });
  const urlStore = new UrlStore(dbPool, redis, {
    redisPrefix: options.urlRedisPrefix || "l9:url",
    l1MaxEntries: options.l1MaxEntries ?? 5000,
    l1TtlMs: options.l1TtlMs ?? 30000
  });

  const telemetry = new TelemetryPipeline(redis, {
    keyPrefix: options.telemetryPrefix || "l9",
    numShards: options.numShards ?? 16,
    topK: options.topK ?? 10,
    bufferCapacity: options.bufferCapacity ?? 4096,
    maxBatchSize: options.maxBatchSize ?? 200,
    flushIntervalMs: options.flushIntervalMs ?? 50,
    rollupIntervalMs: options.rollupIntervalMs ?? 1000
  });

  const gateway = new RedirectGateway({ urlStore, telemetry, snowflake });
  let burstIpSeq = 1;

  function nextBurstIp(distinct = true) {
    if (!distinct) {
      return "198.51.100.42";
    }
    const idx = burstIpSeq++;
    const o2 = (idx >>> 8) & 255;
    const o3 = idx & 255;
    const o4 = ((idx * 131 + 17) % 250) + 1;
    return `45.${o2}.${o3}.${o4}`;
  }

  const app = express();
  app.set("trust proxy", true);
  app.disable("x-powered-by");
  app.disable("etag");
  app.use(express.json({ limit: "1mb" }));

  let initialized = false;
  let initPromise = null;

  async function init() {
    if (initialized) {
      return;
    }
    if (!initPromise) {
      initPromise = (async () => {
        if (redis.status === "wait") {
          await redis.connect();
        }
        await ensureSchema(dbPool);
        if (options.seedLinks !== false) {
          await urlStore.ensureSeeded(options.seedCount ?? 1000);
        }
        telemetry.start();
        initialized = true;
      })();
    }
    return initPromise;
  }

  async function shutdown() {
    await telemetry.shutdown();
    if (ownedRedis) {
      try {
        await redis.quit();
      } catch {
        redis.disconnect();
      }
    }
    if (ownedDb) {
      await dbPool.end().catch(() => {});
    }
  }

  // Static Dashboard Assets (Sole permitted static/ subdirectory in Capstone Lab)
  app.use("/static", express.static(staticDir));
  app.get("/", (req, res) => {
    res.sendFile(path.join(staticDir, "index.html"));
  });

  // 1. Health Check (Registered strictly BEFORE /:shortCode)
  app.get("/health", async (req, res) => {
    let pgOk = false;
    let redisOk = false;

    try {
      await dbPool.query("SELECT 1");
      pgOk = true;
    } catch {
      pgOk = false;
    }

    try {
      const pong = await redis.ping();
      redisOk = pong === "PONG";
    } catch {
      redisOk = false;
    }

    res.status(pgOk && redisOk ? 200 : 503).json({
      status: pgOk && redisOk ? "healthy" : "degraded",
      port: PORT,
      mode: gateway.defaultMode,
      postgresReachable: pgOk,
      redisReachable: redisOk,
      uptimeSeconds: Math.round(process.uptime()),
      cache: urlStore.getCacheStats(),
      batcher: telemetry.batcher.getStats(),
      simulatedSinkDelayMs: telemetry.simulatedSinkDelayMs
    });
  });

  // 2. Link Management Endpoints (Snowflake ID + Base62 + PostgreSQL + Cache Warm)
  app.post("/links", async (req, res) => {
    try {
      await init();
      const { targetUrl, customCode } = req.body || {};
      const created = await gateway.shortenUrl({ targetUrl, customCode });

      res.status(201).json({
        success: true,
        ...created,
        shortPath: `/${created.shortCode}`
      });
    } catch (err) {
      const status = err.statusCode || 500;
      res.status(status).json({ success: false, error: err.message });
    }
  });

  app.get("/links", async (req, res) => {
    try {
      await init();
      const limit = Number(req.query.limit) || 20;
      const links = await urlStore.listLinks(limit);
      res.json({ count: links.length, links });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. Analytics & Telemetry Endpoints
  app.get("/analytics/overview", async (req, res) => {
    try {
      await init();
      const topLimit = Number(req.query.limit) || 10;
      const overview = await telemetry.getOverviewAnalytics(topLimit);
      res.json({
        mode: gateway.defaultMode,
        cache: urlStore.getCacheStats(),
        ...overview
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/analytics/top-k", async (req, res) => {
    try {
      await init();
      const limit = Number(req.query.limit) || 10;
      const overview = await telemetry.getOverviewAnalytics(limit);
      res.json({
        totalAcceptedClicks: overview.totalAcceptedClicks,
        sketchMemoryKB: overview.sketchMemory.cmsKB,
        count: overview.topK.length,
        topK: overview.topK
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/analytics/uniques", async (req, res) => {
    try {
      await init();
      const overview = await telemetry.getOverviewAnalytics();
      res.json({
        totalAcceptedClicks: overview.totalAcceptedClicks,
        ...overview.uniqueVisitors
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/analytics/flushes", async (req, res) => {
    try {
      await init();
      res.json({
        flushCount: telemetry.batcher.flushCount,
        totalFlushedEvents: telemetry.batcher.totalFlushedEvents,
        recentFlushes: telemetry.recentFlushes
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get("/analytics/link/:shortCode", async (req, res) => {
    try {
      await init();
      const { shortCode } = req.params;
      const [lookup, linkStats] = await Promise.all([
        urlStore.lookupCacheAside(shortCode),
        telemetry.getLinkAnalytics(shortCode)
      ]);
      res.json({
        exists: lookup.found,
        targetUrl: lookup.targetUrl,
        ...linkStats
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post("/analytics/burst", async (req, res) => {
    try {
      await init();
      const requestedCount = Math.max(1, Math.min(2000, Number(req.body?.count) || 500));
      const activeMode =
        req.body?.mode === "naive" || req.body?.mode === "production"
          ? req.body.mode
          : gateway.defaultMode;
      const distinctIp = req.body?.distinctIp !== false;
      const executedCount = activeMode === "naive" ? Math.min(requestedCount, 250) : requestedCount;
      const maxSamples = Math.max(1, Math.min(20, Number(req.body?.maxSamples) || 20));
      const concurrency = activeMode === "naive" ? 15 : 25;
      const sampleEvery = Math.max(1, Math.floor(executedCount / maxSamples));

      let nextIdx = 0;
      const sampledTraces = [];
      const t0 = performance.now();

      async function worker() {
        while (nextIdx < executedCount) {
          const idx = nextIdx++;
          const shortCode = pickZipfBurstCode();
          const clientIp = nextBurstIp(distinctIp);
          const result = await gateway.resolveAndTrack(shortCode, clientIp, { mode: activeMode });
          if (idx % sampleEvery === 0 && sampledTraces.length < maxSamples) {
            sampledTraces.push({
              simulatedStatus: result.found ? 302 : 404,
              simulatedIp: clientIp,
              ...result
            });
          }
        }
      }

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      const elapsedMs = performance.now() - t0;

      res.json({
        success: true,
        mode: activeMode,
        requestedCount,
        executedCount,
        elapsedMs: Number(elapsedMs.toFixed(1)),
        rps: Math.round((executedCount / Math.max(1, elapsedMs)) * 1000),
        sampledTraces
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. Admin, Mode Switch, Cache Eviction & Chaos Endpoints
  app.post("/admin/mode", (req, res) => {
    try {
      const mode = gateway.setMode(req.body?.mode);
      res.json({ success: true, mode });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.post("/admin/cache/evict", async (req, res) => {
    try {
      const clearL1 = req.body?.clearL1 !== false;
      const clearL2 = req.body?.clearL2 !== false;
      const result = await urlStore.evictCaches({ clearL1, clearL2 });
      res.json({ success: true, clearL1, clearL2, ...result });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post("/admin/chaos", (req, res) => {
    const sinkDelayMs = telemetry.setSimulatedSinkDelay(req.body?.sinkDelayMs ?? 0);
    res.json({ success: true, simulatedSinkDelayMs: sinkDelayMs });
  });

  app.post("/admin/rollup/sync", async (req, res) => {
    try {
      await init();
      const updated = await telemetry.rollupWorker.rollupAll();
      res.json({ success: true, rolledUpCount: Object.keys(updated).length });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post("/admin/reset", async (req, res) => {
    try {
      await init();
      await telemetry.resetAnalytics({ clearRedis: true });
      await urlStore.evictCaches({ clearL1: true, clearL2: true });
      telemetry.setSimulatedSinkDelay(0);
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Quiet browser favicon probes without polluting analytics
  app.get("/favicon.ico", (req, res) => res.status(204).end());

  // 5. Critical Path: URL Redirect Handler (Must remain LAST)
  app.get("/:shortCode", async (req, res) => {
    try {
      await init();
      const { shortCode } = req.params;
      const requestedMode =
        req.query.mode === "naive" || req.query.mode === "production"
          ? req.query.mode
          : undefined;
      const clientIp = extractClientIp(req);

      const result = await gateway.resolveAndTrack(shortCode, clientIp, {
        mode: requestedMode
      });

      res.setHeader("Cache-Control", "no-store, private");
      res.setHeader("X-Redirect-Mode", result.mode);
      res.setHeader("X-Lookup-Tier", result.lookupTier);

      if (!result.found) {
        return res.status(404).json({
          error: "Short link not found",
          shortCode,
          lookupTier: result.lookupTier,
          mode: result.mode,
          timing: result.timing
        });
      }

      const telemetryMs =
        result.mode === "naive" ? result.timing.syncWaitMs : result.timing.enqueueMs;

      res.setHeader("X-Request-Id", result.snowflakeId);
      res.setHeader(
        "Server-Timing",
        `lookup;dur=${result.timing.lookupMs}, telemetry;dur=${telemetryMs}, total;dur=${result.timing.totalMs}`
      );

      // Dashboard waterfall probe (?trace=1) returns structured telemetry without cross-origin redirect blocking
      if (req.query.trace === "1") {
        return res.json({
          simulatedStatus: 302,
          location: result.targetUrl,
          ...result
        });
      }

      return res.redirect(302, result.targetUrl);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  return {
    app,
    dbPool,
    redis,
    snowflake,
    urlStore,
    telemetry,
    gateway,
    init,
    shutdown
  };
}

// Direct CLI execution bootstrap
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ctx = createGatewayContext();

  try {
    await ctx.init();
    const server = ctx.app.listen(PORT, () => {
      console.log("=".repeat(72));
      console.log(`  URL Shortener & Real-Time Analytics Gateway running on port ${PORT}`);
      console.log(`  Dashboard UI       : http://127.0.0.1:${PORT}/`);
      console.log(`  Shorten URL        : POST /links`);
      console.log(`  Redirect Fast Path : GET  /:shortCode`);
      console.log(`  Live Analytics     : GET  /analytics/overview`);
      console.log("=".repeat(72));
    });

    // Keep HTTP sockets warm past reverse-proxy idle windows
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

    let closing = false;
    const handleSignal = async () => {
      if (closing) return;
      closing = true;
      console.log("\n[INFO] Draining buffered click telemetry before exit...");
      server.close(async () => {
        await ctx.shutdown();
        process.exit(0);
      });
    };

    process.on("SIGINT", handleSignal);
    process.on("SIGTERM", handleSignal);
  } catch (err) {
    diagnosePgError(err);
    console.error(`[FATAL] Gateway startup failed: ${err.message}`);
    await ctx.shutdown();
    process.exit(1);
  }
}

export default createGatewayContext;
