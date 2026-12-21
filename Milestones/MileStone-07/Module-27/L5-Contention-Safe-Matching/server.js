import { performance } from "node:perf_hooks";
import express from "express";
import { randomUUID } from "node:crypto";
import { pathToFileURL, fileURLToPath } from "node:url";
import { statSync } from "node:fs";
import { connect, clearOwned } from "./redisClient.js";
import { check } from "./spatial.js";
import { createStation, runWorkers } from "./station.js";
import { compare, fairness } from "./ranking.js";
import { runTrack, control } from "./load_test_matching.js";
import { clock } from "./dispatchStore.js";
import { recover } from "./recovery.js";

export function createApp(current, reset) {
  const app = express();
  app.use(express.json({ limit: "16kb" }));
  const page = fileURLToPath(new URL("./static/index.html", import.meta.url));
  app.get("/", (_, res) => statSync(page, { throwIfNoEntry: false })?.size ?
    res.sendFile(page) : res.json({ service: "dispatch", explorer: false }));
  function route(method, path, fn) {
    app[method](path, async (req, res, next) => {
      try { res.json(await fn(current(), req.body ?? {}, req)); } catch (e) { next(e); }
    });
  }
  route("post", "/quotes", (s, b) => s.issue(b));
  route("post", "/rides/request", async (s, b, req) => {
    const start = performance.now();
    const result = await s.service.requestRide({ ...b, idempotencyKey: req.get("Idempotency-Key") });
    return { ...result, handlerMs: Number((performance.now() - start).toFixed(3)) };
  });
  route("get", "/rides/:rideId", (s, b, req) => s.service.view(req.params.rideId));
  route("post", "/drivers/respond", (s, b) => s.service.respondToOffer(b));
  route("post", "/station/heartbeat", (s, b) => s.heartbeat(b.driverId, b.reconnect === true));
  route("post", "/station/reset", (_, b) => reset(b.leaseMs ?? 15000));
  route("post", "/station/worker", async (s, b) => {
    check(typeof b.paused === "boolean");
    s.paused = b.paused;
    if (!s.paused) await recover(s.service);
    return { paused: s.paused };
  });
  route("get", "/station", async s => ({
    now: await clock(s.service.redis), paused: s.paused, leaseMs: s.service.leaseMs
  }));
  // One bounded experiment per server. Each track owns a fresh Redis prefix.
  let racing = false;
  route("post", "/race", async (s, { n, width }) => {
    check([10, 50, 100, 250].includes(n) && [1, 10].includes(width));
    if (racing) throw Object.assign(Error("Race in progress. Try again shortly."), { status: 429 });
    racing = true;
    const pool = [], rows = [], redis = s.service.redis;
    try {
      for (let i = 0; i < Math.min(16, n); i++)
        pool.push(redis.duplicate({ retryStrategy: () => null }));
      await Promise.all(pool.map(c => c.ping()));
      for (const mode of ["unsafe", "watch", "lua"])
        rows.push(await runTrack(redis, pool, mode, n, width));
      return { control: control(n), rows };
    } finally {
      pool.forEach(c => c.disconnect());
      racing = false;
    }
  });
  route("post", "/compare", (_, b) => ({ ...compare(b.matrix, b.delay), fairness: fairness(b.band) }));
  app.use((err, req, res, next) => {
    const status = err.status ?? 503;
    res.status(status).json({ error: status >= 500 ? "Service unavailable" : err.message });
  });
  return app;
}

export async function start(redis, port = 3001) {
  const slot = "matching27:station:v1";
  async function load(value) {
    const { prefix, leaseMs } = JSON.parse(value);
    check(/^loc27:[a-f0-9-]{36}:$/.test(prefix));
    return createStation(redis, prefix, { leaseMs });
  }
  const fresh = leaseMs => JSON.stringify({ prefix: "loc27:" + randomUUID() + ":", leaseMs });
  await redis.set(slot, fresh(15000), "NX");
  let active = await load(await redis.get(slot)), resetting = false;
  const current = () => active;
  const app = createApp(current, async leaseMs => {
    check([3000, 15000].includes(leaseMs) && !resetting);
    resetting = true;
    try {
      const old = active, value = fresh(leaseMs), next = await load(value);
      await redis.set(slot, value);
      active = next;
      await clearOwned(redis, old.service.prefix);
      return { leaseMs, drivers: ["A", "B"] };
    } finally { resetting = false; }
  });
  const stop = runWorkers(current);
  const server = app.listen(port, () => console.log("Dispatch ready on port", port));
  server.on("close", stop);
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = connect();
  start(client).catch(e => { client.disconnect(); console.error(e.message); process.exitCode = 1; });
}
