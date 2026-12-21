import {
  identifier,
  cell,
  route,
  owners,
  coverage,
  bounded,
  check,
} from "./spatial.js";
export function normalize(input) {
  check(input && typeof input === "object");
  const {
    driverId,
    city,
    sessionId,
    lat,
    lon,
    speedKmh,
    status,
    timestampMs,
    seq,
  } = input;
  identifier(driverId);
  identifier(sessionId);
  check(
    Number.isSafeInteger(seq) && seq > 0 && Number.isSafeInteger(timestampMs),
    "Invalid sequence or time",
  );
  check(
    Number.isFinite(speedKmh) && speedKmh >= 0 && speedKmh <= 300,
    "Invalid speed",
  );
  check(["available", "busy", "offline"].includes(status), "Invalid status");
  return {
    driverId,
    city,
    sessionId,
    lat,
    lon,
    speedKmh,
    status,
    timestampMs,
    seq,
    cellId: cell(input),
  };
}
export function decide(old, p, now, lease) {
  if (!old || old.sessionId !== p.sessionId || old.city !== p.city)
    return "session";
  if (p.seq === old.seq)
    return JSON.stringify(p) === old.payload ? "duplicate" : "conflict";
  if (p.seq < old.seq || p.timestampMs < old.timestampMs) return "older";
  if (p.timestampMs > now + 2000) return "future";
  if (p.timestampMs + lease <= now) return "expired";
  return "accepted";
}
export class LocationStore {
  constructor(
    redis,
    prefix,
    { layout = "cell", lease = 12000, writer, now = Date.now } = {},
  ) {
    check(Number.isInteger(lease) && lease >= 1000 && lease <= 3600000);
    check(["city", "cell", "split"].includes(layout));
    Object.assign(this, { redis, prefix, layout, lease, writer, now });
  }
  key(type, id = "") {
    return this.prefix + type + ":" + id;
  }
  async read(id) {
    const raw = await this.redis.get(this.key("session", id));
    return raw ? JSON.parse(raw) : null;
  }
  async open(driverId, sessionId, city) {
    identifier(driverId);
    identifier(sessionId);
    owners(city, "0_0", this.layout);
    const old = await this.read(driverId);
    if (old?.sessionId === sessionId) {
      check(old.city === city);
      return;
    }
    const result = await this.commit(
      old,
      { driverId, sessionId, city, seq: 0, timestampMs: 0 },
      null,
    );
    check(result === "accepted", "Session changed, try again");
  }
  async commit(old, next, p) {
    const id = next.driverId;
    return this.redis.applyLocation(
      this.key("session", id),
      this.key("live", id),
      this.key("geo", old?.owner),
      this.key("geo", next.owner),
      this.key("expiry"),
      old ? JSON.stringify(old) : "",
      id,
      p ? "update" : "open",
      JSON.stringify(next),
      JSON.stringify(p),
      p?.expiresAt ?? 0,
      p?.lon ?? 0,
      p?.lat ?? 0,
    );
  }
  async due() {
    const pairs = await this.redis.zrangebyscore(
      this.key("expiry"),
      "-inf",
      this.now(),
      "WITHSCORES",
      "LIMIT",
      0,
      64,
    );
    const jobs = [];
    for (let i = 0; i < pairs.length; i += 2)
      jobs.push({ id: pairs[i], score: pairs[i + 1] });
    return bounded(jobs, 8, async (job) => ({
      ...job,
      old: await this.read(job.id),
    }));
  }
  async clean(jobs = undefined) {
    const removed = await bounded(
      jobs ?? (await this.due()),
      8,
      ({ id, old, score }) =>
        this.redis.expireLocation(
          this.key("session", id),
          this.key("live", id),
          this.key("geo", old?.owner),
          this.key("expiry"),
          JSON.stringify(old),
          id,
          score,
        ),
    );
    return removed.reduce((a, b) => a + b, 0);
  }
  async eligible(city, groups) {
    const byId = new Map();
    for (const { owner, ids } of groups)
      for (const id of ids) {
        if (!byId.has(id)) byId.set(id, new Set());
        byId.get(id).add(owner);
      }
    const ids = [...byId.keys()],
      rows = [];
    for (let i = 0; i < ids.length; i += 100) {
      const values = await this.redis.mget(
        ...ids.slice(i, i + 100).map((id) => this.key("live", id)),
      );
      for (const v of values)
        if (v) {
          const p = JSON.parse(v);
          if (
            p.status === "available" &&
            p.city === city &&
            byId.get(p.driverId)?.has(p.owner)
          )
            rows.push(p);
        }
    }
    const now = this.now();
    return rows.filter((p) => p.expiresAt > now);
  }
  targets(q) {
    return [
      ...new Set(coverage(q).flatMap((id) => owners(q.city, id, this.layout))),
    ];
  }
  async search(owner, q) {
    // Allow for Redis coordinate rounding and its slightly different Earth radius.
    const ids = await this.redis.geosearch(
      this.key("geo", owner),
      "FROMLONLAT",
      q.lon,
      q.lat,
      "BYRADIUS",
      q.radiusKm * 1000 + 5,
      "m",
    );
    return { owner, ids };
  }
  async getCellSupply({ city, cellId }) {
    const groups = await bounded(
      owners(city, cellId, this.layout),
      6,
      async (owner) => ({
        owner,
        ids: await this.redis.zrange(this.key("geo", owner), 0, -1),
      }),
    );
    const rows = await this.eligible(city, groups);
    return {
      city,
      cellId,
      count: rows.filter((p) => p.cellId === cellId).length,
      observedAt: this.now(),
    };
  }
}
