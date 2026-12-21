import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { station } from "./pricingStore.js";
import { EtaService } from "./EtaService.js";
import { driver } from "./trafficFeed.js";
import { compare, order, fairness } from "./ranking.js";
import { MatchingService } from "./MatchingService.js";
import { eligible, parse } from "./dispatchStore.js";
import { recover } from "./recovery.js";
import { createApp } from "./server.js";
import { createStation } from "./station.js";
import { connect, clearOwned } from "./redisClient.js";
import { control, runTrack, summarize } from "./load_test_matching.js";

const limits = { timeout: 10000 };
const candidate = () => driver("B", "B");
const base = {
  rideId: "r", state: "SEARCHING", generation: 0, attempted: {},
  deadline: 50000, pickup: station
};
const raw = JSON.stringify(base);
const offer = (s, p = candidate()) => s.proposal(raw, p, 1000);
describe("Pickup decisions", limits, () => {
  it("checks both arrival orders and individual waits", () => {
    const a = compare(), b = compare([[180, 720], [120, 180]]);
    assert.deepEqual(a.batch.waits, [184, 184]);
    assert.equal(a.greedy.total - a.batch.total, 472);
    assert.equal(b.greedy.total - b.batch.total, -8);
  });
  it("maximizes served riders before minimizing wait", () => {
    const { batch } = compare([[1, 100], [2, null], [null, null]]);
    assert.equal(batch.unserved, 1);
    assert.deepEqual(batch.pair, [1, 0, null]);
  });
  it("bounds exhaustive search and rejects invalid costs", () => {
    for (const m of [[], [[1], []], [[-1]], Array(5).fill([2])])
      assert.throws(() => compare(m));
  });
  it("exposes a driver outside the fairness band", () => {
    assert.deepEqual(fairness().cars.map(x => x.offers), [15, 15, 0]);
    assert.equal(fairness(null).meanPickup, 180);
    assert.equal(fairness(15).meanPickup, 185);
    assert.equal(fairness(30).cars[2].offers, 10);
  });
  it("compares distance, road time and a station slowdown", async () => {
    const values = {}, eta = new EtaService({ snapshot: async () => ({ version: "1", values }) });
    const route = async () => order((await eta.estimateBatchEtas({
      origin: station,
      drivers: [driver("A", "A"), candidate()], cache: false
    })).results);
    const a = await route();
    assert.deepEqual(a.map(x => x.distanceM), [700, 300]);
    assert.deepEqual(a.map(x => x.etaSeconds), [180, 480]);
    values.station = { timestampMs: Date.now(), speedKmh: 4 };
    assert.deepEqual((await route()).map(x => x.etaSeconds), [480, 612]);
  });
  it("keeps degradation visible and skips unreachable routes", () => {
    assert.deepEqual(order([{ etaSeconds: null }, { etaSeconds: 10, degraded: true }]),
      [{ etaSeconds: 10, degraded: true }]);
  });
});
describe("Ownership and deadlines", limits, () => {
  it("caps the last lease and advances one generation", () => {
    const s = new MatchingService({}, "test:");
    const j = s.proposal(raw, candidate(), 49000);
    assert.equal(j.next.untilMs, 50000);
    assert.equal(j.next.generation, 1);
    assert.equal(j.next.attempted.B, true);
  });
  it("rejects a reconnect, movement, busy state and missing report", () => {
    const p = candidate();
    assert.equal(eligible(p, p, base), true);
    for (const v of [null, { ...p, sessionId: "new" }, { ...p, lat: 0 }, { ...p, status: "busy" }])
      assert.equal(eligible(v, p, base), false);
  });
  it("never submits a fourth or repeated attempt", async () => {
    const s = new MatchingService({}, "test:");
    for (const edit of [{ generation: 3 }, { attempted: { B: true } }, { state: "OFFERED" }])
      await assert.rejects(s.reserve({ ...offer(s), raw: JSON.stringify({ ...base, ...edit }) }), /Invalid/);
  });
  it("checks a prior admission before consulting the expired quote", async () => {
    const input = { riderId: "m", pickup: station, quoteId: "q", destination: "market", idempotencyKey: "k" };
    const old = { ...base, quoteId: "q", scope: JSON.stringify(["m", "dhaka", station.lat, station.lon, "market"]) };
    const s = new MatchingService({ get: async k => k.includes("request:") ? "r" : JSON.stringify(old) }, "test:");
    assert.equal((await s.admit(input)).rideId, "r");
    await assert.rejects(s.admit({ ...input, quoteId: "changed" }), /reused/);
  });
  it("reports an overdue offer without changing Redis", async () => {
    const s = new MatchingService({ time: async () => [16, 0] }, "test:");
    s.read = async () => JSON.stringify(offer(s).next);
    assert.equal((await s.view("r")).state, "EXPIRED");
  });
  it("dispatches only pending work and rechecks the current offer", async () => {
    const seen = [];
    await recover({
      redis: { time: async () => [1, 0], zrangebyscore: async () => ["a", "b", "c"] },
      read: async id => JSON.stringify({ state: { a: "SEARCHING", b: "OFFERED", c: "ASSIGNED" }[id], offerId: "B1" }),
      dispatch: id => seen.push(id), resolve: id => seen.push(id), view: () => { }
    });
    assert.deepEqual(seen, ["a", "B1"]);
  });
  it("fails closed when admission storage is unavailable", async () => {
    const s = new MatchingService({ get: async () => { throw Error("offline"); } }, "test:");
    await assert.rejects(s.requestRide({
      riderId: "m", quoteId: "q", pickup: station,
      destination: "market", idempotencyKey: "k"
    }), /offline/);
  });
});
describe("Optimistic transactions and measurements", limits, () => {
  it("retries a null EXEC and releases connection state", async () => {
    const s = new MatchingService({}, "test:"), j = offer(s);
    let execs = 0, released = 0;
    const c = {
      set() { return this }, zadd() { return this }, multi() { return this },
      watch() { }, mget: () => [raw, JSON.stringify(j.p), null, "1"],
      exec: () => ++execs === 1 ? null : [[null, "OK"]], unwatch() { released++ }
    };
    assert.deepEqual(await s.reserve(j, c), { result: "won", aborts: 1 });
    assert.equal(released, 1);
    c.exec = () => null;
    assert.deepEqual(await s.reserve(j, c), { result: "retry", aborts: 4 });
    assert.equal(released, 2);
    c.exec = () => [[Error("write failed")]];
    await assert.rejects(s.reserve(j, c), /write failed/);
    assert.equal(released, 3);
  });
  it("counts claims even when only one final owner survives", () => {
    assert.deepEqual(control(100), { claims: 100, stored: 1 });
  });
  it("uses nearest ranks for tail observations", () => {
    assert.deepEqual(summarize([2, 1, 3, 100]), { p50: 2, p95: 100, p99: 100 });
  });
});

async function request(app, url, body) {
  const req = new IncomingMessage(new Socket()), data = Buffer.from(JSON.stringify(body ?? {}));
  Object.assign(req, {
    url, method: body ? "POST" : "GET", headers: {
      "content-type": "application/json",
      "content-length": String(data.length), "idempotency-key": "stable"
    }
  });
  const res = new ServerResponse(req);
  const reply = new Promise(resolve => { res.end = chunk => resolve({ status: res.statusCode, data: JSON.parse(String(chunk)) }); });
  app(req, res); req.push(data); req.push(null);
  return reply;
}
describe("Express routes", limits, () => {
  it("takes the request key from the header", async () => {
    const app = createApp(() => ({ service: { requestRide: b => b } }));
    assert.equal((await request(app, "/rides/request", { idempotencyKey: "bad" })).data.idempotencyKey, "stable");
  });
  it("keeps the comparison independent of live dispatch", async () => {
    const app = createApp(() => ({}));
    assert.equal((await request(app, "/race", { n: 251, width: 1 })).status, 400);
    assert.equal((await request(app, "/compare", {})).data.batch.total, 368);
    assert.equal((await request(app, "/compare", { delay: -1 })).status, 400);
  });
  it("rejects unsafe mode and nonboolean acceptance", async () => {
    const app = createApp(() => ({ service: new MatchingService({}, "test:") }));
    assert.equal((await request(app, "/drivers/respond", { accepted: "false" })).status, 400);
    assert.equal((await request(app, "/rides/request", { pickup: station, riderId: "M", quoteId: "q", mode: "unsafe" })).status, 400);
  });
});

async function fixture(fn, options) {
  const r = connect(), prefix = "loc27:" + randomUUID() + ":";
  try {
    const st = await createStation(r, prefix, options);
    const input = async (id, mode = "lua") => ({
      ...await st.issue({ riderId: id, requestId: randomUUID() }),
      idempotencyKey: randomUUID(), mode
    });
    await fn(st.service, input, st);
  } finally { try { await clearOwned(r, prefix) } finally { r.disconnect() } }
}
const live = { timeout: 90000 };
const integration = process.env.REDIS_URL ? it : it.skip;
describe("Live Redis and HTTP", live, () => {
  integration("admits once, honors a saved fare and accepts once", () => fixture(async (s, input, st) => {
    const b = await input("M");
    const rows = await Promise.all(Array.from({ length: 8 }, () => s.requestRide(b)));
    const first = rows[0];
    assert.equal(first.driverId, "B");
    assert.equal(new Set(rows.map(x => x.offerId)).size, 1);
    await s.redis.del(s.pricing.key + "quote:" + b.quoteId);
    assert.equal((await s.requestRide(b)).amountMinor, b.amountMinor);
    await assert.rejects(s.requestRide({ ...b, idempotencyKey: "new" }), /expired/);
    await st.heartbeat("B");
    const yes = { ...first, accepted: true };
    for (const x of await Promise.all([s.respondToOffer(yes), s.respondToOffer(yes)]))
      assert.equal(x.state, "ASSIGNED");
    await assert.rejects(s.respondToOffer({ ...yes, accepted: false }), /conflicting/);
    assert.equal(await s.redis.pttl(s.key("owner", "B")), -1);
    const replay = await s.view(first.rideId);
    assert.equal(replay.offerId, first.offerId);
  }));
  integration("rechecks B after reconnect and falls back on decline", () => fixture(async (s, input, st) => {
    const b = await s.requestRide(await input("M", "watch"));
    await st.heartbeat("B", true);
    await assert.rejects(s.respondToOffer({ ...b, accepted: true }), /session/);
    const a = await s.respondToOffer({ ...b, accepted: false });
    assert.equal(a.driverId, "A");
    assert.equal((await s.respondToOffer({ ...a, accepted: false })).state, "UNMATCHED");
  }));
  integration("recovers after restart without releasing a newer owner's offer", () => fixture(async (s, input) => {
    const old = await s.requestRide(await input("M"));
    await sleep(550);
    assert.equal((await s.view(old.rideId)).state, "EXPIRED");
    s.leaseMs = 15000;
    const other = await s.requestRide(await input("N"));
    assert.equal(other.driverId, "B");
    const replacement = new MatchingService(s.redis, s.prefix, s.locations, s.eta, s.pricing);
    await Promise.all([recover(s), recover(replacement)]);
    const a = await s.view(old.rideId);
    assert.equal(a.driverId, "A"); assert.equal(a.generation, 2);
    await assert.rejects(s.respondToOffer({ ...old, accepted: true }), /Expired/);
    assert.equal(await s.redis.get(s.key("owner", "B")), other.offerId);
    assert.equal((await s.respondToOffer({ ...other, accepted: true })).state, "ASSIGNED");
  }, { leaseMs: 400 }));
  integration("recovers admission and enforces the overall deadline", () => fixture(async (s, input) => {
    const ride = await s.admit(await input("M"));
    await sleep(350);
    await recover(s);
    assert.equal((await s.view(ride.rideId)).reason, "deadline");
  }, { deadlineMs: 250 }));
  integration("cannot reserve two cars for one ride", () => fixture(async (s, input) => {
    const ride = await s.admit(await input("M"));
    const saved = await s.read(ride.rideId);
    const jobs = await Promise.all(["A", "B"].map(async id => s.proposal(saved,
      { ...parse(await s.redis.get(s.key("live", id))), etaSeconds: 180 }, Date.now())));
    const rows = await Promise.all(jobs.map(j => s.reserve(j)));
    assert.equal(rows.filter(x => x.result === "won").length, 1);
  }));
  integration("checks the two safe contention tracks", async () => {
    const r = connect(), pool = Array.from({ length: 4 }, () => r.duplicate({ retryStrategy: () => null }));
    try {
      for (const mode of ["watch", "lua"]) {
        const x = await runTrack(r, pool, mode, 20, 1);
        assert.equal(x.distinct, 1); assert.equal(x.duplicateOffers, 0);
      }
    } finally { for (const c of [...pool, r]) c.disconnect() }
  });
  integration("serves a full HTTP request and response", () => fixture(async (s, input, st) => {
    const server = createApp(() => st).listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const root = "http://127.0.0.1:" + server.address().port;
      const post = async (path, b) => {
        const res = await fetch(root + path, {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": "abc" },
          body: JSON.stringify(b), signal: AbortSignal.timeout(5000)
        });
        assert.equal(res.status, 200); return res.json()
      };
      assert.equal((await (await fetch(root + "/station")).json()).leaseMs, 15000);
      const race = await post("/race", { n: 10, width: 1 });
      assert.deepEqual(race.rows.map(r => r.assigned), [1, 1, 1]);
      assert.equal(race.control.claims, 10);
      const q = await post("/quotes", { riderId: "M", requestId: "q" });
      const first = await post("/rides/request", q);
      const result = await post("/drivers/respond", { ...first, accepted: true });
      assert.equal(result.state, "ASSIGNED");
      assert.equal((await (await fetch(root + "/rides/" + first.rideId)).json()).offerId, first.offerId);
    } finally { server.close() }
  }));
});
