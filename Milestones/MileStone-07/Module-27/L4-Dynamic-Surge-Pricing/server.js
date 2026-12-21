import express from "express";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { statSync } from "node:fs";
import { once } from "node:events";
import { connect, clearOwned } from "./redisClient.js";
import { LocationService } from "./LocationService.js";
import { check } from "./spatial.js";
import { station } from "./pricingStore.js";
import { SurgeService } from "./SurgeService.js";
import { simulate, trace } from "./marketplaceSimulator.js";

export function createApp(service, control) {
  const app = express();
  app.use(express.json({ limit: "8kb" }));
  const root = fileURLToPath(new URL("./static/", import.meta.url));
  if (statSync(root + "index.html", { throwIfNoEntry: false })?.size)
    app.use(express.static(root));
  else
    app.get("/", (req, res) =>
      res.json({ service: "Station pricing", explorer: false }),
    );
  function api(method, path, handler) {
    app[method](path, async (req, res, next) => {
      try {
        res.json(
          await handler(method === "get" ? req.query : (req.body ?? {})),
        );
      } catch (error) {
        next(error);
      }
    });
  }
  api("get", "/surge/quote", ({ city, lat, lon }) => {
    check(
      typeof lat === "string" &&
        lat.trim() &&
        typeof lon === "string" &&
        lon.trim(),
    );
    return service.getSurgeMultiplier({
      city,
      lat: Number(lat),
      lon: Number(lon),
    });
  });
  api("post", "/surge/demand", (b) =>
    service.recordDemand({ ...b, timestampMs: b.timestampMs ?? service.now() }),
  );
  api("get", "/surge/heatmap", () => service.heatmap());
  api("post", "/quotes", (b) => service.issue(b));
  api("post", "/quotes/verify", (b) => service.verify(b));
  api("post", "/experiment", (b) => control(b));
  api(
    "post",
    "/replay",
    ({
      cap = 3,
      unlimited = false,
      alpha = 0.3,
      windowSeconds = 60,
      neighborWeight = 0.5,
    }) => {
      check(
        Number.isFinite(alpha) &&
          alpha > 0 &&
          alpha <= 1 &&
          Number.isFinite(neighborWeight) &&
          neighborWeight >= 0 &&
          neighborWeight <= 1 &&
          [30, 60, 120].includes(windowSeconds) &&
          Number.isFinite(cap) &&
          cap >= 1 &&
          cap <= 3 &&
          typeof unlimited === "boolean",
      );
      const input = trace();
      return {
        off: simulate(input, { on: false }),
        on: simulate(input, {
          cap,
          unlimited,
          alpha,
          windowSeconds,
          neighborWeight,
        }),
      };
    },
  );
  app.use((error, req, res, next) => {
    const status = error.status ?? 503;
    res
      .status(status)
      .json({ error: status >= 500 ? "Service unavailable" : error.message });
  });
  return app;
}

export async function workspace() {
  const redis = connect(),
    reader = redis.duplicate({
      enableOfflineQueue: false,
      commandTimeout: 20,
      maxRetriesPerRequest: 0,
      retryStrategy: (n) => Math.min(1000, n * 100),
    });
  reader.on("error", (error) =>
    console.error("Pricing reader:", error.message),
  );
  const prefix = "loc27:" + randomUUID() + ":";
  const locations = new LocationService(redis, prefix, { layout: "split" });
  const service = new SurgeService(redis, locations, prefix, { reader });
  let seq = 0,
    busy = false,
    paused = false,
    timers = [],
    queue = Promise.resolve();
  function serialize(fn) {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }
  const drivers = ["A", "B", "D", "E", "F", "G"];
  async function heartbeat() {
    const timestampMs = Date.now();
    seq++;
    await Promise.all(
      drivers.map(async (driverId, i) => {
        const result = await locations.ingestHeartbeat({
          ...station,
          lon: (i < 4 ? station.lon : 90.4301) + i * 0.0001,
          driverId,
          sessionId: "shift",
          speedKmh: 0,
          status: busy ? "busy" : "available",
          timestampMs,
          seq,
        });
        if (result.decision !== "accepted") throw Error(result.decision);
      }),
    );
  }
  async function control({ action }) {
    return serialize(async () => {
      if (action === "pause") paused = true;
      else if (action === "resume") paused = false;
      else if (action === "busy" || action === "available") {
        busy = action === "busy";
        await heartbeat();
      } else check(false, "Unknown action");
      return { paused, busy };
    });
  }
  function start() {
    function repeat(fn, ms) {
      let scheduled = false;
      timers.push(
        setInterval(() => {
          if (scheduled) return;
          scheduled = true;
          serialize(fn)
            .catch((e) => console.error(e.message))
            .finally(() => {
              scheduled = false;
            });
        }, ms),
      );
    }
    repeat(heartbeat, 4000);
    repeat(() => (paused ? false : service.tick()), 1000);
  }
  async function close() {
    timers.forEach(clearInterval);
    await queue;
    try {
      if (redis.status === "ready") await clearOwned(redis, prefix);
    } finally {
      reader.disconnect();
      redis.disconnect();
    }
  }
  let phase = "Redis connection and PING";
  try {
    await Promise.all([
      redis.ping(),
      once(reader, "ready", { signal: AbortSignal.timeout(10000) }),
    ]);
    phase = "opening driver sessions";
    await Promise.all(
      drivers.map((id) => locations.open(id, "shift", "dhaka")),
    );
    phase = "first driver heartbeats";
    await heartbeat();
    phase = "first pricing snapshot";
    if (!(await service.tick())) throw Error("Snapshot not published");
    return {
      service,
      redis,
      reader,
      prefix,
      control,
      start,
      close,
      app: createApp(service, control),
    };
  } catch (e) {
    // A second timeout during cleanup must not mask the original failure.
    const failure = new Error("Startup failed during " + phase + ": " + e.message, { cause: e });
    try {
      await close();
    } catch (cleanupError) {
      console.warn("Redis cleanup also failed:", cleanupError.message);
    }
    throw failure;
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const lab = await workspace();
  lab.start();
  const port = Number(process.env.PORT ?? 3001);
  const server = lab.app.listen(port, () =>
    console.log("Station pricing on port", port),
  );
  const stop = () => server.close(() => lab.close());
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
