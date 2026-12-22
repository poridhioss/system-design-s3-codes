import { EtaService } from "./EtaService.js";
import { driver } from "./trafficFeed.js";
import { station } from "./pricingStore.js";
import { order } from "./ranking.js";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { DispatchOrchestrator } from "./DispatchOrchestrator.js";
import { database, one } from "./dbClient.js";
import { connect, clearOwned } from "./redisClient.js";
import { bounded } from "./spatial.js";

async function routing() {
  const values = {},
    eta = new EtaService({ snapshot: async () => ({ version: "1", values }) });
  const samples = [];
  for (let i = 0; i < 500; i++) {
    if (i % 2) values.station = { speedKmh: 4, timestampMs: Date.now() };
    else delete values.station;
    const start = performance.now();
    const rows = order(
      (
        await eta.estimateBatchEtas({
          origin: station,
          drivers: [driver("A", "A"), driver("B", "B")],
          cache: false,
        })
      ).results,
    );
    samples.push(performance.now() - start);
    assert.equal(rows[0].driverId, i % 2 ? "A" : "B");
    assert.equal(rows[0].etaSeconds, i % 2 ? 480 : 180);
  }
  console.log(
    JSON.stringify({
      scope: "CPU routing fixture, no databases or HTTP",
      routingMs: distribution(samples),
    }),
  );
}
export function distribution(samples) {
  const a = [...samples].sort((x, y) => x - y);
  const p = (n) =>
    a.length ? Number(a[Math.ceil(n * a.length) - 1].toFixed(3)) : null;
  return { n: a.length, median: p(0.5), p95: p(0.95), p99: p(0.99) };
}
export function summarize(rows) {
  const offers = rows.filter((r) => r.offerMs != null);
  const times = (key) =>
    distribution(rows.map((r) => r[key]).filter(Number.isFinite));
  const first = times("offerMs");
  const within500 = offers.filter((r) => r.offerMs < 500).length;
  const within2000 = offers.filter((r) => r.offerMs < 2000).length;
  const fraction = (n) => (rows.length ? n / rows.length : null);
  return {
    submitted: rows.length,
    admitted: rows.filter((r) => r.admitted).length,
    offered: offers.length,
    unmatched: rows.filter((r) => r.unmatched).length,
    dropped: rows.filter((r) => r.dropped).length,
    errors: rows.filter((r) => r.error).length,
    timedOut: rows.filter((r) => r.timeout).length,
    completed: rows.filter((r) => r.completed).length,
    within500,
    within2000,
    submittedFractions: {
      within500: fraction(within500),
      within2000: fraction(within2000),
    },
    firstOfferMs: first,
    schedulingDelayMs: times("delay"),
    withSchedulingDelayMs: times("total"),
    lookupMs: times("lookupMs"),
    routingMs: times("routingMs"),
    targets: {
      medianBelow500: first.n ? within500 >= Math.ceil(first.n * 0.5) : null,
      p99Below2000: first.n ? within2000 >= Math.ceil(first.n * 0.99) : null,
    },
  };
}
export async function dispose(s) {
  await clearOwned(s.redis, s.prefix);
  for (const table of [
    "cab_instruction",
    "cab_outbox",
    "cab_event",
    "cab_trip",
  ])
    await s.db.query("DELETE FROM " + table + " WHERE run=$1", [s.run]);
}
export async function track({ model, count, width, rate }) {
  const db = await database(),
    redis = connect(),
    run = randomUUID();
  const s = new DispatchOrchestrator(db, redis, run, {
    count: Math.max(4, width * 2),
  });
  try {
    await s.init();
    let refresh;
    const tick = () =>
      (refresh ??= s.tick().finally(() => {
        refresh = null;
      }));
    const rows = Array.from({ length: count }, (_, i) => ({ i }));
    const occupied = new Set();
    let duplicates = 0,
      wrongOwners = 0;
    async function request(row, due = performance.now()) {
      const riderId = "r" + row.i;
      row.delay = performance.now() - due;
      let driver;
      try {
        await tick();
        const q = await s.quote({ riderId, requestId: "price" + row.i });
        const start = performance.now();
        const t = await s.requestRide({
          riderId,
          quoteId: q.quoteId,
          idempotencyKey: "book",
        });
        row.admitted = true;
        Object.assign(row, s.trace.get(t.rideId));
        if (t.state !== "OFFERED") {
          row.unmatched = t.state === "UNMATCHED";
          row.error = !row.unmatched;
          return;
        }
        // The committed OFFERED event is the SSE delivery queue entry.
        row.offerMs = performance.now() - start;
        row.total = row.delay + row.offerMs;
        const a = await s.respondToOffer({ ...t, accepted: true });
        driver = a.driverId;
        if (occupied.has(driver)) duplicates++;
        occupied.add(driver);
        if ((await redis.get(s.match.key("owner", driver))) !== a.offerId)
          wrongOwners++;
        const trip = await s.command(t.rideId, "start", a, "start");
        const completed = await s.command(t.rideId, "complete", trip, "finish");
        occupied.delete(driver);
        driver = null;
        row.completed = completed.state === "COMPLETED";
        await s.send();
      } catch (e) {
        row.error = true;
        row.timeout = /timeout|timed out/i.test(e.message);
        row.code = e.code ?? e.status ?? "unknown";
      } finally {
        if (driver) occupied.delete(driver);
      }
    }
    const begin = performance.now();
    if (model === "fixed") await bounded(rows, width, (row) => request(row));
    else {
      const pending = new Set();
      for (const row of rows) {
        const due = begin + (1000 * row.i) / rate;
        await sleep(Math.max(0, due - performance.now()));
        if (pending.size >= width) {
          row.dropped = true;
          continue;
        }
        const task = request(row, due).finally(() => pending.delete(task));
        pending.add(task);
      }
      await Promise.all(pending);
    }
    const elapsedMs = performance.now() - begin;
    const drain = performance.now();
    while (await s.send()) {}
    const effects = await one(
      db,
      `SELECT count(*)::int AS events,
      count(*) FILTER(WHERE delivered IS NULL)::int AS backlog,
      coalesce(max(extract(epoch from (now()-created))) FILTER(WHERE delivered IS NULL),0)::float AS oldest_seconds,
      max(extract(epoch from (delivered-created))*1000)::float AS max_delivery_ms,
      coalesce(sum(greatest(0,attempts-1)),0)::int AS retries FROM cab_outbox WHERE run=$1`,
      [run],
    );
    const { instructions } = await one(
      db,
      "SELECT count(*)::int AS instructions FROM cab_instruction WHERE run=$1",
      [run],
    );
    const audit = await db.query(
      "SELECT ride,count(*) FROM cab_instruction WHERE run=$1 GROUP BY ride HAVING count(*)>1",
      [run],
    );
    const summary = summarize(rows);
    const checks = {
      ownership: duplicates === 0 && wrongOwners === 0,
      delivery:
        audit.rowCount === 0 &&
        effects.backlog === 0 &&
        instructions === summary.completed &&
        effects.events === summary.completed,
      journeys:
        summary.errors === 0 &&
        summary.completed > 0 &&
        summary.completed === summary.offered,
      coverage:
        summary.offered + summary.unmatched + summary.dropped ===
        summary.submitted,
    };
    return {
      run,
      model,
      count,
      width,
      rate: model === "scheduled" ? rate : null,
      elapsedMs,
      ...summary,
      checks,
      duplicates,
      wrongOwners,
      effects,
      instructions,
      duplicateEffects: audit.rowCount,
      drainMs: performance.now() - drain,
      failureCodes: rows.filter((r) => r.error).map((r) => r.code),
    };
  } finally {
    try {
      await dispose(s);
    } finally {
      redis.disconnect();
      await db.end();
    }
  }
}
export function runChild(options) {
  return new Promise((resolve, reject) => {
    const child = fork(new URL(import.meta.url), [JSON.stringify(options)], {
      timeout: 120000,
    });
    let result;
    child.on("message", (r) => (result = r));
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 && result ? resolve(result) : reject(Error("Track failed")),
    );
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === "--routing") await routing();
  else if (process.send) process.send(await track(JSON.parse(process.argv[2])));
  else {
    if (!process.env.DATABASE_URL || !process.env.REDIS_URL)
      throw Error("Export DATABASE_URL and REDIS_URL");
    for (const model of ["fixed", "scheduled"]) {
      const r = await runChild({ model, count: 24, width: 4, rate: 8 });
      console.log(JSON.stringify(r, null, 2));
      if (!Object.values(r.checks).every(Boolean)) process.exitCode = 1;
    }
  }
}
