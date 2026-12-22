import { order } from "./ranking.js";
import { randomUUID } from "node:crypto";
import { check, identifier } from "./spatial.js";
import { snap } from "./cityRoadGraph.js";

export function fail(status, message) {
  throw Object.assign(Error(message), { status });
}
export const parse = (raw) => raw && JSON.parse(raw);
export async function clock(redis) {
  const [s, us] = await redis.time();
  return Number(s) * 1000 + Math.floor(Number(us) / 1000);
}
export const timeLua = `
local t=redis.call('TIME')
local now=t[1]*1000+math.floor(t[2]/1000)
`;
const admitLua =
  timeLua +
  `
local prior=redis.call('GET',KEYS[1])
if prior then return prior end
local raw=redis.call('GET',KEYS[2])
if not raw then return false end
local q=cjson.decode(raw)
if q.expiresAt<=now or q.scope~=ARGV[1] then return false end
local r=cjson.decode(ARGV[2])
r.expiresAt=q.expiresAt
r.amountMinor=q.amountMinor
r.currency=q.currency
r.deadline=now+tonumber(ARGV[3])
local data=cjson.encode(r)
-- Only a durable admission can enter dispatch.
redis.call('SET',KEYS[3],data,'EX',120)
redis.call('SET',KEYS[1],r.rideId,'EX',120)
return r.rideId`;

export const finishLua =
  timeLua +
  `
if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end
local r=cjson.decode(ARGV[1])
if r.state~='SEARCHING' then return 0 end
r.state='UNMATCHED'
r.reason=now>=r.deadline and 'deadline' or ARGV[2]
redis.call('ZREM',KEYS[3],r.rideId)
redis.call('SET',KEYS[1],cjson.encode(r),'EX',86400)
redis.call('EXPIRE',KEYS[2],86400)
return 1`;

export class DispatchStore {
  constructor(redis, prefix, locations, eta, pricing, options = {}) {
    Object.assign(this, {
      redis,
      prefix,
      locations,
      eta,
      pricing,
      leaseMs: 15000,
      deadlineMs: 45000,
      ...options,
    });
    this.due = prefix + "due";
  }
  key(type, id) {
    return this.prefix + type + ":" + id;
  }
  async read(id) {
    const raw = await this.redis.get(this.key("ride", identifier(id)));
    if (!raw) fail(404, "Unknown ride");
    return raw;
  }
  async view(id) {
    const r = parse(await this.read(id));
    const { retry, scope, ...data } = r;
    if (r.state === "OFFERED" && r.untilMs <= (await clock(this.redis)))
      data.state = "EXPIRED";
    return data;
  }
  async admit(input) {
    const {
      riderId,
      quoteId,
      pickup,
      destination,
      idempotencyKey,
      mode = "lua",
    } = input;
    [riderId, quoteId, idempotencyKey].forEach(identifier);
    check(pickup && ["lua", "watch"].includes(mode));
    snap(pickup);
    const { city, lat, lon } = pickup;
    const scope = JSON.stringify([riderId, city, lat, lon, destination]);
    const retry = this.key("request", riderId + ":" + idempotencyKey);
    let id = await this.redis.get(retry);
    if (!id) {
      const ride = {
        rideId: randomUUID(),
        riderId,
        quoteId,
        pickup: { city, lat, lon },
        destination,
        scope,
        retry,
        mode,
        state: "SEARCHING",
        generation: 0,
        attempted: {},
      };
      try {
        await this.pricing.verify(input);
        id = await this.redis.eval(
          admitLua,
          4,
          retry,
          this.pricing.key + "quote:" + quoteId,
          this.key("ride", ride.rideId),
          this.due,
          scope,
          JSON.stringify(ride),
          this.deadlineMs,
        );
      } catch (err) {
        id = await this.redis.get(retry);
        if (!id) throw err;
      }
      if (!id) fail(409, "Quote expired");
    }
    const saved = parse(await this.read(id));
    if (saved.scope !== scope || saved.quoteId !== quoteId)
      fail(409, "Request key reused");
    return saved;
  }
  async dispatch(id, timings = {}, mark = () => {}) {
    for (let round = 0; round < 3; round++) {
      const raw = await this.read(id),
        r = parse(raw);
      if (r.state !== "SEARCHING") return this.view(id);
      if (r.generation >= 3 || (await clock(this.redis)) >= r.deadline) {
        await this.finish(raw, "attempt_limit");
        break;
      }
      const began = performance.now();
      const drivers = (
        await this.locations.findNearbyDrivers({
          ...r.pickup,
          radiusKm: 2,
          limit: 20,
        })
      ).filter((p) => !Object.hasOwn(r.attempted, p.driverId));
      const routed = performance.now();
      timings.lookupMs = routed - began;
      mark("lookup", {
        ms: timings.lookupMs,
        candidates: drivers.length,
        round: round + 1,
      });
      const { results } = await this.eta.estimateBatchEtas({
        origin: r.pickup,
        drivers,
      });
      timings.routingMs = performance.now() - routed;
      mark("routing", { ms: timings.routingMs, round: round + 1 });
      if (results.some((x) => x.reason === "traffic_unavailable"))
        fail(503, "Traffic unavailable");
      const ranked = order(results);
      const client =
        r.mode === "watch"
          ? this.redis.duplicate({ retryStrategy: () => null })
          : null;
      let refresh = false;
      try {
        for (const row of ranked) {
          const p = {
            ...drivers.find((d) => d.driverId === row.driverId),
            ...row,
          };
          const job = this.proposal(raw, p, await clock(this.redis));
          const started = performance.now();
          const { result } = await this.reserve(job, client);
          if (result === "won")
            mark("reserved", {
              ms: performance.now() - started,
              offerId: job.next.offerId,
              generation: job.next.generation,
            });
          if (result === "won" || result === "changed") return this.view(id);
          if (result !== "busy") refresh = true;
        }
      } finally {
        client?.disconnect();
      }
      if (!refresh) {
        await this.finish(
          raw,
          drivers.length && !ranked.length ? "no_route" : "no_supply",
        );
        break;
      }
    }
    return this.view(id);
  }
  async finish(raw, reason) {
    const r = parse(raw);
    await this.redis.eval(
      finishLua,
      3,
      this.key("ride", r.rideId),
      r.retry,
      this.due,
      raw,
      reason,
    );
  }
  proposal(raw, p, now) {
    const r = parse(raw),
      id = p.driverId,
      offerId = randomUUID();
    const next = {
      ...r,
      state: "OFFERED",
      driverId: id,
      sessionId: p.sessionId,
      offerId,
      generation: r.generation + 1,
      untilMs: Math.min(now + this.leaseMs, r.deadline),
      attempted: { ...r.attempted, [id]: true },
      etaSeconds: p.etaSeconds,
      degraded: !!p.degraded,
    };
    const keys = [
      this.key("ride", r.rideId),
      this.key("live", id),
      this.key("owner", id),
      this.key("offer", offerId),
      this.due,
    ];
    return { raw, p, next, keys };
  }
  // An isolated connection holds WATCH state until EXEC or UNWATCH.
  async watchClaim(client, job) {
    const { raw, p, next, keys } = job;
    const [ride, live, owner, offer, due] = keys;
    const guard = offer + ":guard";
    await client.set(guard, "1", "PXAT", next.untilMs);
    try {
      for (let aborts = 0; aborts <= 3; aborts++) {
        await client.watch(ride, live, owner, guard);
        const [saved, row, taken, open] = await client.mget(
          ride,
          live,
          owner,
          guard,
        );
        if (saved !== raw || !open) return { result: "changed", aborts };
        if (taken) return { result: "busy", aborts };
        if (!eligible(parse(row), p, next))
          return { result: "refresh", aborts };
        const tx = client
          .multi()
          .set(owner, next.offerId, "PXAT", next.untilMs)
          .set(ride, JSON.stringify(next))
          .set(offer, next.rideId, "EX", 86460)
          .zadd(due, next.untilMs, next.rideId);
        const result = await tx.exec();
        if (!result) continue;
        for (const [error] of result) if (error) throw error;
        return { result: "won", aborts };
      }
      return { result: "retry", aborts: 4 };
    } finally {
      await client.unwatch();
    }
  }
}
export function eligible(live, p, r) {
  return (
    !!live &&
    live.status === "available" &&
    live.city === r.pickup.city &&
    live.sessionId === p.sessionId &&
    live.driverId === p.driverId &&
    live.lat === p.lat &&
    live.lon === p.lon
  );
}
