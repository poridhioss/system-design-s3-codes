import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { EtaService } from "./EtaService.js";
import { origin, nodes, point, roads, snap } from "./cityRoadGraph.js";
import { driver, fleet, TrafficStore, Feed } from "./trafficFeed.js";
import { connect, clearOwned } from "./redisClient.js";
import { match, Matcher } from "./mapMatcher.js";
import { createApp } from "./server.js";

const limits = { timeout: 15000 };
function setup() {
  let clock = 100000;
  const values = {},
    cache = new Map();
  let version = 0;
  const store = {
    key: "district",
    async snapshot() {
      return { version: String(version), values: { ...values } };
    },
    async write(k, v) {
      if (values[k]?.timestampMs > v.timestampMs) return "older";
      values[k] = v;
      version++;
      return "accepted";
    },
    async get(keys) {
      return keys.map((k) => cache.get(k));
    },
    async save(v, entries) {
      if (String(version) !== v) return 0;
      for (const [k, e] of entries) cache.set(k, e);
      return 1;
    },
  };
  const eta = new EtaService(store, { now: () => clock });
  const batch = (ids = "AB", opts = {}) =>
    eta
      .estimateBatchEtas({
        origin,
        drivers: [...ids].map((id) => driver(id, id, clock)),
        ...opts,
      })
      .then((x) => x.results);
  const set = (segmentId, speedKmh) =>
    eta.updateSegmentTraffic({ segmentId, speedKmh, timestampMs: ++clock });
  return { store, eta, batch, set, advance: (ms) => (clock += ms) };
}
describe("Road costs", limits, () => {
  it("derives the station comparison", async () => {
    const rows = await setup().batch();
    assert.deepEqual(
      rows.map((r) => [
        r.driverId,
        r.distanceM,
        r.routeDistanceM,
        r.etaSeconds,
      ]),
      [
        ["B", 700, 1000, 180],
        ["A", 300, 2400, 480],
      ],
    );
  });
  it("agrees on every directed pair, even across closures", async () => {
    const { batch, eta, set } = setup();
    const ids = Object.keys(nodes).join("");
    for (let i = 0; i < 3; i++) {
      if (i === 1) await set("market", 30);
      if (i === 2)
        await eta.closure({
          segmentId: "bridge",
          closed: true,
          timestampMs: 100000,
        });
      for (const end of Object.keys(nodes)) {
        let expected;
        for (const algorithm of ["dijkstra", "astar", "reverse"]) {
          const rows = await batch(ids, {
            origin: nodes[end],
            algorithm,
            cache: false,
          });
          const times = rows.map((r) => [r.driverId, r.etaSeconds]);
          expected ??= times;
          assert.deepEqual(times, expected);
          for (const row of rows.filter((r) => r.segments)) {
            let pos = row.driverId;
            for (const id of row.segments) {
              assert.equal(roads[id].from, pos);
              pos = roads[id].to;
            }
            assert.equal(pos, end);
          }
        }
      }
    }
  });
  it("handles ties consistently and preserves one-way travel", async () => {
    const { batch } = setup();
    assert.equal(
      (await batch("S", { origin: nodes.A }))[0].reason,
      "unreachable",
    );
    const rows = await batch("", {
      drivers: [driver("z", "B", 100000), driver("b", "B", 100000)],
    });
    assert.equal(rows[0].driverId, "b");
  });
  it("rejects expired, unsupported and ambiguous endpoints", async () => {
    assert.throws(() => snap(point(700, 10)));
    assert.throws(() => snap(point(3000, 0)));
    await assert.rejects(setup().batch("", { drivers: [driver("A", "A", 1)] }));
  });
  it("a small shortlist excludes the fastest car", async () => {
    const rows = fleet(100000);
    const all = await setup().batch("", { drivers: rows });
    assert.equal(all[0].driverId, "B");
    assert.ok(all.filter((r) => r.distanceM < 700).length >= 3);
  });
});
describe("Traffic evidence", limits, () => {
  const p = (x, y, seq, id = "p", speedKmh = 10) => ({
    ...driver(id, "B", 90000 + seq * 4000),
    ...point(x, y),
    seq,
    speedKmh,
  });
  it("filters ambiguity, reverse travel, session changes and waits", () => {
    assert.equal(match(p(600, 0, 1), p(590, 0, 2)), "approach");
    assert.equal(match(p(600, 10, 1), p(590, 10, 2)), undefined);
    assert.equal(match(p(590, 0, 1), p(600, 0, 2)), undefined);
    assert.equal(
      match(p(600, 0, 1), { ...p(590, 0, 2), sessionId: "new" }),
      undefined,
    );
    assert.equal(match(p(600, 0, 1), p(600, 0, 2)), undefined);
  });
  it("requires three distinct probes and uses the median", () => {
    const m = new Matcher();
    for (const speed of [8, 10, 40]) {
      const id = String(speed);
      m.observe(p(300, 0, 1, id), 100000);
      const row = m.observe(p(280, 0, 2, id, speed), 100000);
      assert.equal(row?.speedKmh, speed === 40 ? 10 : undefined);
    }
  });
});
describe("Route freshness", limits, () => {
  it("reuses a warm result then handles a slowdown and recovery", async () => {
    const { batch, set } = setup();
    await batch();
    assert.equal((await batch())[0].routeSource, "cache");
    await set("station", 4);
    assert.equal((await batch())[0].driverId, "A");
    await set("station", 20);
    assert.equal((await batch())[0].driverId, "B");
  });
  it("finds a newly faster unused road and handles passive expiry", async () => {
    const { batch, set, advance } = setup();
    await batch();
    await set("market", 30);
    assert.equal((await batch())[0].etaSeconds, 120);
    advance(30000);
    assert.equal((await batch())[0].etaSeconds, 180);
  });
  it("cannot publish across a concurrent update", async () => {
    const { batch, set, store } = setup(),
      save = store.save;
    store.save = async (...args) => {
      await set("station", 4);
      store.save = save;
      return save(...args);
    };
    assert.equal((await batch())[0].reason, "snapshot_changed");
    assert.equal((await batch())[0].driverId, "A");
  });
  it("rejects bad speeds and late updates", async () => {
    const { eta, set } = setup();
    await set("station", 5);
    assert.equal(
      await eta.updateSegmentTraffic({
        segmentId: "station",
        timestampMs: 99999,
        speedKmh: 40,
      }),
      "older",
    );
    await assert.rejects(set("station", 0));
    await assert.rejects(set("station", 100));
  });
  it("closes and reopens the bridge", async () => {
    const { eta, batch, advance } = setup();
    await batch();
    for (const closed of [true, false]) {
      await eta.closure({
        segmentId: "bridge",
        closed,
        timestampMs: advance(1),
      });
      assert.equal((await batch("A"))[0].etaSeconds, closed ? null : 480);
    }
  });
  it("separates cache outage, deadline and missing traffic state", async () => {
    const { store, batch, eta, advance } = setup();
    await batch();
    store.get = async () => {
      throw Error();
    };
    assert.equal((await batch())[0].reason, "cache_unavailable");
    eta.budgetMs = 0;
    assert.equal((await batch())[0].routeSource, "recent");
    advance(5000);
    assert.equal((await batch())[0].etaSeconds, null);
    store.snapshot = async () => {
      throw Error();
    };
    assert.equal((await batch())[0].reason, "traffic_unavailable");
  });
});
describe(
  "Live Redis and HTTP",
  { timeout: 60000, skip: !process.env.REDIS_URL },
  () => {
    it("opens sessions, rejects C, updates atomically and serves the ranking", async () => {
      const redis = connect(),
        prefix = "loc27:" + randomUUID() + ":";
      let server;
      try {
        const store = new TrafficStore(redis, prefix);
        await store.init();
        const eta = new EtaService(store),
          feed = new Feed(redis, prefix, eta);
        assert.deepEqual(
          (await feed.nearby()).map((r) => r.driverId),
          ["A", "B"],
        );
        assert.equal((await feed.sample()).speedKmh, 10);
        server = createApp(eta, feed).listen(0, "127.0.0.1");
        await once(server, "listening");
        async function post(path, body) {
          const res = await fetch(
            "http://127.0.0.1:" + server.address().port + path,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            },
          );
          assert.equal(res.status, 200);
          return res.json();
        }
        const row = {
          segmentId: "market",
          speedKmh: 30,
          timestampMs: Date.now(),
        };
        assert.equal((await post("/traffic/update", row)).decision, "accepted");
        assert.equal(
          (await post("/traffic/update", row)).decision,
          "duplicate",
        );
        assert.equal(
          (await post("/traffic/update", { ...row, speedKmh: 4 })).decision,
          "conflict",
        );
        assert.equal(
          (
            await post("/traffic/update", {
              ...row,
              timestampMs: row.timestampMs - 1,
            })
          ).decision,
          "older",
        );
        assert.equal((await post("/eta/batch", {})).results[0].etaSeconds, 120);
        assert.equal(
          (await post("/eta/batch", {})).results[0].routeSource,
          "cache",
        );
      } finally {
        server?.close();
        try {
          await clearOwned(redis, prefix);
        } finally {
          redis.disconnect();
        }
      }
    });
  },
);

import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
// Exercise the Express middleware without binding an external port.
async function request(app, url, body) {
  const req = new IncomingMessage(new Socket());
  const raw = Buffer.from(JSON.stringify(body));
  Object.assign(req, {
    url,
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(raw.length),
    },
  });
  const res = new ServerResponse(req);
  const result = new Promise((resolve) => {
    res.end = (chunk) =>
      resolve({ status: res.statusCode, data: JSON.parse(chunk.toString()) });
  });
  app(req, res);
  req.push(raw);
  req.push(null);
  return result;
}
describe("Station walkthrough", limits, () => {
  it("routes JSON updates, stale observations and invalid bodies", async () => {
    const { eta, advance } = setup();
    const app = createApp(eta, {
      nearby: async () => ["A", "B"].map((id) => driver(id, id, advance(0))),
    });
    const batch = async () =>
      (await request(app, "/eta/batch", {})).data.results;
    assert.equal((await batch())[0].etaSeconds, 180);
    assert.equal((await batch())[0].routeSource, "cache");
    const update = { segmentId: "station", speedKmh: 4, timestampMs: 100000 };
    assert.equal(
      (await request(app, "/traffic/update", update)).data.decision,
      "accepted",
    );
    assert.equal((await batch())[0].driverId, "A");
    assert.equal(
      (await request(app, "/traffic/update", { ...update, timestampMs: 99999 }))
        .data.decision,
      "older",
    );
    assert.equal((await request(app, "/traffic/update", {})).status, 400);
    advance(31000);
    assert.equal((await batch())[0].reason, "traffic_stale");
  });
  it("improves an existing station cost through Market Road", async () => {
    const { batch, set } = setup();
    await set("market", 18);
    for (const algorithm of ["astar", "dijkstra", "reverse"]) {
      const [b] = await batch("B", { algorithm, cache: false });
      assert.deepEqual(b.segments, ["market", "lane"]);
      assert.equal(b.etaSeconds, 160);
    }
  });
});

describe("Accepted location reports", limits, () => {
  it("carries B through actual location filtering and matches three moving probes", async () => {
    const sessions = new Map(),
      live = new Map(),
      owners = new Map();
    const redis = {
      async get(id) {
        return sessions.get(id);
      },
      async applyLocation(
        sk,
        lk,
        old,
        key,
        expiry,
        previous,
        id,
        action,
        value,
        record,
      ) {
        sessions.set(sk, value);
        live.delete(lk);
        if (action !== "open") {
          live.set(lk, record);
          owners.set(id, key);
        }
        return "accepted";
      },
      async geosearch(key) {
        return [...owners.keys()].filter((id) => owners.get(id) === key);
      },
      async mget(...keys) {
        return keys.map((k) => live.get(k));
      },
    };
    const { eta } = setup();
    eta.now = Date.now;
    const feed = new Feed(redis, "station:", eta);
    const drivers = await feed.nearby();
    assert.deepEqual(
      drivers.map((p) => p.driverId),
      ["A", "B"],
    );
    assert.equal((await feed.sample()).speedKmh, 10);
    const rows = (await eta.estimateBatchEtas({ origin, drivers })).results;
    assert.equal(rows[0].etaSeconds, 288);
  });
});

describe("Station explorer", limits, () => {
  function station() {
    const { eta, advance } = setup();
    const app = createApp(eta, {
      nearby: async (limit) =>
        ["A", "B"].slice(0, limit).map((id) => driver(id, id, advance(0))),
    });
    const run = async (body = {}) => {
      const response = await request(app, "/explorer/run", body);
      assert.equal(response.status, 200);
      return response.data;
    };
    return { app, run, advance };
  }

  it("serves the station player at the root", async () => {
    const { app } = station();
    const req = new IncomingMessage(new Socket());
    Object.assign(req, { url: "/", method: "GET", headers: {} });
    const res = new ServerResponse(req),
      chunks = [];
    const html = await new Promise((resolve, reject) => {
      res.on("error", reject);
      res.write = (chunk) => {
        chunks.push(Buffer.from(chunk));
        return true;
      };
      res.end = (chunk) => {
        if (chunk) chunks.push(Buffer.from(chunk));
        resolve(Buffer.concat(chunks).toString());
        res.emit("finish");
      };
      app(req, res);
      req.push(null);
    });
    assert.equal(res.statusCode, 200);
    assert.match(html, /id="openStory"/);
    assert.match(html, /\/explorer\/run/);
  });
  it("shares traffic, saved routes and recovery with the batch endpoint", async () => {
    const { app, run, advance } = station();
    const slow = await run({ action: "speed", road: "station", speed: 4 });
    assert.equal(slow.traffic.expires.station, 30000);
    const rows = (await request(app, "/eta/batch", {})).data.results;
    assert.deepEqual(
      rows.map((r) => [r.driverId, r.etaSeconds, r.routeSource]),
      [
        ["A", 480, "cache"],
        ["B", 612, "cache"],
      ],
    );
    advance(31000);
    assert.equal((await run()).results[0].reason, "traffic_stale");
    const closed = await run({ action: "bridge", closed: true });
    assert.equal(
      closed.results.find((r) => r.driverId === "A").reason,
      "unreachable",
    );
    advance(1);
    const reset = await run({ action: "reset" });
    assert.deepEqual(
      reset.results.map((r) => r.etaSeconds),
      [180, 480],
    );
    assert.deepEqual(reset.traffic.closed, []);
  });
  it("routes selected junctions and rejects unsupported changes", async () => {
    const { app, run } = station();
    const batch = await run({
      a: "D",
      b: "M",
      limit: 1,
      algorithm: "astar",
      cache: false,
    });
    assert.equal(batch.ordinary, false);
    assert.deepEqual(batch.stats.trace, ["D", "A", "W", "E", "S"]);
    for (const input of [
      { action: "speed", road: "unknown", speed: 4 },
      { a: "S" },
      { limit: 0 },
    ]) {
      assert.equal((await request(app, "/explorer/run", input)).status, 400);
    }
  });
});
