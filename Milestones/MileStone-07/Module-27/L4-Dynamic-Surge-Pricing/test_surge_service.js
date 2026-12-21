import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { once } from "node:events";
import { SurgeService, price } from "./SurgeService.js";
import { advance, inspect, ring, station } from "./pricingStore.js";
import { createApp, workspace } from "./server.js";
import { simulate, trace } from "./marketplaceSimulator.js";

const limits = { timeout: 10000 };
const row = (demand = 12, current = 4, weight = 1) => ({
  demand,
  current,
  mean: current,
  weight,
});
const intent = {
  city: "dhaka",
  cellId: "0_-1",
  requestId: "mina",
  timestampMs: 100000,
};
const trip = {
  riderId: "mina",
  requestId: "first",
  pickup: station,
  destination: "market",
};

// Small deterministic doubles exercise service decisions. The live suite runs the Lua scripts.
function setup() {
  let now = 100000;
  const values = new Map(),
    counts = {},
    supply = { "0_-1": 4 };
  const redis = {
    get: async (key) => values.get(key) ?? null,
    pipeline() {
      const ids = [];
      return {
        zcount(key) {
          ids.push(key.split(":").at(-1));
        },
        async exec() {
          return ids.map((id) => [null, counts[id] ?? 0]);
        },
      };
    },
    async eval(script, n, key, ...args) {
      const old = values.get(key);
      if (n === 1) {
        if ((old ?? "") !== args[0]) return 0;
        values.set(key, args[1]);
        return 1;
      }
      const [other, value] = args;
      if (key.includes("seen:")) {
        if (old) return old === value ? "duplicate" : "conflict";
        values.set(key, value);
        counts[value] = (counts[value] ?? 0) + 1;
        return "accepted";
      }
      if (old) return old;
      values.set(key, value);
      values.set(other, value);
      return value;
    },
  };
  const locations = {
    async getCellSupply({ city, cellId }) {
      return { city, cellId, count: supply[cellId] ?? 0, observedAt: now };
    },
  };
  const service = new SurgeService(redis, locations, "test:", {
    now: () => now,
  });
  return { service, values, counts, supply, advance: (ms) => (now += ms) };
}

describe("Window and pricing arithmetic", limits, () => {
  it("expires the left edge and includes the current sample", () => {
    const a = advance(
      [
        { at: 0, count: 100 },
        { at: 5000, count: 6 },
      ],
      4,
      60000,
    );
    assert.equal(a.mean, 5);
    assert.equal(a.samples.length, 2);
  });
  it("keeps four neighbors of each kind", () => {
    const rows = ring("0_-1");
    assert.equal(new Set(rows.map((r) => r.cellId)).size, 9);
    assert.deepEqual(
      rows.map((r) => r.weight).sort(),
      [0.25, 0.25, 0.25, 0.25, 0.5, 0.5, 0.5, 0.5, 1],
    );
  });
  it("weights counts before dividing", () => {
    const p = price([row(), row(0, 4, 0.5)]);
    assert.equal(p.pressure, 2);
    assert.equal(p.target, 1.5);
  });
  it("steps toward a target without rounding state", () => {
    let v = 1;
    for (const next of [1.3, 1.51, 1.657]) {
      v = price([row()], v).multiplier;
      assert.ok(Math.abs(v - next) < 1e-9);
    }
    assert.ok(price([row(0)], v).multiplier < v);
  });
  it("handles zero supply and caps a spike", () => {
    assert.equal(price([row(200, 1)]).target, 3);
    assert.equal(price([row(1, 0)]).available, false);
    assert.equal(price([row(0, 0)]).target, 1);
    assert.equal(price([row(3, 0), row(0, 1, 0.5)]).available, true);
  });
});

describe("Observation and publication", limits, () => {
  it("rejects expired, future and out-of-district intentions", async () => {
    const { service } = setup();
    for (const patch of [
      { timestampMs: 40000 },
      { timestampMs: 100001 },
      { cellId: "2_2" },
      { requestId: "" },
    ])
      await assert.rejects(service.recordDemand({ ...intent, ...patch }));
    assert.equal(
      (await service.recordDemand({ ...intent, timestampMs: 40001 })).decision,
      "accepted",
    );
  });
  it("rejects reuse across cells and counts retries once", async () => {
    const { service, counts } = setup();
    await service.recordDemand(intent);
    assert.equal((await service.recordDemand(intent)).decision, "duplicate");
    await assert.rejects(service.recordDemand({ ...intent, cellId: "0_0" }));
    assert.equal(counts["0_-1"], 1);
  });
  it("publishes once per interval and expires exactly at 15 seconds", async () => {
    const { service, advance } = setup();
    await service.tick();
    assert.equal(await service.tick(), false);
    advance(14999);
    assert.equal((await service.getSurgeMultiplier(station)).status, "ready");
    advance(1);
    assert.equal(
      (await service.getSurgeMultiplier(station)).reason,
      "stale_snapshot",
    );
    await service.tick();
    assert.equal((await service.getSurgeMultiplier(station)).status, "ready");
  });
  it("retains unrounded state and rejects an incomplete observation", async () => {
    const { service, supply, advance, counts } = setup();
    counts["0_-1"] = 12;
    await service.tick();
    advance(5000);
    await service.tick();
    assert.equal((await service.getSurgeMultiplier(station)).multiplier, 1.51);
    supply["0_0"] = NaN;
    advance(5000);
    await assert.rejects(service.tick());
    assert.equal((await service.heatmap()).generation, 2);
  });
  it("makes the two street prices independently checkable", async () => {
    const { service, supply, counts } = setup();
    supply["0_0"] = 2;
    counts["0_-1"] = 15;
    await service.tick();
    const { cells } = await service.heatmap();
    assert.equal(cells["0_-1"].pressure, 3);
    assert.equal(cells["0_0"].pressure, 1.875);
    assert.equal(cells["0_0"].multiplier, 1.13125);
  });
  it("blocks a delayed writer", async () => {
    const { service, values } = setup();
    const original = service.redis.eval;
    service.redis.eval = async (...args) => {
      values.set(service.key + "snapshot", "newer");
      return original(...args);
    };
    assert.equal(await service.tick(), false);
    assert.equal(values.get(service.key + "snapshot"), "newer");
  });
  it("distinguishes missing, invalid, empty and failed reads", async () => {
    const { service, supply } = setup();
    assert.equal(inspect("{", 100).reason, "invalid_snapshot");
    assert.equal(
      (await service.getSurgeMultiplier(station)).reason,
      "missing_snapshot",
    );
    supply["0_-1"] = 0;
    await service.tick();
    assert.equal((await service.getSurgeMultiplier(station)).available, false);
    assert.equal((await service.issue(trip)).status, "unavailable");
    service.reader = {
      async get() {
        throw Error("offline");
      },
    };
    const p = await service.getSurgeMultiplier(station);
    assert.equal(p.reason, "read_failed");
    assert.equal(p.multiplier, 1);
    assert.equal(p.available, null);
  });
});

describe("Upfront quotes", limits, () => {
  it("keeps amount through repricing, retries and snapshot expiry", async () => {
    const { service, counts, advance } = setup();
    await service.tick();
    const q = await service.issue(trip);
    counts["0_-1"] = 12;
    advance(5000);
    await service.tick();
    assert.equal(
      (await service.issue({ ...trip, requestId: "other" })).amountMinor,
      26000,
    );
    assert.deepEqual(await service.issue(trip), q);
    advance(15000);
    assert.equal((await service.verify(q)).amountMinor, 20000);
    await assert.rejects(service.verify({ ...q, riderId: "x" }));
    await assert.rejects(
      service.issue({ ...trip, pickup: { ...station, lon: 90.43 } }),
    );
    advance(40000);
    await assert.rejects(service.verify(q));
    await assert.rejects(service.issue(trip));
  });
  it("never claims success after failed storage", async () => {
    const { service } = setup();
    await service.tick();
    service.redis.eval = async () => {
      throw Error("lost");
    };
    await assert.rejects(service.issue(trip), /lost/);
  });
});

describe("Marketplace controls", limits, () => {
  it("accounts for all 500 requests and repeats the same trace", () => {
    const a = trace();
    assert.deepEqual(a, trace());
    for (const opts of [{ on: false }, {}, { cap: 1.2 }, { unlimited: true }]) {
      const p = simulate(a, opts).summary;
      assert.equal(
        p.completed + p.inProgress + p.waiting + p.pricedOut + p.timedOut,
        500,
      );
      assert.ok(p.maxQuote <= (opts.cap ?? 3));
    }
  });
  it("reconstructs every assigned pickup and destination without moving a driver twice", () => {
    for (const on of [false, true]) {
      const { trips, summary, timeline } = simulate(trace(), { on });
      assert.equal(trips.length, summary.completed + summary.inProgress);
      const cars = Array.from({ length: 60 }, (_, i) => ({
        x: i % 5,
        free: 0,
      }));
      for (const trip of trips) {
        const car = cars[trip.driver];
        assert.ok(trip.start >= car.free);
        assert.equal(car.x, trip.from);
        assert.equal(
          trip.pickup - trip.start,
          30 + 30 * Math.abs(trip.origin - trip.from),
        );
        assert.equal(
          trip.finish - trip.pickup,
          120 + 30 * Math.abs(trip.destination - trip.origin),
        );
        car.free = trip.finish;
        car.x = trip.destination;
      }
      for (const frame of timeline) {
        const busy = trips.filter(
          (r) => r.start < frame.t && r.finish > frame.t,
        );
        assert.equal(busy.length + frame.idle, 60);
      }
    }
  });
  it("removes the demand response when everyone pays", () => {
    const a = simulate(trace(), { on: false }),
      b = simulate(trace(), { unlimited: true });
    for (const field of ["completed", "timedOut", "pickupP95", "emptyMinutes"])
      assert.equal(a.summary[field], b.summary[field]);
  });
});

async function request(app, url, body) {
  const req = new IncomingMessage(new Socket()),
    raw = Buffer.from(JSON.stringify(body ?? {}));
  Object.assign(req, {
    url,
    method: body ? "POST" : "GET",
    headers: body
      ? {
          "content-type": "application/json",
          "content-length": String(raw.length),
        }
      : {},
  });
  const res = new ServerResponse(req);
  const result = new Promise((resolve) => {
    res.end = (chunk) =>
      resolve({ status: res.statusCode, data: JSON.parse(chunk.toString()) });
  });
  app(req, res);
  if (body) req.push(raw);
  req.push(null);
  return result;
}
describe("Station API", limits, () => {
  it("keeps replay controls separate from live prices", async () => {
    const { service } = setup();
    await service.tick();
    const app = createApp(service);
    const result = await request(app, "/replay", {
      cap: 1.2,
      alpha: 1,
      windowSeconds: 30,
      neighborWeight: 0,
    });
    assert.equal(result.status, 200);
    assert.ok(result.data.on.summary.maxQuote <= 1.2);
    assert.equal(result.data.on.timeline.length, 360);
    assert.equal(
      (await request(app, "/replay", { windowSeconds: -1 })).status,
      400,
    );
    assert.equal((await service.heatmap()).generation, 1);
  });
  it("replays the guide rush, price change, empty fleet and recovery through Express", async () => {
    const { service, supply, advance } = setup();
    supply["0_0"] = 2;
    await service.tick();
    const app = createApp(service);
    const west = "/surge/quote?" + new URLSearchParams(station);
    const send = (id) =>
      request(app, "/surge/demand", {
        city: "dhaka",
        cellId: "0_-1",
        requestId: "rush-" + id,
      });
    for (let i = 1; i <= 15; i++)
      assert.equal((await send(i)).data.decision, "accepted");
    assert.equal((await send(1)).data.decision, "duplicate");
    advance(5000);
    await service.tick();
    const map = (await request(app, "/surge/heatmap")).data;
    assert.equal(map.cells["0_0"].target, 1.4375);
    assert.equal(map.cells["0_-1"].target, 2);
    const q = (await request(app, "/quotes", trip)).data;
    assert.equal(q.amountMinor, 26000);
    for (let i = 16; i <= 45; i++) await send(i);
    advance(5000);
    await service.tick();
    assert.ok((await request(app, west)).data.multiplier > q.multiplier);
    assert.equal(
      (await request(app, "/quotes/verify", { ...q, amountMinor: 1 })).data
        .amountMinor,
      26000,
    );
    supply["0_-1"] = supply["0_0"] = 0;
    advance(5000);
    await service.tick();
    assert.equal((await request(app, west)).data.available, false);
    advance(16000);
    assert.equal((await request(app, west)).data.reason, "stale_snapshot");
    supply["0_-1"] = 4;
    await service.tick();
    assert.equal((await request(app, west)).data.available, true);
  });
  it("reads a price without creating demand, then verifies a quote", async () => {
    const { service, counts } = setup();
    await service.tick();
    const app = createApp(service);
    assert.equal(
      (await request(app, "/surge/quote?" + new URLSearchParams(station))).data
        .multiplier,
      1,
    );
    assert.deepEqual(counts, {});
    assert.equal((await request(app, "/surge/quote?city=dhaka")).status, 400);
    assert.equal(
      (await request(app, "/surge/demand", intent)).data.decision,
      "accepted",
    );
    const q = (await request(app, "/quotes", trip)).data;
    assert.equal(
      (await request(app, "/quotes/verify", q)).data.quoteId,
      q.quoteId,
    );
    assert.equal((await request(app, "/surge/heatmap")).data.generation, 1);
    assert.equal((await request(app, "/replay", { cap: 8 })).status, 400);
  });
});

describe("Redis and HTTP", { timeout: 45000 }, () => {
  it(
    "checks real location records, Lua retries, window boundaries and quotes",
    { skip: !process.env.REDIS_URL && "Set REDIS_URL to run live checks" },
    async () => {
      const lab = await workspace();
      const { redis, service } = lab;
      let server;
      try {
        const at = Date.now();
        const event = { ...intent, timestampMs: at };
        const decisions = await Promise.all([
          service.recordDemand(event),
          service.recordDemand(event),
        ]);
        assert.deepEqual(decisions.map((d) => d.decision).sort(), [
          "accepted",
          "duplicate",
        ]);
        await assert.rejects(service.recordDemand({ ...event, cellId: "0_0" }));
        const key = service.key + "requests:0_-1";
        assert.equal(await redis.zcount(key, "(" + (at - 1), at), 1);
        assert.equal(await redis.zcount(key, "(" + at, at + 60000), 0);
        assert.equal((await service.locations.getCellSupply(intent)).count, 4);
        server = lab.app.listen(0, "127.0.0.1");
        await once(server, "listening");
        const url = "http://127.0.0.1:" + server.address().port;
        const home = await fetch(url + "/");
        assert.equal(home.status, 200);
        assert.match(home.headers.get("content-type"), /text\/html/);
        assert.match(await home.text(), /Station pricing/);
        const read = async (path) => (await fetch(url + path)).json();
        assert.equal(
          (await read("/surge/quote?" + new URLSearchParams(station))).status,
          "ready",
        );
        const q = await service.issue(trip);
        assert.equal((await service.verify(q)).amountMinor, 20000);
        await Promise.all(
          Array.from({ length: 14 }, (_, i) =>
            service.recordDemand({ ...event, requestId: "also-" + i }),
          ),
        );
        await lab.control({ action: "available" });
        service.lastTick = undefined;
        await redis.del(service.key + "snapshot");
        await service.tick();
        const map = await read("/surge/heatmap");
        assert.equal(map.cells["0_-1"].target, 2);
        assert.equal(map.cells["0_0"].target, 1.4375);
        assert.equal((await service.verify(q)).amountMinor, 20000);
        await lab.control({ action: "busy" });
        service.lastTick = undefined;
        await redis.del(service.key + "snapshot");
        await service.tick();
        assert.equal(
          (await service.getSurgeMultiplier(station)).available,
          false,
        );
        await lab.control({ action: "available" });
        service.lastTick = undefined;
        await redis.del(service.key + "snapshot");
        await service.tick();
        assert.equal(
          (await service.getSurgeMultiplier(station)).available,
          true,
        );
      } finally {
        if (server) await new Promise((resolve) => server.close(resolve));
        await lab.close();
      }
    },
  );
});
