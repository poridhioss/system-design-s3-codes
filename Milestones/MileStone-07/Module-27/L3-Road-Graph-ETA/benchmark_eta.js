import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { connect, clearOwned } from "./redisClient.js";
import { TrafficStore, fleet, weights } from "./trafficFeed.js";
import { origin, snap } from "./cityRoadGraph.js";
import { dijkstra, counters, describe } from "./routing.js";
import { rank } from "./spatial.js";
import { EtaService } from "./EtaService.js";

const track = process.argv[2],
  live = !!process.env.REDIS_URL;
const algorithms = ["dijkstra", "astar", "reverse"];
const tracks = [
  ...algorithms,
  ...(live ? ["cold", "warm", "changed", "unrelated"] : []),
];
const state = weights({ version: "0", values: {} }, Date.now());
const compare = (a, b) =>
  a.etaSeconds - b.etaSeconds || a.driverId.localeCompare(b.driverId);
function reference(rows) {
  return rows
    .map((p) => {
      const path = dijkstra(snap(p), ["S"], state, counters()).get("S");
      return {
        driverId: p.driverId,
        etaSeconds: describe(path, state).etaSeconds,
      };
    })
    .sort(compare);
}
const pick = (rows, limit) => rank(rows, { ...origin, radiusKm: 1, limit });
function report() {
  const rows = fleet(Date.now()),
    best = reference(rows)[0];
  console.log("Limit | winner | fastest included | added seconds");
  for (const n of [1, 3, 5, 10, 20, 50]) {
    const shortlist = pick(rows, n),
      winner = reference(shortlist)[0];
    console.log(
      n,
      winner.driverId,
      shortlist.some((p) => p.driverId === best.driverId),
      winner.etaSeconds - best.etaSeconds,
    );
  }
}
const round = (x) => +x.toFixed(4);
async function run() {
  const prefix = "loc27:" + randomUUID() + ":",
    redis = live ? connect() : null;
  const store = redis
    ? new TrafficStore(redis, prefix)
    : { snapshot: async () => ({ version: "0", values: {} }) };
  const delay = monitorEventLoopDelay({ resolution: 10 });
  try {
    if (live) await store.init();
    const eta = new EtaService(store),
      algorithm = algorithms.includes(track) ? track : "reverse",
      cache = !algorithms.includes(track);
    const rows = pick(fleet(Date.now()), 50);
    const expected = reference(rows);
    const samples = [],
      stats = {
        visited: 0,
        examined: 0,
        hits: 0,
        readMs: 0,
        writeMs: 0,
        cpuMs: 0,
      };
    let start;
    const runs = 100;
    delay.enable();
    for (let i = -10; i < runs; i++) {
      if (i === 0) {
        delay.reset();
        start = performance.now();
      }
      if (track === "cold") store.key = prefix + "cold" + i;
      if (track === "cold") await store.init();
      if (track === "changed" || track === "unrelated") {
        const target =
          track === "changed"
            ? store
            : new TrafficStore(redis, prefix + "other");
        if (target !== store) await target.init();
        await target.write("spur", {
          timestampMs: Date.now() - 1000 + i,
          speedKmh: i % 2 === 0 ? 18 : 20,
        });
      }
      const now = Date.now();
      const drivers = rows.map((p) => ({
        ...p,
        timestampMs: now,
        expiresAt: now + 12000,
      }));
      const t = performance.now();
      const { results, stats: s } = await eta.estimateBatchEtas({
        origin,
        drivers,
        algorithm,
        cache,
      });
      const took = performance.now() - t;
      assert.deepEqual(
        results.map(({ driverId, etaSeconds }) => ({ driverId, etaSeconds })),
        expected,
      );
      const hit = results.every((r) => r.routeSource === "cache");
      assert.ok(results.every((r) => !r.degraded));
      if (i >= 0) {
        if (cache) assert.equal(hit, ["warm", "unrelated"].includes(track));
        samples.push(took);
        stats.hits += Number(hit);
        for (const k of ["visited", "examined", "readMs", "writeMs", "cpuMs"])
          stats[k] += s[k];
      }
      if (i % 10 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    const elapsed = performance.now() - start;
    await sleep(12);
    samples.sort((a, b) => a - b);
    const percentile = (n) => round(samples[Math.ceil((n * runs) / 100) - 1]);
    console.log(
      JSON.stringify({
        track,
        runs,
        p50: percentile(50),
        p95: percentile(95),
        p99: percentile(99),
        batchesPerSec: Math.round((1000 * runs) / elapsed),
        hits: stats.hits,
        recomputed: runs - stats.hits,
        meanVisited: stats.visited / runs,
        meanExamined: stats.examined / runs,
        meanCpuMs: round(stats.cpuMs / runs),
        meanReadMs: round(stats.readMs / runs),
        meanWriteMs: round(stats.writeMs / runs),
        loopMaxMs: round(delay.max / 1e6),
        errors: 0,
      }),
    );
  } finally {
    delay.disable();
    if (redis)
      try {
        await clearOwned(redis, prefix);
      } finally {
        redis.disconnect();
      }
  }
}
if (!track) {
  console.log(
    live
      ? "Redis service tracks"
      : "CPU comparison only. Set REDIS_URL to include Redis tracks.",
  );
  report();
  for (const name of tracks) {
    const child = spawnSync(process.execPath, [process.argv[1], name], {
      stdio: "inherit",
      timeout: 120000,
    });
    if (child.status !== 0) throw child.error ?? Error("Failed track: " + name);
  }
} else {
  assert.ok(tracks.includes(track));
  await run();
}
