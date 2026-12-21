import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { connect, clearOwned } from "./redisClient.js";
import { database, init, save, sqlNearby } from "./dbClient.js";
import { LocationService } from "./LocationService.js";
import { fleet, advance, pickups, scan } from "./fleetSimulator.js";
import { bounded, route } from "./spatial.js";

const tracks = ["sql", "city", "cell", "split", "hot-cell", "hot-split"];
const queries = pickups();
function summarize(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const percentile = (p) =>
    Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
  return {
    samples: sorted.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
  };
}
async function timed(fn) {
  const start = performance.now();
  await fn();
  return performance.now() - start;
}
async function run(track) {
  const hot = track.startsWith("hot-"),
    layout = track.replace("hot-", "");
  const run = randomUUID(),
    prefix = "loc27:" + run + ":";
  const db = track === "sql" ? database() : null;
  const redis = db ? null : connect();
  const measured = {};
  const service = redis
    ? new LocationService(measured, prefix, { layout, lease: 3600000 })
    : null;
  const load = Object.create(null);
  const calls = {};
  if (redis)
    for (const name of ["get", "applyLocation", "mget", "geosearch"]) {
      const method = redis[name].bind(redis);
      measured[name] = (...args) => {
        calls[name] = (calls[name] ?? 0) + 1;
        return method(...args);
      };
    }
  try {
    const gis = db ? (await init(db)).gis : false;
    const base = fleet(10000, hot);
    if (redis)
      await bounded(base, 32, (p) =>
        service.open(p.driverId, p.sessionId, p.city),
      );
    const stamp = (points) =>
      points.map((p) => ({
        ...p,
        timestampMs: Date.now(),
        expiresAt: Date.now() + 3600000,
      }));
    const write = async (rows) => {
      if (db) return save(db, run, rows);
      await bounded(rows, 32, async (p) => {
        const r = await service.ingestHeartbeat(p);
        assert.equal(r.decision, "accepted");
      });
    };
    await write(stamp(base));
    const moved = stamp(base.map(advance));
    const search = (q) =>
      db
        ? sqlNearby(db, run, q, Date.now(), gis)
        : service.findNearbyDrivers(q);
    const concurrent = [];
    const mixedMs = await timed(() =>
      Promise.all([
        write(moved),
        (async () => {
          for (const q of queries)
            concurrent.push(await timed(() => search(q)));
        })(),
      ]),
    );
    const final = stamp(moved.map(advance));
    const writeMs = await timed(() => write(final));
    for (const q of queries) {
      const expected = scan(final, q, Date.now());
      const actual = await search(q);
      assert.deepEqual(
        actual.map((p) => p.driverId),
        expected.map((p) => p.driverId),
      );
      actual.forEach((p, i) =>
        assert.ok(Math.abs(p.distanceM - expected[i].distanceM) < 0.01),
      );
    }
    const samples = [];
    for (let n = 0; n < 2; n++)
      for (const q of queries) samples.push(await timed(() => search(q)));
    const report = {
      track,
      drivers: final.length,
      verified: queries.length,
      errors: 0,
      mixedMs: Math.round(mixedMs),
      mixedQueries: summarize(concurrent),
      updatesPerSec: Math.round((final.length * 1000) / writeMs),
      snapshot: summarize(samples),
    };
    if (db) {
      report.path = gis ? "PostGIS geography" : "coordinate box";
      report.historyMs = Math.round(
        await timed(() => save(db, run, final, true)),
      );
    } else {
      const count = (k) => (load[k] = (load[k] ?? 0) + 1);
      for (const p of final) count(route(p, layout));
      let visits = 0;
      for (const q of queries)
        for (const k of service.targets(q)) {
          count(k);
          visits++;
        }
      const counts = Object.values(load);
      report.clientCallsIncludingSetupAndVerification = calls;
      report.distribution = {
        keys: counts.length,
        peak: Math.max(...counts),
        average: (final.length + visits) / counts.length,
        visits,
      };
    }
    return report;
  } finally {
    if (db) {
      try {
        for (const table of ["loc27_positions", "loc27_history"])
          await db.query("DELETE FROM " + table + " WHERE run=$1", [run]);
      } finally {
        await db.end();
      }
    }
    if (redis) {
      try {
        await clearOwned(redis, prefix);
      } finally {
        redis.disconnect();
      }
    }
  }
}
const selected = process.argv[2];
if (selected) {
  assert.ok(tracks.includes(selected));
  const result = await run(selected);
  if (process.send) process.send(result);
  else console.log(JSON.stringify(result));
} else {
  const summaries = [];
  for (const track of tracks) {
    await new Promise((resolve, reject) => {
      const child = fork(new URL(import.meta.url), [track]);
      child.on("message", (data) => {
        summaries.push(data);
        console.log(JSON.stringify(data));
        process.send?.({ summaries, running: true });
      });
      child.on("error", reject);
      child.on("exit", (code) =>
        code === 0
          ? resolve()
          : reject(
              Error(track + " failed, check database access and result parity"),
            ),
      );
    });
  }
}
