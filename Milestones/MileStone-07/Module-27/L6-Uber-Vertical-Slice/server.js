import express from "express";
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { database, one } from "./dbClient.js";
import { connect } from "./redisClient.js";
import { DispatchOrchestrator } from "./DispatchOrchestrator.js";
import { identifier, check } from "./spatial.js";
import { fail } from "./dispatchStore.js";
import { runChild } from "./benchmark_vertical_slice.js";

export function replay(events, cursor) {
  if (!events.length) return [];
  const last = events.at(-1);
  if (cursor > last.version || cursor < events[0].version - 1)
    return [{ ...last, snapshot: true }];
  return events.filter((e) => e.version > cursor);
}
export async function stream(s, req, res, clients) {
  const id = identifier(req.params.rideId);
  let cursor = Number(req.get("Last-Event-ID") ?? req.query.after ?? 0);
  check(Number.isSafeInteger(cursor) && cursor >= 0);
  await s.trips.get(id);
  // The terminal reads one saved event. Normal EventSource connections stay open.
  const once = req.query?.once === "1";
  const saved = once
    ? replay(await s.trips.history(id), cursor).slice(0, 1)
    : null;
  if (req.app?.locals.closing) fail(503, "Closing");
  if (clients.size >= 32) fail(503, "Stream limit");
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  clients.add(res);
  let timer,
    heartbeat = 0;
  res.on("close", () => {
    clearTimeout(timer);
    clients.delete(res);
  });
  async function send() {
    try {
      // Re-read the short, ordered trip history on each pass, including after reconnect.
      const events = saved ?? replay(await s.trips.history(id), cursor);
      if (res.destroyed || res.writableEnded) return;
      for (const e of events) {
        if (
          !res.write(
            "id: " +
              e.version +
              "\nevent: trip\ndata: " +
              JSON.stringify(e) +
              "\n\n",
          )
        )
          return res.end();
        cursor = e.version;
        s.mark(id, "stream_written", { version: cursor, eventId: e.eventId });
      }
      if (once) return res.end();
      if (Date.now() - heartbeat >= 5000) {
        if (!res.write(": alive\n\n")) return res.end();
        heartbeat = Date.now();
      }
      timer = setTimeout(send, 500);
    } catch {
      res.end();
    }
  }
  await send();
}
export function createApp(s) {
  const app = express(),
    clients = new Set();
  app.locals.clients = clients;
  app.use((req, res, next) =>
    app.locals.closing ? res.status(503).json({ error: "Closing" }) : next(),
  );
  app.use(express.json({ limit: "16kb" }));
  const page = new URL("./static/index.html", import.meta.url);
  app.get("/", (_, res) =>
    statSync(page, { throwIfNoEntry: false })?.size
      ? res.sendFile("index.html", {
          root: new URL("./static/", import.meta.url).pathname,
        })
      : res.json({ service: "city", run: s.run, explorer: false }),
  );
  let active = 0,
    bench = false;
  function route(method, path, fn) {
    app[method](path, async (req, res, next) => {
      try {
        res.json(await fn(req.body ?? {}, req));
      } catch (e) {
        next(e);
      }
    });
  }
  route("post", "/quotes", (b) => s.quote(b));
  route("post", "/rides/request", async (b, req) => {
    if (active >= 16) fail(429, "Admission busy");
    active++;
    try {
      return await s.requestRide({
        ...b,
        idempotencyKey: req.get("Idempotency-Key"),
      });
    } finally {
      active--;
    }
  });
  route("post", "/drivers/respond", (b) => s.respondToOffer(b));
  route("get", "/rides/:rideId", (_, req) =>
    s.trips.get(identifier(req.params.rideId)),
  );
  route("get", "/rides/:rideId/inspect", (_, req) =>
    s.inspect(identifier(req.params.rideId)),
  );
  for (const type of ["start", "cancel", "complete"])
    route("post", "/rides/:rideId/" + type, (b, req) =>
      s.command(req.params.rideId, type, b, req.get("Idempotency-Key")),
    );
  app.get("/rides/:rideId/events", (req, res, next) =>
    stream(s, req, res, clients).catch(next),
  );
  route("get", "/station", async () => ({
    run: s.run,
    paused: [...s.paused],
    drivers: (
      await s.redis.mget(...s.fleet.ids.map((id) => s.match.key("live", id)))
    ).map((x) => JSON.parse(x)),
  }));
  route(
    "post",
    "/station/heartbeat",
    async ({ driverId, offline, reconnect, jump }) => {
      check(s.fleet.ids.includes(driverId));
      if (offline !== undefined) {
        check(typeof offline === "boolean");
        if (offline) s.fleet.offline.add(driverId);
        else s.fleet.offline.delete(driverId);
      }
      return s.fleet.beat(driverId, reconnect === true, jump === true);
    },
  );
  route("post", "/station/worker", async ({ worker = "recovery", paused }) => {
    check(
      ["payment", "pricing", "recovery"].includes(worker) &&
        typeof paused === "boolean",
    );
    if (paused) s.paused.add(worker);
    else s.paused.delete(worker);
    if (!paused)
      await {
        payment: () => s.send(),
        pricing: () => s.tick(),
        recovery: () => s.recover(true),
      }[worker]();
    return { worker, paused };
  });
  route("post", "/station/traffic", ({ speedKmh }) =>
    s.eta.updateSegmentTraffic({
      segmentId: "station",
      timestampMs: Date.now(),
      speedKmh,
    }),
  );
  route("post", "/incident", async ({ stage }) => {
    check(
      ["accepted", "committed", "consumed", "loss", "uncertain"].includes(
        stage,
      ),
    );
    if (bench) fail(429, "Experiment busy");
    bench = true;
    try {
      // The shutdown child imports this server while incident.js is still starting.
      const { incident } = await import("./incident.js");
      return await incident(stage);
    } finally {
      bench = false;
    }
  });
  route(
    "post",
    "/scorecard",
    async ({ model = "fixed", count = 12, width = 3, rate = 5 }) => {
      if (bench) fail(429, "Experiment busy");
      check(
        ["fixed", "scheduled"].includes(model) &&
          [count, width, rate].every(Number.isInteger) &&
          count > 0 &&
          count <= 100 &&
          width > 0 &&
          width <= 12 &&
          rate >= 2 &&
          rate <= 100,
      );
      bench = true;
      try {
        return await runChild({ model, count, width, rate });
      } finally {
        bench = false;
      }
    },
  );
  app.use((err, req, res, next) => {
    const status = err.status ?? 503;
    res.status(status).json({
      error:
        status >= 500
          ? "Dependency unavailable"
          : status === 400
            ? "Invalid request"
            : err.message,
    });
  });
  return app;
}

export async function start({
  port = 3001,
  configure = () => {},
  draining = () => {},
} = {}) {
  const db = await database(),
    redis = connect();
  // Use a stable local identity across process restarts. Only one server owns it.
  const run = process.env.LAB_RUN ?? "27000000-0000-4000-8000-000000000006";
  check(/^[a-f0-9-]{36}$/.test(run));
  const guard = await db.connect();
  if (
    !(
      await one(guard, "SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [run])
    ).ok
  )
    throw Error("Run already active");
  guard.on("error", () => process.exit(1));
  const s = new DispatchOrchestrator(db, redis, run, {
    count: Number(process.env.FLEET_SIZE ?? 2),
    leaseMs: Number(process.env.LEASE_MS ?? 15000),
  });
  await s.init();
  await configure(s);
  const app = createApp(s);
  const server =
    port === 0
      ? app.listen(0, "127.0.0.1")
      : app.listen(port, () =>
          console.log("City dispatch listening on", port, run),
        );
  const tasks = new Set(),
    timers = new Set();
  let closing = false;
  function repeat(ms, fn, delay = ms) {
    if (closing) return;
    const timer = setTimeout(async () => {
      timers.delete(timer);
      const task = fn();
      tasks.add(task);
      let next = ms;
      try {
        await task;
      } catch (e) {
        console.error("Worker failed", e.code ?? e.status);
        next = Math.min(15000, delay * 2) + Math.random() * 250;
      } finally {
        tasks.delete(task);
        repeat(ms, fn, next);
      }
    }, delay);
    timers.add(timer);
  }
  repeat(2000, () => s.tick());
  repeat(500, () => s.recover());
  repeat(300, () => s.send());
  async function shutdown() {
    if (closing) return;
    closing = true;
    app.locals.closing = true;
    setTimeout(() => process.exit(1), 15000).unref();
    for (const timer of timers) clearTimeout(timer);
    for (const res of app.locals.clients) res.end();
    const closed = new Promise((resolve) => server.close(resolve));
    draining();
    await closed;
    await Promise.allSettled(tasks);
    redis.disconnect();
    guard.release(true);
    await db.end();
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  start().catch((e) => {
    console.error("Startup failed", e.code ?? e.message);
    process.exit(1);
  });
