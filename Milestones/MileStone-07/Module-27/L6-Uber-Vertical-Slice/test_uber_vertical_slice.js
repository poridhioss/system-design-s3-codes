import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { advance, TripService } from "./TripService.js";
import { database } from "./dbClient.js";
import { connect } from "./redisClient.js";
import { driver } from "./trafficFeed.js";
import { EtaService } from "./EtaService.js";
import { station, inspect } from "./pricingStore.js";
import { order } from "./ranking.js";
import { plausible, position } from "./fleetDriverDaemon.js";
import { nodes } from "./cityRoadGraph.js";
import { DispatchOrchestrator } from "./DispatchOrchestrator.js";
import { book, incident } from "./incident.js";
import { createApp, replay } from "./server.js";
import {
  dispose,
  summarize,
  distribution,
} from "./benchmark_vertical_slice.js";

const limits = { timeout: 10000 };
const request = {
  rideId: "one",
  riderId: "Mina",
  state: "REQUESTED",
  amountMinor: 20000,
  version: 1,
  deadline: 45000,
  generation: 0,
};
const offer = {
  type: "offer",
  driverId: "B",
  offerId: "f",
  generation: 1,
  untilMs: 15000,
  version: 1,
};
const answer = { ...offer, type: "accept", acceptedAt: 14999, version: 2 };
const offered = advance(request, offer),
  owner = advance(offered, answer);
const start = { type: "start", driverId: "B", version: 3 },
  moving = advance(owner, start);
const finish = { type: "complete", driverId: "B", version: 4 },
  done = advance(moving, finish);
const cancel = { type: "cancel", riderId: "Mina", version: 2 };
describe("One ride", limits, () => {
  it("preserves the old owner identity for conditional cleanup on evidence loss", () => {
    const t = advance(offered, { ...answer, type: "lost" });
    assert.equal(t.state, "UNMATCHED");
    assert.equal(t.offerId, offered.offerId);
    assert.throws(() => advance(t, { ...answer, version: t.version }), {
      status: 409,
    });
  });
  it("requires a recorded Redis decision time", () => {
    assert.throws(() => advance(offered, { ...answer, acceptedAt: null }), {
      status: 409,
    });
  });
  it("retains the protected fare across four writes", () => {
    assert.equal(done.state, "COMPLETED");
    assert.equal(done.version, 5);
    assert.equal(done.amountMinor, 20000);
  });
  for (const [name, t, a] of [
    ["expired response", offered, { ...answer, acceptedAt: 15000 }],
    ["past ride deadline", { ...offered, deadline: 1000 }, answer],
    ["wrong driver", offered, { ...answer, driverId: "A" }],
    ["replaced generation", offered, { ...answer, generation: 2 }],
    ["different offer", offered, { ...answer, offerId: "g" }],
    ["premature completion", owner, { ...finish, version: 3 }],
    ["wrong passenger", offered, { ...cancel, riderId: "Sami" }],
    ["stale cancellation", owner, cancel],
    ["acceptance after cancellation", advance(offered, cancel), answer],
    ["late cancellation", moving, { ...cancel, version: 4 }],
    ["terminal reversal", done, { ...start, version: 5 }],
  ])
    it("rejects " + name, () =>
      assert.throws(() => advance(t, a), { status: 409 }),
    );
  it("allows an explicit cancellation before pickup", () =>
    assert.equal(advance(owner, { ...cancel, version: 3 }).state, "CANCELLED"));
  it("moves on to a second offer", () => {
    const next = advance(offered, { ...answer, type: "expired" });
    assert.equal(
      advance(next, {
        ...offer,
        version: 3,
        generation: 2,
        driverId: "A",
        offerId: "g",
      }).driverId,
      "A",
    );
  });
});
describe("Durability boundaries with query recorders", limits, () => {
  function recorder(prior, failOn) {
    const sql = [];
    const client = {
      async query(q) {
        sql.push(
          q.split(" ")[0] +
            (q.startsWith("INSERT")
              ? " " + q.split("(")[0].split(" ").at(-1)
              : ""),
        );
        if (failOn && q.includes(failOn)) throw Error("write failed");
        return {
          rows: q.includes("FOR UPDATE")
            ? [{ data: moving }]
            : q.includes("signature,data") && prior
              ? [prior]
              : [],
        };
      },
      release() {
        sql.push("release");
      },
    };
    return {
      sql,
      service: new TripService({ connect: async () => client }, "r"),
    };
  }
  it("commits the event and completion together", async () => {
    const { service, sql } = recorder();
    await service.apply("one", "end", finish);
    assert.deepEqual(sql, [
      "BEGIN",
      "SELECT",
      "SELECT",
      "UPDATE",
      "INSERT cab_event",
      "INSERT cab_outbox",
      "COMMIT",
      "release",
    ]);
  });
  it("rolls back when the event cannot be saved", async () => {
    const { service, sql } = recorder(null, "cab_outbox");
    await assert.rejects(service.apply("one", "end", finish), /write failed/);
    assert.deepEqual(sql.slice(-2), ["ROLLBACK", "release"]);
  });
  it("replays without inserting again", async () => {
    const { service, sql } = recorder({
      signature: JSON.stringify(finish),
      data: done,
    });
    assert.deepEqual(await service.apply("one", "end", finish), done);
    assert.equal(sql.includes("UPDATE"), false);
  });
  it("refuses changed input under the same key", async () => {
    const { service } = recorder({ signature: "different", data: done });
    await assert.rejects(service.apply("one", "end", finish), { status: 409 });
  });
});
describe("Movement, delivery and evaluation", limits, () => {
  it("rejects a jump despite an ordinary declared speed", () => {
    const p = driver("B", "B", 1000),
      old = { ...p, payload: JSON.stringify(p) };
    assert.equal(
      plausible(old, { ...p, lat: p.lat + 0.1, timestampMs: 2000 }),
      false,
    );
    assert.equal(plausible(old, { ...p, timestampMs: 2000 }), true);
  });
  it("keeps the pin on the approach and stops at the station", () => {
    const mid = position(["B", "J", "S"], 150);
    assert.ok(mid.lon < nodes.B.lon && mid.lon > nodes.J.lon);
    assert.deepEqual(position(["B", "J", "S"], 800), nodes.S);
  });
  it("reverses the pickup order after a slowdown", async () => {
    const values = {},
      eta = new EtaService({
        snapshot: async () => ({ version: "1", values }),
      });
    const best = async () =>
      order(
        (
          await eta.estimateBatchEtas({
            origin: station,
            drivers: [driver("A", "A"), driver("B", "B")],
            cache: false,
          })
        ).results,
      )[0];
    assert.equal((await best()).driverId, "B");
    values.station = { speedKmh: 4, timestampMs: Date.now() };
    assert.equal((await best()).driverId, "A");
    values.station.timestampMs -= 31000;
    assert.equal((await best()).degraded, true);
  });
  it("does not sell an absent pricing snapshot", () =>
    assert.equal(inspect(null, 0).available, null));
  it("replays only missed decisions and resynchronizes a stale cursor", async () => {
    const events = [{ version: 1 }, { version: 2 }, { version: 3 }];
    assert.deepEqual(replay(events, 2), [events[2]]);
    assert.deepEqual(replay(events, 3), []);
    assert.equal(replay(events, 8)[0].snapshot, true);
    const { stream } = await import("./server.js");
    for (const cursor of [1, 3]) {
      let close,
        body = "",
        ended = false;
      const clients = new Set();
      await stream(
        {
          trips: { get: async () => ({}), history: async () => events },
          mark() {},
        },
        {
          params: { rideId: "demo" },
          query: { once: "1" },
          get: () => String(cursor),
        },
        {
          set() {},
          flushHeaders() {},
          on(_, fn) {
            close = fn;
          },
          write(chunk) {
            body += chunk;
            return true;
          },
          end() {
            ended = true;
            close();
          },
        },
        clients,
      );
      assert.ok(ended);
      assert.equal(clients.size, 0);
      assert.deepEqual(
        body.match(/^id: .+$/gm) ?? [],
        cursor === 1 ? ["id: 2"] : [],
      );
    }
  });
  it("retains failures in the denominator", () => {
    const r = summarize([
      { offerMs: 499 },
      { offerMs: 500 },
      { dropped: true },
      { error: true },
      { unmatched: true },
    ]);
    assert.equal(r.submitted, 5);
    assert.equal(r.within500, 1);
    assert.equal(r.submittedFractions.within500, 0.2);
    assert.equal(
      summarize([{ offerMs: 499.9999 }]).targets.medianBelow500,
      true,
    );
    assert.equal(summarize([{ offerMs: 500 }]).targets.medianBelow500, false);
    assert.equal(summarize([{ dropped: true }]).targets.medianBelow500, null);
    assert.equal(r.firstOfferMs.n, 2);
    assert.equal(distribution([]).p99, null);
    assert.equal(
      distribution(Array.from({ length: 100 }, (_, i) => i + 1)).p99,
      99,
    );
  });
  it("serializes work for one ride even after failure", async () => {
    const s = new DispatchOrchestrator(null, {}, randomUUID()),
      log = [];
    await Promise.allSettled([
      s.serial("x", async () => {
        await sleep(5);
        log.push(1);
        throw Error();
      }),
      s.serial("x", () => log.push(2)),
    ]);
    assert.deepEqual(log, [1, 2]);
    assert.equal(s.lanes.size, 0);
  });
  it("uses the admission key from the HTTP header", async () => {
    const app = createApp({ requestRide: (b) => b });
    const req = new IncomingMessage(new Socket()),
      raw = Buffer.from('{"idempotencyKey":"body"}');
    Object.assign(req, {
      method: "POST",
      url: "/rides/request",
      headers: {
        "content-type": "application/json",
        "content-length": String(raw.length),
        "idempotency-key": "header",
      },
    });
    const res = new ServerResponse(req);
    const reply = new Promise((resolve) => {
      res.end = (x) => resolve(JSON.parse(String(x)));
    });
    app(req, res);
    req.push(raw);
    req.push(null);
    assert.equal((await reply).idempotencyKey, "header");
  });
});
const live = !!(process.env.REDIS_URL && process.env.DATABASE_URL);
async function exercise(fn, options) {
  const db = await database(),
    redis = connect(),
    s = new DispatchOrchestrator(db, redis, randomUUID(), options);
  try {
    await s.init();
    await fn(s);
  } finally {
    try {
      await dispose(s);
    } finally {
      redis.disconnect();
      await db.end();
    }
  }
}
const liveCase = live ? it : it.skip;
describe("Live PostgreSQL, Redis and HTTP", { timeout: 180000 }, () => {
  liveCase("protects admission and completion on retry", () =>
    exercise(async (s) => {
      const q = await s.quote({ riderId: "Mina", requestId: "q" });
      const input = { ...q, idempotencyKey: "key" };
      const [x, y] = await Promise.all([
        s.requestRide(input),
        s.requestRide(input),
      ]);
      assert.equal(x.rideId, y.rideId);
      await s.redis.del(s.pricing.key + "quote:" + q.quoteId);
      assert.equal((await s.requestRide(input)).amountMinor, q.amountMinor);
      const a = await s.respondToOffer({ ...x, accepted: true });
      assert.deepEqual(await s.respondToOffer({ ...x, accepted: true }), a);
      const t = await s.command(x.rideId, "start", a, "start");
      const results = await Promise.all(
        [1, 2].map(() => s.command(x.rideId, "complete", t, "end")),
      );
      assert.deepEqual(...results);
      await Promise.all([s.send(), s.send()]);
      const evidence = await s.inspect(x.rideId);
      assert.equal(evidence.payment.instructions, 1);
      const steps = evidence.timeline.map((x) => x.step);
      let last = -1;
      for (const step of [
        "fare_verified",
        "admission_returned",
        "lookup",
        "routing",
        "reserved",
        "offer_ready",
        "redis_accepted",
        "assignment_committed",
        "start_returned",
        "complete_returned",
        "consumer_returned",
        "delivery_acknowledged",
      ]) {
        const index = steps.indexOf(step, last + 1);
        assert.ok(index > last, step);
        last = index;
      }
      assert.equal(evidence.timeline.at(-1).eventId, evidence.payment.event_id);
    }),
  );
  liveCase("serializes competing admission keys for one rider", () =>
    exercise(async (s) => {
      const r = await Promise.allSettled([
        book(s, "Mina", "a"),
        book(s, "Mina", "b"),
      ]);
      assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
    }),
  );
  liveCase("rejects a second SQL assignment even without the Redis guard", () =>
    exercise(async (s) => {
      const ids = ["first", "second"];
      for (const id of ids) {
        await s.trips.admit(
          {
            ...request,
            rideId: id,
            riderId: id,
            quoteId: id,
            currency: "BDT",
          },
          "key",
        );
        await s.trips.apply(id, "offer", { ...offer, offerId: id });
      }
      const r = await Promise.allSettled(
        ids.map((id) =>
          s.trips.apply(id, "accept", { ...answer, offerId: id }),
        ),
      );
      assert.equal(r.filter((x) => x.status === "fulfilled").length, 1);
      assert.equal(r.find((x) => x.status === "rejected").reason.status, 409);
    }),
  );
  liveCase("fences simultaneous cancellation and acceptance", () =>
    exercise(async (s) => {
      const t = await book(s);
      const outcomes = await Promise.allSettled([
        s.respondToOffer({ ...t, accepted: true }),
        s.command(t.rideId, "cancel", t, "stop"),
      ]);
      assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
      const actual = await s.inspect(t.rideId);
      const accepted = outcomes[0].status === "fulfilled";
      assert.equal(
        actual.trip.state,
        accepted ? "DRIVER_ASSIGNED" : "CANCELLED",
      );
      assert.equal(actual.owner, accepted ? t.offerId : null);
    }),
  );
  liveCase("rejects an offer after the session changes or goes offline", () =>
    exercise(async (s) => {
      const t = await book(s);
      s.fleet.offline.add(t.driverId);
      await s.fleet.beat(t.driverId, true);
      await assert.rejects(s.respondToOffer({ ...t, accepted: true }), {
        status: 409,
      });
    }),
  );
  liveCase("moves to the next generation after expiry", () =>
    exercise(
      async (s) => {
        const t = await book(s);
        await sleep(3150);
        await s.recover();
        const next = await s.trips.get(t.rideId);
        assert.equal(next.generation, 2);
        assert.notEqual(next.driverId, t.driverId);
        await assert.rejects(s.respondToOffer({ ...t, accepted: true }), {
          status: 409,
        });
      },
      { leaseMs: 3000 },
    ),
  );
  liveCase(
    "cancels before a late acceptance and releases only the matching owner",
    () =>
      exercise(async (s) => {
        const t = await book(s);
        await s.command(t.rideId, "cancel", t, "stop");
        const next = await book(s, "Sami");
        assert.equal(next.driverId, t.driverId);
        await assert.rejects(s.respondToOffer({ ...t, accepted: true }), {
          status: 409,
        });
        await s.command(t.rideId, "cancel", t, "stop");
        assert.equal((await s.inspect(next.rideId)).owner, next.offerId);
      }),
  );
  liveCase(
    "restores supply after the trip and rejects an impossible jump",
    () =>
      exercise(async (s) => {
        const t = await book(s);
        const a = await s.respondToOffer({ ...t, accepted: true });
        await s.tick();
        const live = async () =>
          JSON.parse(await s.redis.get(s.match.key("live", t.driverId)));
        assert.equal((await live()).status, "busy");
        assert.equal(
          (await s.fleet.beat(t.driverId, false, true)).decision,
          "jump",
        );
        const started = await s.command(t.rideId, "start", a, "start");
        await s.command(t.rideId, "complete", started, "end");
        await s.tick();
        assert.equal((await live()).status, "available");
      }),
  );
  liveCase("streams committed changes after the browser cursor", () =>
    exercise(async (s) => {
      const t = await book(s);
      const server = createApp(s).listen(0, "127.0.0.1");
      await once(server, "listening");
      try {
        const url =
          "http://127.0.0.1:" +
          server.address().port +
          "/rides/" +
          t.rideId +
          "/events";
        const res = await fetch(url, {
          headers: { "Last-Event-ID": "1" },
          signal: AbortSignal.timeout(5000),
        });
        const reader = res.body.getReader();
        let text = "";
        while (!text.includes("OFFERED")) {
          const x = await reader.read();
          if (x.done) break;
          text += new TextDecoder().decode(x.value);
        }
        assert.match(text, /id: 2/);
        assert.doesNotMatch(text, /id: 1\n/);
        await reader.cancel();
        const onceResponse = await fetch(url + "?once=1", {
          headers: { "Last-Event-ID": "1" },
          signal: AbortSignal.timeout(5000),
        });
        assert.deepEqual((await onceResponse.text()).match(/^id: .+$/gm), [
          "id: 2",
        ]);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }),
  );
});
describe("Killed process and durable recovery", { timeout: 200000 }, () => {
  for (const stage of [
    "accepted",
    "committed",
    "consumed",
    "loss",
    "uncertain",
  ])
    liveCase(stage, async () => {
      await incident(stage);
    });
});

describe("Pressure and trace boundaries", limits, () => {
  it("rejects overflow and admits the next request after release", async () => {
    let open,
      full,
      entered = 0;
    const held = new Promise((resolve) => (open = resolve));
    const saturated = new Promise((resolve) => (full = resolve));
    const app = createApp({
      async requestRide() {
        if (++entered === 16) full();
        await held;
        return { state: "REQUESTED" };
      },
    });
    function submit() {
      const req = new IncomingMessage(new Socket());
      Object.assign(req, {
        method: "POST",
        url: "/rides/request",
        headers: { "content-type": "application/json", "content-length": "2" },
      });
      const res = new ServerResponse(req);
      const response = new Promise(
        (resolve) => (res.end = () => resolve(res.statusCode)),
      );
      app(req, res);
      req.push("{}");
      req.push(null);
      return response;
    }
    const active = Array.from({ length: 16 }, submit);
    await saturated;
    const overflow = await submit();
    assert.equal(overflow, 429);
    assert.equal(entered, 16);
    open();
    const released = await Promise.all(active);
    assert.ok(released.every((code) => code === 200));
    const retry = await submit();
    assert.equal(retry, 200);
    console.log({
      held: active.length,
      overflow,
      drained: released.length,
      retry,
    });
  });
  it("stops writing to a slow reader and replays from the client cursor", async () => {
    const { stream } = await import("./server.js");
    const events = [{ version: 1 }, { version: 2 }, { version: 3 }];
    let writes = 0,
      closed = false;
    const clients = new Set();
    let close;
    const res = {
      set() {},
      flushHeaders() {},
      on(_, fn) {
        close = fn;
      },
      write() {
        writes++;
        return false;
      },
      end() {
        closed = true;
        close();
      },
    };
    await stream(
      { trips: { get: async () => ({}), history: async () => events } },
      { params: { rideId: "demo" }, get: () => "1" },
      res,
      clients,
    );
    assert.equal(writes, 1);
    assert.ok(closed);
    assert.equal(clients.size, 0);
    assert.deepEqual(replay(events, 1), events.slice(1));
  });
  it("bounds diagnostics independently for each ride", () => {
    const app = new DispatchOrchestrator(null, {}, randomUUID());
    for (let i = 0; i < 70; i++) app.mark("ride", "route", { i });
    assert.equal(app.timeline.get("ride").length, 64);
    assert.equal(app.timeline.get("ride")[0].i, 6);
    for (let i = 0; i < 500; i++) app.mark(String(i), "lookup");
    assert.equal(app.timeline.size, 500);
    assert.equal(app.timeline.has("ride"), false);
  });
});
describe("Orderly shutdown", { timeout: 70000 }, () => {
  liveCase("drains an active completion and retains pending work", async () => {
    const { graceful } = await import("./incident.js");
    await graceful();
  });
});
