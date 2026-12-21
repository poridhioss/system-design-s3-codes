import { randomUUID } from "node:crypto";
import { LocationService } from "./LocationService.js";
import { nodes, origin, point, roads } from "./cityRoadGraph.js";
import { Matcher } from "./mapMatcher.js";
import { check } from "./spatial.js";

const update = `
local v=redis.call('HGET',KEYS[1],'version')
if not v then return 'missing' end
local old=redis.call('HGET',KEYS[1],ARGV[1])
if old then
 local a,b=cjson.decode(old),cjson.decode(ARGV[2])
 if a.timestampMs>b.timestampMs then return 'older' end
 if a.timestampMs==b.timestampMs then
  if old==ARGV[2] then return 'duplicate' end
  return 'conflict'
 end
end
redis.call('HSET',KEYS[1],ARGV[1],ARGV[2])
redis.call('HINCRBY',KEYS[1],'version',1)
return 'accepted'`;
const publish = `
if redis.call('HGET',KEYS[1],'version')~=ARGV[1] then return 0 end
for i=2,#KEYS do redis.call('SET',KEYS[i],ARGV[i+1],'PX',ARGV[2]) end
return 1`;

export class TrafficStore {
  constructor(redis, prefix) {
    this.redis = redis;
    this.key = prefix + "dhaka:v1";
  }
  async init() {
    await this.redis.hsetnx(this.key, "version", "0");
  }
  async write(field, row) {
    const result = await this.redis.eval(
      update,
      1,
      this.key,
      field,
      JSON.stringify(row),
    );
    if (result === "missing") throw Error("Missing traffic state");
    return result;
  }
  async snapshot() {
    const { version, ...values } = await this.redis.hgetall(this.key);
    if (!version) throw Error("Missing traffic state");
    return {
      version,
      values: Object.fromEntries(
        Object.entries(values).map(([k, v]) => [k, JSON.parse(v)]),
      ),
    };
  }
  async get(keys) {
    return (await this.redis.mget(...keys)).map((v) => v && JSON.parse(v));
  }
  async save(version, entries, ttl) {
    return this.redis.eval(
      publish,
      1 + entries.length,
      this.key,
      ...entries.map((e) => e[0]),
      version,
      ttl,
      ...entries.map((e) => JSON.stringify(e[1])),
    );
  }
}
export function weights(snapshot, now) {
  const speed = {},
    closed = new Set(),
    stale = new Set(),
    observed = {};
  let until = now + 30000;
  for (const [key, row] of Object.entries(snapshot.values)) {
    if (key.startsWith("closed:")) {
      if (row.closed) closed.add(key.slice(7));
    } else if (row.timestampMs + 30000 > now) {
      speed[key] = row.speedKmh;
      observed[key] = row.timestampMs;
      until = Math.min(until, row.timestampMs + 30000);
    } else stale.add(key);
  }
  return {
    speed,
    closed,
    stale,
    observed,
    until,
    version: snapshot.version,
    phase: Object.keys(speed).sort().join(","),
  };
}
export function driver(driverId, node, now = Date.now()) {
  return {
    ...nodes[node],
    driverId,
    sessionId: "ride" + driverId,
    status: "available",
    speedKmh: 20,
    seq: 1,
    timestampMs: now,
    expiresAt: now + 12000,
  };
}
export function fleet(now) {
  const ids = ["A", "D", "F", "B", "P", "Q"];
  return Array.from({ length: 60 }, (_, i) =>
    driver(
      i < 6 ? ids[i] : "car" + i,
      i < 6 ? ids[i] : ["A", "D", "F", "P"][i % 4],
      now,
    ),
  );
}
// Each scenario owns a separate location namespace. Reset only demo identities.
export class Feed {
  constructor(redis, prefix, eta) {
    this.locations = new LocationService(redis, prefix);
    this.eta = eta;
  }
  async nearby(limit = 10, expanded = false) {
    const now = Date.now(),
      sessionId = randomUUID();
    const rows = expanded
      ? fleet(now)
      : [
          driver("A", "A", now),
          driver("B", "B", now),
          {
            ...driver("C", "S", now),
            ...point(200, 0),
            timestampMs: now - 40000,
          },
        ];
    for (const p of rows) {
      await this.locations.open(p.driverId, sessionId, p.city);
      const r = await this.locations.ingestHeartbeat({ ...p, sessionId });
      check(
        r.decision === (p.driverId === "C" ? "expired" : "accepted"),
        "Scenario changed",
      );
    }
    return this.locations.findNearbyDrivers({ ...origin, radiusKm: 1, limit });
  }
  async sample() {
    const matcher = new Matcher(),
      sessionId = randomUUID();
    let result;
    for (const [i, speed] of [8, 10, 40].entries()) {
      const id = "probe" + i;
      await this.locations.open(id, sessionId, "dhaka");
      const now = Date.now();
      for (const seq of [1, 2]) {
        const p = {
          ...driver(id, "J", now),
          ...point(300 - (((seq - 1) * speed) / 3.6) * 4, 0),
          seq,
          status: "busy",
          sessionId,
          speedKmh: speed,
          timestampMs: now - (2 - seq) * 4000,
        };
        const ack = await this.locations.ingestHeartbeat(p);
        check(ack.decision === "accepted", "Observation rejected");
        const row = matcher.observe(p, Date.now());
        if (row)
          result = {
            ...row,
            decision: await this.eta.updateSegmentTraffic(row),
          };
      }
    }
    return result;
  }
}
