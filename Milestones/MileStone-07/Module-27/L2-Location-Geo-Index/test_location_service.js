import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { Duplex } from "node:stream";
import { createServer } from "node:http";
import { LocationService } from "./LocationService.js";
import { normalize, decide } from "./locationStore.js";
import { cell, coverage, route, owners, rank } from "./spatial.js";
import { fleet, advance, pickups, scan } from "./fleetSimulator.js";
import { batches, database, init, save, sqlNearby } from "./dbClient.js";
import { HistoryWriter } from "./historyWriter.js";
import { connect, clearOwned } from "./redisClient.js";
import { createApp } from "./server.js";
const p = {
  driverId: "B",
  city: "dhaka",
  lat: 23.732,
  lon: 90.4302,
  status: "available",
  sessionId: "s",
  timestampMs: 10000,
  seq: 816,
  speedKmh: 24,
};
const q = { city: "dhaka", lat: 23.732, lon: 90.4298, radiusKm: 1, limit: 1 };
const limits = { timeout: 30000 };
describe("Observation and discovery", limits, () => {
  test("Sequence, timestamp and session checks", () => {
    const old = { ...p, payload: JSON.stringify(normalize(p)) };
    const decision = (changes) =>
      decide(old, normalize({ ...p, ...changes }), 18000, 12000);
    assert.equal(decision({}), "duplicate");
    assert.equal(decision({ lat: 23.731 }), "conflict");
    assert.equal(decision({ seq: 815 }), "older");
    assert.equal(decision({ seq: 817, timestampMs: 9000 }), "older");
    assert.equal(decision({ seq: 817, sessionId: "old" }), "session");
    assert.equal(decision({ seq: 817, timestampMs: 21000 }), "future");
    assert.equal(decide(old, { ...p, seq: 817 }, 22000, 12000), "expired");
  });
  test("A retry checks the latest version and a delayed ping receives only four seconds", async () => {
    const svc = new LocationService(null, "test:", { now: () => 18000 });
    let writes = 0;
    svc.read = async () => ({ ...p, seq: 815 });
    svc.commit = async () => (++writes === 1 ? "retry" : "accepted");
    const outcome = await svc.ingestHeartbeat(p);
    assert.equal(outcome.expiresAt - 18000, 4000);
    assert.equal(writes, 2);
  });
  test("Reject reversed coordinates, invalid radius, unknown city and invalid limits", () => {
    assert.throws(() => normalize({ ...p, lat: p.lon, lon: p.lat }));
    for (const input of [
      { radiusKm: 0 },
      { radiusKm: 6 },
      { limit: 0 },
      { limit: 1.2 },
      { city: "constructor" },
    ])
      assert.throws(() => coverage({ ...q, ...input }));
  });
  test("Neighbor across the station edge, corner and larger radius", () => {
    assert.notEqual(cell(p), cell(q));
    assert.ok(coverage(q).includes(cell(p)));
    const corner = coverage({ ...q, lat: 23.73, lon: 90.43, radiusKm: 0.01 });
    assert.equal(corner.length, 4);
    assert.ok(coverage({ ...q, radiusKm: 5 }).length > 9);
    assert.deepEqual(rank([], q), []);
    assert.deepEqual(
      rank([p, { ...p, driverId: "A" }], q).map((x) => x.driverId),
      ["A"],
    );
  });
  test("An unavailable or expired member cannot hide a fresh driver or inflate supply", async () => {
    const owner = route(p, "cell");
    const rows = [
      { ...normalize(p), owner, expiresAt: 20001 },
      { ...normalize(p), owner, driverId: "A", expiresAt: 20000 },
      {
        ...normalize(p),
        owner,
        driverId: "C",
        status: "busy",
        expiresAt: 30000,
      },
    ];
    const redis = {
      mget: async (...keys) =>
        keys.map((k) =>
          JSON.stringify(rows.find((x) => k.endsWith(":" + x.driverId))),
        ),
      zrange: async () => ["A", "B", "C"],
    };
    const svc = new LocationService(redis, "test:", { now: () => 20000 });
    svc.search = async (key) => ({ owner: key, ids: ["A", "B", "B", "C"] });
    assert.deepEqual(
      (await svc.findNearbyDrivers(q)).map((x) => x.driverId),
      ["B"],
    );
    assert.equal(
      (await svc.getCellSupply({ city: q.city, cellId: cell(p) })).count,
      1,
    );
    svc.search = async () => {
      throw Error("unavailable");
    };
    await assert.rejects(svc.findNearbyDrivers(q), /unavailable/);
  });
  test("Full-fleet oracle checks 200 pickups across both layouts and densities", async () => {
    for (const hot of [false, true]) {
      const rows = fleet(10000, hot)
        .map(advance)
        .map(advance)
        .map((x) => ({ ...x, expiresAt: 50000 }));
      const scenarios = pickups().map((q) => [q, scan(rows, q, 10000)]);
      for (const layout of ["cell", "split"]) {
        const map = new Map();
        for (const row of rows) {
          const k = route(row, layout);
          if (!map.has(k)) map.set(k, []);
          map.get(k).push(row);
        }
        let visits = 0;
        const loads = Object.fromEntries(
          [...map].map(([k, v]) => [k, v.length]),
        );
        for (const [request, expected] of scenarios) {
          const keys = coverage(request).flatMap((id) =>
            owners(request.city, id, layout),
          );
          for (const k of keys) loads[k] = (loads[k] ?? 0) + 1;
          visits += keys.length;
          const got = rank(
            keys.flatMap((k) => map.get(k) ?? []),
            request,
          );
          assert.deepEqual(
            got.map((p) => p.driverId),
            expected.map((p) => p.driverId),
          );
        }
        console.log({
          hot,
          layout,
          visits,
          peak: Math.max(...Object.values(loads)),
        });
      }
    }
  });
});
describe("Storage boundaries and API", limits, () => {
  test("SQL inserts respect both budgets even with long identifiers", () => {
    const rows = fleet(17).map((x) => ({
      ...x,
      sessionId: "s".repeat(48),
      timestampMs: Date.now(),
      expiresAt: Date.now(),
    }));
    for (const mode of [true, false])
      for (const b of batches(randomUUID(), rows, mode)) {
        assert.ok(b.bytes < 700);
        assert.ok((b.values.length - 1) / (mode ? 9 : 6) <= 5);
      }
  });
  test("Slow history writes leave the queue bounded and observable", async () => {
    let release;
    const paused = new Promise((resolve) => (release = resolve));
    const writer = new HistoryWriter({ query: () => paused }, "test", 1);
    for (let i = 0; i < 3; i++) writer.enqueue(p);
    assert.equal(writer.stats().lost, 1);
    release();
    await writer.pending;
    assert.equal(writer.stats().written, 2);
  });
  test("HTTP search and validation pass through Express", async () => {
    const service = new LocationService(null, "test:");
    service.search = async (owner) => ({ owner, ids: [] });
    const server = createServer(createApp(service));
    service.redis = { get: async () => null, pttl: async () => -2 };
    const query = "/drivers/nearby?city=dhaka&lat=23.73&lon=90.43&radiusKm=";
    for (const [path, code, expected] of [
      [query + "1", 200, /"drivers":\[\]/],
      [query + "0", 400, /Invalid|Radius/],
      ["/", 200, /<title>Location explorer<\/title>/],
      ["/explorer/state?driverId=B", 200, /"serverMs":\d+/],
    ]) {
      let output = "";
      const s = new Duplex({
        read() {},
        write(chunk, enc, done) {
          output += chunk;
          done();
        },
      });
      const finished = once(s, "finish");
      server.emit("connection", s);
      s.push(
        "GET " +
          path +
          " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
      );
      await finished;
      s.destroy();
      assert.equal(Number(output.split(" ")[1]), code, output);
      assert.match(output, expected);
    }
  });
});
describe("Live databases", { timeout: 60000 }, () => {
  test(
    "Redis ordering, movement, expiry and reconnect during cleanup",
    { skip: !process.env.REDIS_URL },
    async () => {
      const r = connect(),
        prefix = "loc27:" + randomUUID() + ":",
        s = new LocationService(r, prefix, { lease: 2000 });
      const send = (seq, changes = {}) =>
        s.ingestHeartbeat({ ...p, seq, timestampMs: Date.now(), ...changes });
      try {
        await s.open("B", "s", "dhaka");
        await Promise.all([send(814), send(816)]);
        assert.equal((await s.read("B")).seq, 816);
        assert.equal((await send(815)).decision, "older");
        const saved = JSON.parse((await s.read("B")).payload);
        assert.equal((await s.ingestHeartbeat(saved)).decision, "duplicate");
        assert.equal((await s.findNearbyDrivers(q))[0].driverId, "B");
        await send(817, { lon: 90.4298 });
        assert.equal(
          (await s.getCellSupply({ city: p.city, cellId: cell(p) })).count,
          0,
        );
        await new Promise((resolve) => setTimeout(resolve, 2150));
        assert.equal(
          await r.zcard(s.key("geo", route({ ...q, driverId: "B" }, "cell"))),
          1,
        );
        assert.deepEqual(await s.findNearbyDrivers(q), []);
        const jobs = await s.due();
        assert.equal(jobs.length, 1);
        await send(818, { lon: 90.4298 });
        assert.equal(await s.clean(jobs), 0);
        assert.equal((await s.findNearbyDrivers(q)).length, 1);
        await s.open("B", "next", "dhaka");
        assert.equal((await send(819)).decision, "session");
        assert.equal(
          (await send(1, { sessionId: "next" })).decision,
          "accepted",
        );
        await new Promise((resolve) => setTimeout(resolve, 2150));
        assert.equal(await s.clean(), 1);
        assert.equal(await r.zcard(s.key("geo", route(p, "cell"))), 0);
      } finally {
        try {
          await clearOwned(r, prefix);
        } finally {
          r.disconnect();
        }
      }
    },
  );
  test(
    "PostgreSQL history deduplication and proximity",
    { skip: !process.env.DATABASE_URL },
    async () => {
      const db = database(),
        run = randomUUID();
      try {
        const { gis } = await init(db);
        await save(db, run, [{ ...p, expiresAt: 30000 }]);
        await save(db, run, [p, p], true);
        assert.equal(
          (
            await db.query("SELECT driver FROM loc27_history WHERE run=$1", [
              run,
            ])
          ).rowCount,
          1,
        );
        for (const path of new Set([false, gis]))
          assert.equal(
            (await sqlNearby(db, run, q, 20000, path))[0].driverId,
            "B",
          );
      } finally {
        try {
          for (const table of ["loc27_positions", "loc27_history"])
            await db.query("DELETE FROM " + table + " WHERE run=$1", [run]);
        } finally {
          await db.end();
        }
      }
    },
  );
});

describe("Boundary regressions", limits, () => {
  test("Only accepted versions reach history, including after a lost race", async () => {
    const saved = [];
    const svc = new LocationService(null, "test:", {
      now: () => 11000,
      writer: { enqueue: (r) => saved.push(r) },
    });
    let record = { ...p, seq: 814 };
    svc.read = async () => record;
    svc.commit = async (old, next) => {
      record = next;
      return "accepted";
    };
    await svc.ingestHeartbeat(p);
    for (const fields of [
      {},
      { seq: 815 },
      { lon: 90.43 },
      { sessionId: "past" },
    ])
      await svc.ingestHeartbeat({ ...p, ...fields });
    svc.commit = async () => {
      record = { ...p, seq: 820 };
      return "retry";
    };
    assert.equal(
      (await svc.ingestHeartbeat({ ...p, seq: 817 })).decision,
      "older",
    );
    assert.equal(saved.length, 1);
  });
  test("Fan-out remains bounded for a five kilometer search", async () => {
    const svc = new LocationService(null, "test:", { layout: "split" });
    let active = 0,
      max = 0;
    svc.search = async (owner) => {
      max = Math.max(max, ++active);
      await new Promise((resolve) => setImmediate(resolve));
      active--;
      return { owner, ids: [] };
    };
    assert.deepEqual(await svc.findNearbyDrivers({ ...q, radiusKm: 5 }), []);
    assert.equal(max, 6);
  });
  test("Session changes require a fresh open before sequence one", async () => {
    const old = { ...p, seq: 4812 };
    const fresh = normalize({ ...p, seq: 1, sessionId: "next" });
    assert.equal(decide(old, fresh, 11000, 12000), "session");
    assert.equal(
      decide({ ...old, seq: 0, sessionId: "next" }, fresh, 11000, 12000),
      "accepted",
    );
  });
});
