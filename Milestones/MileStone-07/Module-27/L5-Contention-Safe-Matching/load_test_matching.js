import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import { connect, clearOwned } from "./redisClient.js";
import { MatchingService, claim } from "./MatchingService.js";
import { bounded, check } from "./spatial.js";
import { driver } from "./trafficFeed.js";
import { station } from "./pricingStore.js";
import { clock, eligible, parse } from "./dispatchStore.js";
import { compare, fairness } from "./ranking.js";

export function summarize(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const at = p => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(3));
  return { p50: at(.5), p95: at(.95), p99: at(.99) };
}

export function control(n) {
  // Every reader finishes before the first writer runs.
  let owner = null;
  const views = Array.from({ length: n }, () => owner);
  let claims = 0;
  for (const [i, view] of views.entries()) if (!view) { owner = "ride" + i; claims++; }
  return { claims, stored: Number(owner !== null) };
}

// Deliberately wrong. Only isolated benchmark keys reach this function.
async function unsafe(redis, job) {
  const { keys: [ride, live, owner, offer, due], raw, p, next } = job;
  const [saved, row, taken] = await redis.mget(ride, live, owner);
  if (taken || saved !== raw || !eligible(parse(row), p, next)) return { result: "busy", aborts: 0 };
  await redis.set(owner, next.offerId, "PXAT", next.untilMs);
  await redis.set(ride, JSON.stringify(next));
  await redis.set(offer, next.rideId, "EX", 86460);
  await redis.zadd(due, next.untilMs, next.rideId);
  return { result: "won", aborts: 0 };
}

export async function runTrack(redis, pool, mode, n, width) {
  check(["unsafe", "watch", "lua"].includes(mode) && Number.isInteger(n) && n > 0 && n <= 250 &&
    Number.isInteger(width) && width >= 1 && width <= n);
  const prefix = "loc27:" + randomUUID() + ":";
  const service = new MatchingService(redis, prefix);
  try {
    const now = await clock(redis);
    const cars = Array.from({ length: width }, (_, i) => ({ ...driver("car" + i, "B", now), etaSeconds: 180 }));
    const jobs = Array.from({ length: n }, (_, i) => {
      const r = {
        rideId: "ride" + i, retry: prefix + "retry:" + i, state: "SEARCHING", generation: 0,
        attempted: {}, pickup: station, deadline: now + 45000
      };
      return service.proposal(JSON.stringify(r), cars[i % width], now);
    });
    await bounded(cars, 8, p => redis.set(service.key("live", p.driverId), JSON.stringify(p), "PXAT", p.expiresAt));
    await bounded(jobs, 8, j => redis.set(j.keys[0], j.raw));
    const start = performance.now();
    let cursor = 0;
    const rows = [];
    await Promise.all(pool.map(async client => {
      while (cursor < n) {
        const j = jobs[cursor++], t = performance.now();
        const result = mode === "unsafe" ? await unsafe(client, j) :
          mode === "watch" ? await service.reserve(j, client) :
            {
              result: await client.eval(claim, 5, ...j.keys,
                j.raw, JSON.stringify(j.next), j.p.lat, j.p.lon), aborts: 0
            };
        const end = performance.now();
        rows.push({ ...result, job: j, ms: end - t, queuedMs: end - start });
      }
    }));
    const elapsed = performance.now() - start;
    const winners = rows.filter(x => x.result === "won");
    const unique = new Set(winners.map(x => x.job.next.driverId)).size;
    const assignments = [];
    await bounded(winners, 8, async ({ job }) => {
      const { offerId, driverId } = job.next;
      try {
        const result = await service.respondToOffer({ offerId, driverId, accepted: true });
        if (result.state === "ASSIGNED") assignments.push(result);
      } catch (e) {
        if (mode !== "unsafe" || e.status !== 503) throw e;
      }
    });
    const assigned = new Set(assignments.map(x => x.driverId)).size;
    const rides = new Set(assignments.map(x => x.rideId)).size;
    const owners = await bounded(cars, 8, p => redis.get(service.key("owner", p.driverId)));
    const inconsistent = assignments.filter(x => !owners.includes(x.offerId)).length;
    const errors = rows.filter(x => !["won", "busy"].includes(x.result)).length;
    const data = {
      mode, n, width, workers: Math.min(n, pool.length), wins: winners.length, distinct: unique,
      conflicts: rows.filter(x => x.result === "busy").length, aborts: rows.reduce((a, r) => a + r.aborts, 0),
      retries: rows.reduce((a, r) => a + Math.min(r.aborts, 3), 0), errors,
      duplicateOffers: winners.length - unique, assigned: assignments.length,
      doubleAssignments: assignments.length - Math.min(assigned, rides), inconsistent,
      opsPerSecond: Math.round(n * 1000 / elapsed), serviceMs: summarize(rows.map(x => x.ms)),
      includingQueueMs: summarize(rows.map(x => x.queuedMs))
    };
    if (errors || inconsistent || assigned !== width || data.doubleAssignments ||
      mode !== "unsafe" && data.duplicateOffers) throw Error(JSON.stringify(data));
    return data;
  } finally { await clearOwned(redis, prefix); }
}
async function worker(mode) {
  const redis = connect(), pool = [];
  try {
    for (let i = 0; i < Math.min(16, Number(process.env.MATCH_WORKERS ?? 16)); i++)
      pool.push(redis.duplicate({ retryStrategy: () => null }));
    check(pool.length > 0);
    await Promise.all(pool.map(c => c.ping()));
    await runTrack(redis, pool, mode, pool.length, 1);
    for (const n of [1, 10, 50, 100, 250]) {
      for (const width of new Set([1, Math.min(n, 10)]))
        console.log(JSON.stringify(await runTrack(redis, pool, mode, n, width)));
    }
  } finally { for (const c of [...pool, redis]) c.disconnect(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2]) await worker(process.argv[2]);
  else {
    console.log(JSON.stringify({ control: control(100), ...compare(), fairness: fairness() }));
    if (!process.env.REDIS_URL) throw Error("Set REDIS_URL for all three live tracks");
    for (const mode of ["unsafe", "watch", "lua"]) await new Promise((resolve, reject) => {
      const child = fork(new URL(import.meta.url), [mode], { timeout: 180000 });
      child.once("error", reject);
      child.once("exit", code => code === 0 ? resolve() : reject(Error(mode + " failed")));
    });
  }
}
