import { randomUUID } from "node:crypto";
import { cell, check, identifier } from "./spatial.js";

export const WINDOW = 60000,
  FRESH = 15000,
  TICK = 5000;
export const station = { city: "dhaka", lat: 23.7321, lon: 90.4263 };
export const centers = ["0_-1", "0_0"];
export function validate(city, id) {
  check(city === "dhaka" && centers.includes(id), "Outside station district");
}
export function ring(id) {
  const [y, x] = id.split("_").map(Number),
    rows = [];
  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++) {
      rows.push({
        cellId: y + i + "_" + (x + j),
        weight: 0.5 ** (Math.abs(i) + Math.abs(j)),
      });
    }
  return rows;
}
const district = [
  ...new Set(centers.flatMap((id) => ring(id).map((r) => r.cellId))),
];

export function fallback(reason) {
  return { status: "degraded", reason, multiplier: 1, available: null };
}
export function inspect(raw, now) {
  if (!raw) return fallback("missing_snapshot");
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return fallback("invalid_snapshot");
  }
  if (
    !data ||
    !Number.isSafeInteger(data.observedAt) ||
    data.observedAt > now ||
    !Number.isSafeInteger(data.generation) ||
    data.generation < 1 ||
    !centers.every((id) => {
      const p = data.cells?.[id];
      return (
        Number.isFinite(p?.multiplier) &&
        p.multiplier >= 1 &&
        p.multiplier <= 3 &&
        typeof p.available === "boolean"
      );
    })
  )
    return fallback("invalid_snapshot");
  if (now - data.observedAt >= FRESH) return fallback("stale_snapshot");
  return data;
}
export function advance(history = [], sample, now, windowMs = WINDOW) {
  const samples = history.filter((s) => s.at > now - windowMs);
  samples.push({ at: now, count: sample });
  return {
    samples,
    mean: samples.reduce((sum, s) => sum + s.count, 0) / samples.length,
  };
}

// Compare the exact previous generation before publishing both cells together.
const publish = `
if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'PX', 120000)
return 1`;

export class PricingStore {
  constructor(
    redis,
    locations,
    prefix,
    { reader = redis, now = Date.now, policy = {} } = {},
  ) {
    this.redis = redis;
    this.locations = locations;
    this.key = prefix + "pricing:dhaka:";
    this.reader = reader;
    this.now = now;
    this.policy = policy;
  }
  async insert(cellId, requestId, timestampMs, cutoff) {
    const result = await this.redis.eval(
      `
      local old = redis.call("GET",KEYS[1])
      if old then
        if old ~= ARGV[1] then return "conflict" end
        return "duplicate"
      end
      redis.call("ZREMRANGEBYSCORE",KEYS[2],"-inf",ARGV[4])
      redis.call("ZADD",KEYS[2],"NX",ARGV[2],ARGV[3])
      redis.call("PEXPIRE",KEYS[2],120000)
      redis.call("SET",KEYS[1],ARGV[1],"PX",120000)
      return "accepted"`,
      2,
      this.key + "seen:" + requestId,
      this.key + "requests:" + cellId,
      cellId,
      timestampMs,
      requestId,
      cutoff,
    );
    return result;
  }
  async tick() {
    if (this.running) return false;
    if (this.lastTick !== undefined && this.now() - this.lastTick < TICK)
      return false;
    this.running = true;
    try {
      return await this.collect();
    } finally {
      this.running = false;
    }
  }
  async collect() {
    const now = this.now(),
      key = this.key + "snapshot",
      raw = await this.redis.get(key);
    const prior = inspect(raw, now);
    if (prior.cells && now - prior.observedAt < TICK) return false;
    const supply = await Promise.all(
      district.map((cellId) =>
        this.locations.getCellSupply({ city: "dhaka", cellId }),
      ),
    );
    const pipeline = this.redis.pipeline();
    for (const id of district)
      pipeline.zcount(this.key + "requests:" + id, "(" + (now - WINDOW), now);
    const counts = await pipeline.exec();
    const history = {},
      inputs = {};
    for (const [i, id] of district.entries()) {
      const s = supply[i],
        [error, demand] = counts[i];
      if (error) throw error;
      if (
        s?.city !== "dhaka" ||
        s.cellId !== id ||
        !Number.isSafeInteger(s.count) ||
        s.count < 0 ||
        !Number.isSafeInteger(s.observedAt) ||
        s.observedAt < now ||
        s.observedAt > this.now() ||
        !Number.isSafeInteger(demand) ||
        demand < 0
      )
        throw Error("Incomplete observation");
      const { samples, mean } = advance(prior.history?.[id], s.count, now);
      history[id] = samples;
      inputs[id] = {
        mean,
        demand,
        current: s.count,
        samples: samples.length,
        warmup: samples.length < WINDOW / TICK,
      };
    }
    const cells = {};
    for (const id of centers) {
      const rows = ring(id).map((r) => ({ ...r, ...inputs[r.cellId] }));
      cells[id] = {
        ...this.calculate(rows, prior.cells?.[id].multiplier),
        rows,
      };
    }
    if (this.now() - now >= FRESH) return false;
    const next = {
      generation: (prior.generation ?? 0) + 1,
      observedAt: now,
      history,
      cells,
    };
    const written = Boolean(
      await this.redis.eval(publish, 1, key, raw ?? "", JSON.stringify(next)),
    );
    if (written) this.lastTick = now;
    return written;
  }
  async snapshot() {
    try {
      return inspect(await this.reader.get(this.key + "snapshot"), this.now());
    } catch {
      return fallback("read_failed");
    }
  }
  async heatmap() {
    const { history, ...data } = await this.snapshot();
    return data;
  }
  async getSurgeMultiplier(point) {
    const city = point.city,
      cellId = cell(point);
    validate(city, cellId);
    const data = await this.snapshot();
    if (!data.cells) return { city, cellId, ...data };
    const { available, multiplier } = data.cells[cellId];
    return {
      city,
      cellId,
      status: available ? "ready" : "unavailable",
      available,
      multiplier: Math.round(multiplier * 100) / 100,
      generation: data.generation,
      observedAt: data.observedAt,
    };
  }
  async issue({ riderId, pickup, destination, requestId }) {
    identifier(riderId);
    identifier(requestId);
    check(
      pickup && destination === "market",
      "Expected a pickup and market destination",
    );
    const { city, lat, lon } = pickup;
    validate(city, cell(pickup));
    const scope = JSON.stringify([riderId, city, lat, lon, destination]);
    const key = this.key + "issue:" + riderId + ":" + requestId;
    const replay = (raw) => {
      const quote = JSON.parse(raw);
      check(quote.scope === scope, "Request reused for another trip");
      check(quote.expiresAt > this.now(), "Quote expired, request a new price");
      return quote;
    };
    const saved = await this.redis.get(key);
    if (saved) return replay(saved);
    const p = await this.getSurgeMultiplier(pickup);
    if (!p.available) return p;
    const quote = {
      quoteId: randomUUID(),
      scope,
      riderId,
      pickup: { city, lat, lon },
      destination,
      currency: "BDT",
      amountMinor: Math.round(20000 * p.multiplier),
      multiplier: p.multiplier,
      expiresAt: this.now() + 60000,
    };
    const result = await this.redis.eval(
      `
    local old=redis.call("GET",KEYS[1])
    if old then return old end
    redis.call("SET",KEYS[1],ARGV[1],"PX",120000)
    redis.call("SET",KEYS[2],ARGV[1],"PX",60000)
    return ARGV[1]`,
      2,
      key,
      this.key + "quote:" + quote.quoteId,
      JSON.stringify(quote),
    );
    return replay(result);
  }
  async verify({ quoteId, riderId, pickup, destination }) {
    identifier(quoteId);
    identifier(riderId);
    const raw = await this.redis.get(this.key + "quote:" + quoteId);
    const q = raw && JSON.parse(raw);
    check(q && q.expiresAt > this.now(), "Quote expired or unknown");
    check(
      pickup &&
        q.scope ===
          JSON.stringify([
            riderId,
            pickup.city,
            pickup.lat,
            pickup.lon,
            destination,
          ]),
      "Quote scope changed",
    );
    return q;
  }
}
