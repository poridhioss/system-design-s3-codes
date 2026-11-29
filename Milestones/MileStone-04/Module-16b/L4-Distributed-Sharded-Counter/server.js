/**
 * server.js - Production Express Microservice for Distributed Sharded Counter
 *
 * Exposes high-throughput write endpoints, sub-millisecond cached read endpoints,
 * and diagnostic shard inspection routes on Port 3001.
 */

import express from "express";
import { defaultRedisClient } from "./redisClient.js";
import { ShardedCounter } from "./ShardedCounter.js";
import { RollupWorker } from "./RollupWorker.js";

const app = express();
app.use(express.json());

// Strict Port 3001 Mandate (Port 3000 is permanently reserved in Poridhi VM)
const PORT = process.env.PORT || 3001;

// Initialize core components
export const counter = new ShardedCounter(defaultRedisClient, { numShards: 16 });
export const rollupWorker = new RollupWorker(counter, defaultRedisClient, { intervalMs: 1000 });

// Start the background rollup worker loop
rollupWorker.start();

/**
 * POST /counter/:id/hit
 * Fast write path: randomly stripes writes across N Redis shards.
 */
app.post("/counter/:id/hit", async (req, res) => {
  try {
    const { id } = req.params;
    const delta = Number(req.body?.delta) || 1;

    rollupWorker.track(id);
    const newShardVal = await counter.increment(id, delta);

    res.json({
      success: true,
      id,
      delta,
      shardValue: newShardVal
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /counter/:id
 * Fast read path (O(1)): queries the pre-aggregated rollup cache in sub-millisecond time.
 */
app.get("/counter/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const count = await rollupWorker.getCachedTotal(id);

    res.json({
      id,
      count,
      source: "rollup_cache"
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /counter/:id/exact
 * Exact read path (O(N)): executes scatter-gather MGET across all shards.
 */
app.get("/counter/:id/exact", async (req, res) => {
  try {
    const { id } = req.params;
    const count = await counter.getExactCount(id);

    res.json({
      id,
      count,
      source: "exact_scatter_gather"
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /counter/:id/sync
 * Forces immediate rollup synchronization for read-your-writes consistency.
 */
app.post("/counter/:id/sync", async (req, res) => {
  try {
    const { id } = req.params;
    const count = await rollupWorker.syncNow(id);

    res.json({
      success: true,
      id,
      count,
      synced: true
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /counter/:id/shards
 * Diagnostic inspection: returns individual shard key counts.
 */
app.get("/counter/:id/shards", async (req, res) => {
  try {
    const { id } = req.params;
    const shards = await counter.getShards(id);

    res.json({
      id,
      totalShards: counter.numShards,
      shards
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /metrics
 * Service health, runtime metrics, and tracked counters.
 */
app.get("/metrics", (req, res) => {
  res.json({
    status: "healthy",
    uptimeSeconds: Math.round(process.uptime()),
    port: PORT,
    trackedCounters: Array.from(rollupWorker.trackedIds),
    numShards: counter.numShards
  });
});

// Start listener only when run directly (enables clean testing imports)
if (process.argv[1] && process.argv[1].endsWith("server.js")) {
  app.listen(PORT, () => {
    console.log(`[INFO] Distributed Sharded Counter Microservice listening on port ${PORT}`);
    console.log(`       Write Path : POST /counter/:id/hit`);
    console.log(`       Read Path  : GET  /counter/:id (O(1) Rollup Cache)`);
    console.log(`       Audit Path : GET  /counter/:id/exact (O(N) Scatter-Gather)`);
    console.log(`       Sync Path  : POST /counter/:id/sync`);
  });
}

export default app;
