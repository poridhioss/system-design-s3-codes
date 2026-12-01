/**
 * server.js - Express Streaming Analytics Microservice (Port 3001)
 *
 * Exposes event ingestion, 500,000-event log replay, Top-K heavy hitter queries,
 * unique visitor cardinality comparison (Homemade HLL vs Redis PFCOUNT),
 * and full memory/accuracy telemetry on Port 3001.
 */

import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultRedisClient } from "./redisClient.js";
import { StreamingAnalyticsService } from "./StreamingAnalyticsService.js";
import { ensureLogFile, DEFAULT_LOG_FILE } from "./LogGenerator.js";
import { streamAccessLogs } from "./LogStreamer.js";

const app = express();
app.use(express.json({ limit: "2mb" }));

// Strict Port 3001 Mandate (Port 3000 is permanently reserved in Poridhi VM)
const PORT = Number(process.env.PORT) || 3001;

export const analyticsService = new StreamingAnalyticsService(defaultRedisClient, {
  topK: 10,
  epsilon: 0.001,
  delta: 0.01,
  hllPrecision: 14,
  redisKeyPrefix: "analytics:l7"
});

/**
 * GET /metrics
 * Service health, Port 3001 status, ingested event total, and fixed sketch memory.
 */
app.get("/metrics", (req, res) => {
  const cmsBytes = analyticsService.topKTracker.getMemoryUsage();
  const hllBytes = analyticsService.localHll.getMemoryUsage();

  res.json({
    status: "healthy",
    port: PORT,
    uptimeSeconds: Math.round(process.uptime()),
    eventsProcessed: analyticsService.totalIngested,
    exactVerificationMode: analyticsService.exactVisitorSet !== null,
    localSketchMemory: {
      cmsBytes,
      hllBytes,
      totalBytes: cmsBytes + hllBytes,
      totalKB: Number(((cmsBytes + hllBytes) / 1024).toFixed(2))
    }
  });
});

/**
 * POST /events
 * Ingests a single event { url, ip } or batch { events: [...] } into local sketches
 * and pipelined Redis HyperLogLog.
 */
app.post("/events", async (req, res) => {
  try {
    let events = [];
    if (Array.isArray(req.body?.events)) {
      events = req.body.events;
    } else if (req.body && typeof req.body.url === "string" && typeof req.body.ip === "string") {
      events = [{ url: req.body.url, ip: req.body.ip }];
    } else {
      return res.status(400).json({
        success: false,
        error: "Provide either { url, ip } or { events: [{ url, ip }, ...] }"
      });
    }

    const result = await analyticsService.ingestBatch(events);
    res.json({
      success: true,
      ingested: result.ingested,
      totalEventsProcessed: analyticsService.totalIngested,
      elapsedMs: Number(result.elapsedMs.toFixed(3))
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /events/replay
 * Streams events from access_logs.ndjson in 64 KB chunks and ingests batches
 * into local sketches and pipelined Cloud Redis.
 */
app.post("/events/replay", async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(500_000, Number(req.body?.limit) || 500_000));
    const compareExact = req.body?.compareExact !== false;
    const resetBefore = req.body?.reset !== false;

    ensureLogFile(DEFAULT_LOG_FILE);

    if (resetBefore) {
      await analyticsService.reset({
        clearRedis: true,
        trackExact: compareExact
      });
    }

    const streamStats = await streamAccessLogs(
      DEFAULT_LOG_FILE,
      async (batch) => {
        await analyticsService.ingestBatch(batch, { trackExact: compareExact });
      },
      { batchSize: 5000, limit }
    );

    res.json({
      success: true,
      eventsIngested: streamStats.validEvents,
      malformedLines: streamStats.malformedLines,
      elapsedMs: Number(streamStats.elapsedMs.toFixed(2)),
      readBufferKB: Number((streamStats.readBufferBytes / 1024).toFixed(2)),
      compareExact
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /analytics/top-k
 * Returns Top-K heavy hitter URLs tracked by Count-Min Sketch + BoundedMinHeap.
 */
app.get("/analytics/top-k", (req, res) => {
  const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 10));
  const topK = analyticsService.getTopK(limit);

  res.json({
    eventsProcessed: analyticsService.totalIngested,
    sketchMemoryKB: Number((analyticsService.topKTracker.getMemoryUsage() / 1024).toFixed(2)),
    count: topK.length,
    topK
  });
});

/**
 * GET /analytics/uniques
 * Compares unique visitor estimates from local HyperLogLog(14) and Cloud Redis PFCOUNT.
 */
app.get("/analytics/uniques", async (req, res) => {
  try {
    const stats = await analyticsService.getUniqueStats();
    res.json(stats);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /analytics/compare
 * Returns full comparison of local sketches, Cloud Redis HLL, and exact ground truth.
 */
app.get("/analytics/compare", async (req, res) => {
  try {
    const report = await analyticsService.getComparisonReport();
    res.json(report);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /analytics/reset
 * Clears local sketches and Redis keys cleanly.
 */
app.post("/analytics/reset", async (req, res) => {
  try {
    await analyticsService.reset({ clearRedis: true, trackExact: false });
    res.json({ success: true, eventsProcessed: 0 });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = app.listen(PORT, () => {
    console.log(`[INFO] Streaming Analytics Microservice listening on port ${PORT}`);
    console.log("       Health & Metrics : GET  /metrics");
    console.log("       Ingest Event     : POST /events");
    console.log("       Replay 500k Logs : POST /events/replay");
    console.log("       Top-K URLs       : GET  /analytics/top-k");
    console.log("       Unique Visitors  : GET  /analytics/uniques");
    console.log("       Full Comparison  : GET  /analytics/compare");
  });

  const shutdown = async () => {
    server.close(async () => {
      try {
        await defaultRedisClient.quit();
      } catch {
        defaultRedisClient.disconnect();
      }
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

export default app;
