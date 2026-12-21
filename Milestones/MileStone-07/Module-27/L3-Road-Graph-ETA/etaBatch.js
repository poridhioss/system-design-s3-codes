import { roads, snap } from "./cityRoadGraph.js";
import { check, distance, identifier } from "./spatial.js";
import { counters, describe, dijkstra } from "./routing.js";
import { weights } from "./trafficFeed.js";

function validate(segmentId, timestampMs, now) {
  check(
    Object.hasOwn(roads, segmentId) && typeof segmentId === "string",
    "Unknown segment",
  );
  check(
    Number.isSafeInteger(timestampMs) && timestampMs > 0 && timestampMs <= now,
    "Invalid observation time",
  );
}
export class EtaBatch {
  constructor(store, { now = Date.now, budgetMs = 80, ioMs = 500 } = {}) {
    Object.assign(this, { store, now, budgetMs, ioMs });
    this.recent = new Map();
  }
  async bounded(task) {
    let timer;
    try {
      return await Promise.race([
        task,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("Store timeout")), this.ioMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async updateSegmentTraffic({ segmentId, speedKmh, timestampMs }) {
    validate(segmentId, timestampMs, this.now());
    check(
      Number.isFinite(speedKmh) && speedKmh > 0 && speedKmh <= 90,
      "Expected speed in (0,90]",
    );
    return this.bounded(this.store.write(segmentId, { speedKmh, timestampMs }));
  }
  async closure({ segmentId, closed, timestampMs }) {
    validate(segmentId, timestampMs, this.now());
    check(typeof closed === "boolean");
    return this.bounded(
      this.store.write("closed:" + segmentId, { closed, timestampMs }),
    );
  }
  async estimateBatchEtas({
    origin,
    drivers,
    algorithm = "reverse",
    cache = true,
  }) {
    check(
      origin &&
        Array.isArray(drivers) &&
        drivers.length <= 100 &&
        typeof cache === "boolean",
    );
    check(["reverse", "astar", "dijkstra"].includes(algorithm));
    const end = snap(origin),
      now = this.now(),
      stats = counters(),
      seen = new Set();
    const candidates = drivers.map((p) => {
      check(p && p.status === "available" && p.city === origin.city);
      const driverId = identifier(p.driverId);
      check(!seen.has(driverId));
      seen.add(driverId);
      check(
        Number.isSafeInteger(p.timestampMs) &&
          p.timestampMs <= now + 2000 &&
          Number.isSafeInteger(p.expiresAt) &&
          p.expiresAt > now &&
          p.timestampMs + 12000 > now,
        "Stale driver",
      );
      return {
        driverId,
        start: snap(p),
        distanceM: Math.round(distance(p, origin)),
        expires: Math.min(p.expiresAt, p.timestampMs + 12000),
      };
    });
    const starts = [...new Set(candidates.map((c) => c.start))];
    const unavailable = (reason) => ({
      stats,
      results: candidates.map(({ driverId }) => ({
        driverId,
        reason,
        degraded: true,
        etaSeconds: null,
      })),
    });
    if (!starts.length) return { stats, results: [] };
    let raw;
    const read = performance.now();
    try {
      raw = await this.bounded(this.store.snapshot());
    } catch {
      return unavailable("traffic_unavailable");
    }
    const state = weights(raw, this.now());
    const key = (id) =>
      [this.store.key, "fastest", id, end, state.version, state.phase].join(
        ":",
      );
    const paths = new Map(),
      sources = new Map();
    let outage = false;
    if (cache) {
      try {
        const entries = await this.bounded(this.store.get(starts.map(key)));
        entries.forEach((entry, i) => {
          if (this.reusable(entry, state, this.now())) {
            paths.set(starts[i], entry.path);
            sources.set(starts[i], "cache");
          }
        });
      } catch {
        outage = true;
      }
    }
    stats.readMs = performance.now() - read;
    const missing = starts.filter((id) => !paths.has(id)),
      pending = [];
    const begin = performance.now();
    const shared =
      algorithm === "reverse" && missing.length && this.budgetMs > 0
        ? dijkstra(end, missing, state, stats, true)
        : null;
    for (const id of missing) {
      if (performance.now() - begin >= this.budgetMs) {
        const entry = cache && this.recent.get(key(id));
        if (
          this.reusable(entry, state, this.now()) &&
          this.now() - entry.created < 5000
        ) {
          paths.set(id, entry.path);
          sources.set(id, "recent");
        } else sources.set(id, "deadline");
        continue;
      }
      const path = shared
        ? shared.get(id)
        : algorithm === "astar"
          ? this.astar(id, end, state, stats)
          : dijkstra(id, [end], state, stats).get(end);
      if (!path) continue;
      paths.set(id, path);
      sources.set(id, "computed");
      if (cache)
        pending.push([
          key(id),
          {
            version: state.version,
            phase: state.phase,
            until: state.until,
            created: this.now(),
            path,
          },
        ]);
    }
    stats.cpuMs = performance.now() - begin;
    const write = performance.now();
    if (pending.length && !outage) {
      try {
        const ttl = state.until - this.now();
        if (
          ttl <= 0 ||
          !(await this.bounded(this.store.save(state.version, pending, ttl)))
        )
          return unavailable("snapshot_changed");
        for (const [k, v] of pending) {
          this.recent.set(k, v);
          if (this.recent.size > 128)
            this.recent.delete(this.recent.keys().next().value);
        }
      } catch {
        outage = true;
      }
    }
    stats.writeMs = performance.now() - write;
    const at = this.now();
    if (at >= state.until) return unavailable("snapshot_expired");
    const results = candidates.map(
      ({ driverId, start, distanceM, expires }) => {
        const path = paths.get(start),
          routeSource = sources.get(start);
        if (!path || expires <= at)
          return {
            driverId,
            distanceM,
            etaSeconds: null,
            reason: expires <= at ? "expired" : (routeSource ?? "unreachable"),
            degraded: true,
          };
        const info = describe(path, state);
        const ages = path.segments
          .filter((id) => state.observed[id])
          .map((id) => at - state.observed[id]);
        const reason =
          routeSource === "recent"
            ? "deadline"
            : outage
              ? "cache_unavailable"
              : path.segments.some((id) => state.stale.has(id))
                ? "traffic_stale"
                : null;
        return {
          driverId,
          distanceM,
          ...info,
          routeSource,
          trafficAgeMs: ages.length ? Math.max(...ages) : null,
          degraded: !!reason,
          reason,
        };
      },
    );
    results.sort(
      (a, b) =>
        (a.etaSeconds ?? Infinity) - (b.etaSeconds ?? Infinity) ||
        a.driverId.localeCompare(b.driverId),
    );
    return { version: state.version, stats, results };
  }
}
