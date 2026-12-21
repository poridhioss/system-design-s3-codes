import express from "express";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connect, clearOwned } from "./redisClient.js";
import { TrafficStore, Feed, driver, weights } from "./trafficFeed.js";
import { EtaService } from "./EtaService.js";
import { origin, nodes, tiles, roads } from "./cityRoadGraph.js";
import { check, rank } from "./spatial.js";

export function createApp(eta, feed) {
  const app = express();
  const directory = fileURLToPath(new URL(".", import.meta.url));
  app.use(
    express.static(fileURLToPath(new URL("./static/", import.meta.url)), {
      maxAge: 0,
    }),
  );
  app.use(express.json({ limit: "64kb" }));
  app.get("/district", (_, res) => res.json({ origin, nodes, tiles, roads }));
  function post(path, fn) {
    app.post(path, async (req, res, next) => {
      try {
        check(
          req.body && typeof req.body === "object" && !Array.isArray(req.body),
        );
        res.json(await fn(req.body));
      } catch (e) {
        next(e);
      }
    });
  }
  // Serialize only the simulator's session resets. Explicit batches stay concurrent.
  let tail = Promise.resolve();
  function simulate(fn) {
    const job = tail.then(fn);
    tail = job.catch(() => {});
    return job;
  }
  post("/eta/batch", async (body) => {
    // An omitted shortlist requests fresh station observations for the walkthrough.
    const {
      drivers = await simulate(() => feed.nearby()),
      origin: pickup = origin,
      algorithm,
      cache,
    } = body;
    return eta.estimateBatchEtas({ drivers, origin: pickup, algorithm, cache });
  });
  post("/traffic/update", async (body) => ({
    decision: await eta.updateSegmentTraffic(body),
  }));
  post("/traffic/closure", async (body) => ({
    decision: await eta.closure(body),
  }));
  post("/traffic/sample", () => simulate(() => feed.sample()));
  // Browser experiments share the station service and its Redis namespace.
  post(
    "/explorer/run",
    async ({
      action = "read",
      speed,
      road,
      closed,
      a = "A",
      b = "B",
      limit = 2,
      algorithm = "reverse",
      cache = true,
    }) => {
      check(["A", "D", "F"].includes(a) && ["B", "J", "M", "P"].includes(b));
      check([1, 2].includes(limit) && typeof cache === "boolean");
      check(["dijkstra", "astar", "reverse"].includes(algorithm));
      check(["read", "speed", "bridge", "sample", "reset"].includes(action));
      const write = (segmentId, speedKmh) =>
        eta.updateSegmentTraffic({
          segmentId,
          speedKmh,
          timestampMs: eta.now(),
        });
      const bridge = (value) =>
        eta.closure({
          segmentId: "bridge",
          closed: value,
          timestampMs: eta.now(),
        });
      let decision;
      if (action === "speed") {
        check(["station", "market", "spur"].includes(road));
        decision = await write(road, speed);
      } else if (action === "bridge") {
        decision = await bridge(closed);
      } else if (action === "sample") {
        decision = (await simulate(() => feed.sample())).decision;
      } else if (action === "reset") {
        for (const id of ["station", "market", "spur"]) {
          if ((await write(id, roads[id].speed)) === "conflict")
            throw Error("Retry reset");
        }
        decision = await bridge(false);
      }
      const ordinary = a === "A" && b === "B";
      const drivers = ordinary
        ? await simulate(() => feed.nearby(limit))
        : rank([driver("A", a, eta.now()), driver("B", b, eta.now())], {
            ...origin,
            radiusKm: 1,
            limit,
          });
      const batch = await eta.estimateBatchEtas({
        origin,
        drivers,
        algorithm,
        cache,
      });
      const snapshot = await eta.bounded(eta.store.snapshot());
      const now = eta.now(),
        state = weights(snapshot, now);
      const expires = Object.fromEntries(
        Object.entries(state.observed).map(([id, ts]) => [
          id,
          ts + 30000 - now,
        ]),
      );
      return {
        ...batch,
        decision,
        ordinary,
        positions: { A: a, B: b },
        algorithm,
        cache,
        traffic: {
          version: snapshot.version,
          speed: state.speed,
          closed: [...state.closed],
          expires,
        },
      };
    },
  );

  // Run the existing benchmark off the HTTP thread, one process at a time.
  let measuring = false;
  post("/explorer/benchmark", async () => {
    if (measuring)
      throw Object.assign(Error("Benchmark already running"), { status: 409 });
    measuring = true;
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["benchmark_eta.js"],
        { cwd: directory, timeout: 180000 },
      );
      const rows = stdout.split("\n");
      return {
        tracks: rows
          .filter((row) => row.startsWith("{"))
          .map((row) => JSON.parse(row)),
        shortlist: rows
          .filter((row) => /^\d+ /.test(row))
          .map((row) => row.split(" ")),
      };
    } finally {
      measuring = false;
    }
  });
  app.use((err, req, res, next) => {
    if (err.status === 409) return res.status(409).json({ error: err.message });
    const bad = err.status === 400 || err instanceof TypeError;
    res
      .status(bad ? 400 : 503)
      .json({ error: bad ? err.message : "Dependency unavailable" });
  });
  return app;
}
async function main() {
  const redis = connect(),
    prefix = "loc27:" + randomUUID() + ":";
  try {
    const store = new TrafficStore(redis, prefix);
    await store.init();
    const eta = new EtaService(store),
      feed = new Feed(redis, prefix, eta);
    const server = createApp(eta, feed).listen(3001, () =>
      console.log("ETA service listening on port 3001"),
    );
    const stop = () =>
      server.close(async () => {
        try {
          await clearOwned(redis, prefix);
        } finally {
          redis.disconnect();
        }
      });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (e) {
    redis.disconnect();
    throw e;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
