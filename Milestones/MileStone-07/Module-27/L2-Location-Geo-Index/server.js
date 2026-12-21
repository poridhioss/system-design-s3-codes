import express from "express";
import Redis from "ioredis";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fork } from "node:child_process";
import { connect } from "./redisClient.js";
import { database, init } from "./dbClient.js";
import { HistoryWriter } from "./historyWriter.js";
import { LocationService } from "./LocationService.js";
import { check, identifier } from "./spatial.js";
export function createApp(service) {
  const app = express(),
    bus = new EventEmitter();
  let latest = null,
    job = null,
    benchmark = null;
  app.use(express.json({ limit: "8kb" }));
  app.use(express.static(fileURLToPath(new URL("./static", import.meta.url))));
  function publish(event) {
    latest = event;
    bus.emit("update", event);
    return event;
  }
  function api(method, path, handler) {
    app[method](path, async (req, res, next) => {
      try {
        res.json(await handler(req));
      } catch (e) {
        next(e);
      }
    });
  }
  api("get", "/health", async () => ({
    redis: await service.redis.ping(),
    history: service.writer?.stats(),
  }));
  api("post", "/drivers/location", async ({ body }) => {
    const result = await service.ingestHeartbeat(body);
    publish({ type: "heartbeat", driverId: body.driverId, ...result });
    return result;
  });
  api("get", "/drivers/nearby", async ({ query }) => {
    const { city, lat, lon, radiusKm, limit } = query;
    const q = {
      city,
      lat: Number(lat),
      lon: Number(lon),
      radiusKm: Number(radiusKm),
      limit: Number(limit ?? 10),
    };
    check(lat?.length && lon?.length);
    const drivers = await service.findNearbyDrivers(q);
    return publish({ type: "search", keys: service.targets(q), drivers });
  });
  api("get", "/cells/supply", ({ query }) => service.getCellSupply(query));
  api("get", "/explorer/state", async ({ query }) => {
    const id = identifier(query.driverId ?? "B");
    const saved = await service.read(id);
    const live = JSON.parse(await service.redis.get(service.key("live", id)));
    const raw = saved?.owner
      ? await service.redis.geopos(service.key("geo", saved.owner), id)
      : [null];
    return {
      serverMs: Date.now(),
      latest,
      driverId: id,
      live,
      raw: raw[0],
      remainingMs: await service.redis.pttl(service.key("live", id)),
      benchmark,
    };
  });
  api("post", "/explorer/scenario", async ({ body }) => {
    if (body.action === "cleanup")
      return publish({ removed: await service.clean() });
    check(body.action === "open", "Use open or cleanup");
    const driverId = identifier(body.driverId),
      sessionId = randomUUID();
    await service.open(driverId, sessionId, body.city);
    return publish({ type: "session", driverId, sessionId, city: body.city });
  });
  api("post", "/explorer/reset", async () => {
    for (const id of ["A", "B", "C"])
      await service.open(id, randomUUID(), "dhaka");
    return publish({ reset: ["A", "B", "C"] });
  });
  api("get", "/explorer/owners", () =>
    Promise.all(
      [6381, 6382, 6383].map(async (port) => {
        // A stopped container is an expected result of the optional exercise.
        const client = new Redis({
          host: "127.0.0.1",
          port,
          lazyConnect: true,
          enableReadyCheck: false,
          disableClientInfo: true,
          connectTimeout: 1500,
          commandTimeout: 1500,
          retryStrategy: () => null,
        });
        client.on("error", (error) => {
          if (error.code !== "ECONNREFUSED")
            console.error("Local Redis probe", port, error.message);
        });
        try {
          await client.connect();
          return { port, reachable: (await client.ping()) === "PONG" };
        } catch {
          return { port, reachable: false };
        } finally {
          client.disconnect();
        }
      }),
    ),
  );
  api("get", "/explorer/partitions", async () => {
    const result = {};
    for (const id of ["A", "B", "C"]) {
      const p = JSON.parse(await service.redis.get(service.key("live", id)));
      if (p) result[p.owner] = (result[p.owner] ?? 0) + 1;
    }
    return result;
  });
  api("post", "/explorer/benchmark", () => {
    if (job)
      throw Object.assign(Error("Benchmark already running"), { status: 409 });
    benchmark = { running: true };
    job = fork(new URL("./benchmark_geo.js", import.meta.url), [], {
      silent: false,
    });
    job.on("message", (data) => {
      benchmark = data;
      publish({ type: "benchmark", data });
    });
    job.on("exit", (code) => {
      job = null;
      benchmark = { ...benchmark, running: false, code };
    });
    return benchmark;
  });
  app.get("/explorer/events", (req, res) => {
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    res.set("X-Accel-Buffering", "no");
    res.flushHeaders();
    const keepAlive = setInterval(() => res.write(": keepalive\n\n"), 15000);
    const send = (data) => res.write("data: " + JSON.stringify(data) + "\n\n");
    bus.on("update", send);
    res.on("close", () => {
      clearInterval(keepAlive);
      bus.off("update", send);
    });
  });
  app.use((e, req, res, next) => {
    if (!e.status) console.error(e.message);
    res.status(e.status || 503).json({
      error: e.status
        ? e.message
        : "Incomplete coverage or unavailable storage",
    });
  });
  return app;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const db = database(),
    redis = connect();
  try {
    await init(db);
    await redis.ping();
    const writer = new HistoryWriter(db, "demo");
    const service = new LocationService(redis, "loc27:demo:", {
      writer,
      lease: Number(process.env.LEASE_MS ?? 12000),
    });
    const server = createApp(service).listen(3001, () =>
      console.log("Location service on port 3001"),
    );
    let cleaning = false;
    const timer =
      process.env.MANUAL_CLEANUP === "1"
        ? null
        : setInterval(
            async () => {
              if (cleaning) return;
              cleaning = true;
              try {
                await service.clean();
              } catch (e) {
                console.error(e.message);
              } finally {
                cleaning = false;
              }
            },
            Number(process.env.CLEAN_MS ?? 5000),
          );
    async function stop() {
      clearInterval(timer);
      server.close();
      server.closeAllConnections();
      await writer.pending;
      redis.disconnect();
      await db.end();
    }
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  } catch (e) {
    redis.disconnect();
    await db.end();
    throw e;
  }
}
