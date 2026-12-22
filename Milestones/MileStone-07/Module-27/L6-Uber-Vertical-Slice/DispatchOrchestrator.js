import { LocationService } from "./LocationService.js";
import { TrafficStore } from "./trafficFeed.js";
import { EtaService } from "./EtaService.js";
import { SurgeService } from "./SurgeService.js";
import { station } from "./pricingStore.js";
import { MatchingService } from "./MatchingService.js";
import { clock, fail } from "./dispatchStore.js";
import { TripService } from "./TripService.js";
import { Fleet } from "./fleetDriverDaemon.js";
import { reconcile } from "./recovery.js";
import { identifier, cell, check, bounded } from "./spatial.js";
import { payment, deliver } from "./outbox.js";

export class DispatchOrchestrator {
  constructor(
    db,
    redis,
    run,
    { count = 2, leaseMs = 15000, checkpoint = () => {} } = {},
  ) {
    check([3000, 15000].includes(leaseMs));
    const prefix = "loc27:" + run + ":";
    Object.assign(this, { db, redis, run, prefix, checkpoint });
    this.trips = new TripService(db, run);
    this.locations = new LocationService(redis, prefix);
    this.traffic = new TrafficStore(redis, prefix);
    this.eta = new EtaService(this.traffic);
    this.pricing = new SurgeService(redis, this.locations, prefix);
    this.match = new MatchingService(
      redis,
      prefix,
      this.locations,
      this.eta,
      this.pricing,
      { leaseMs },
    );
    this.fleet = new Fleet(this.locations, count);
    this.lanes = new Map();
    this.trace = new Map();
    this.timeline = new Map();
    this.paused = new Set();
  }
  mark(id, step, details = {}) {
    // A diagnostic ring only. Authorization and recovery always read the stores.
    const entries = this.timeline.get(id) ?? [];
    entries.push({ step, at: new Date().toISOString(), ...details });
    if (entries.length > 64) entries.shift();
    this.timeline.delete(id);
    this.timeline.set(id, entries);
    if (this.timeline.size > 500)
      this.timeline.delete(this.timeline.keys().next().value);
  }
  // A run has one coordinator. SQL locks and indexes also protect concurrent writers.
  async serial(id, fn) {
    const prev = this.lanes.get(id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.lanes.set(id, next);
    try {
      return await next;
    } finally {
      if (this.lanes.get(id) === next) this.lanes.delete(id);
    }
  }
  async init() {
    await this.traffic.init();
    // Restore committed owners before considering new dispatch work.
    for (const t of await this.trips.work(true)) {
      if (["DRIVER_ASSIGNED", "IN_PROGRESS"].includes(t.state))
        await reconcile(this, t);
    }
    await this.recover(true);
    await this.tick();
  }
  async tick() {
    await this.fleet.sync(await this.trips.work(true));
    if (!this.paused.has("pricing")) await this.pricing.tick();
  }
  async quote({ riderId, requestId }) {
    identifier(riderId);
    identifier(requestId);
    const q = await this.pricing.issue({
      riderId,
      requestId,
      pickup: station,
      destination: "market",
    });
    if (!q.quoteId) fail(503, q.reason ?? "Price unavailable");
    await this.pricing.recordDemand({
      city: station.city,
      cellId: cell(station),
      requestId: q.quoteId,
      timestampMs: Date.now(),
    });
    return q;
  }
  async requestRide({
    riderId,
    quoteId,
    idempotencyKey,
    pickup = station,
    destination = "market",
  }) {
    [riderId, quoteId, idempotencyKey].forEach(identifier);
    check(
      destination === "market" &&
        pickup?.city === station.city &&
        pickup.lat === station.lat &&
        pickup.lon === station.lon,
    );
    const started = performance.now();
    const before = await this.trips.prior(riderId, idempotencyKey);
    if (before && before.quoteId !== quoteId) fail(409, "Request key reused");
    let trip = before;
    if (!trip) {
      const candidate = await this.match.admit({
        riderId,
        quoteId,
        idempotencyKey,
        pickup,
        destination,
      });
      if (candidate.expiresAt <= (await clock(this.redis)))
        fail(409, "Quote expired");
      const verifiedAt = new Date().toISOString();
      trip = await this.trips.admit(candidate, idempotencyKey);
      this.mark(trip.rideId, "fare_verified", { at: verifiedAt, quoteId });
      this.mark(trip.rideId, "admission_returned", {
        version: trip.version,
        ms: performance.now() - started,
      });
      await this.redis.expire(candidate.retry, 86400);
    }
    if (before)
      this.mark(before.rideId, "request_replayed", { version: before.version });
    return this.serial(trip.rideId, () => this.progress(trip.rideId));
  }
  async progress(id) {
    const t = await this.trips.get(id);
    if (!["OFFERED", "REQUESTED"].includes(t.state)) {
      await reconcile(this, t);
      return t;
    }
    const m = this.match;
    let r = JSON.parse(await this.redis.get(m.key("ride", id)));
    if (t.state === "OFFERED") {
      const op = "reply:" + t.offerId;
      const action = {
        offerId: t.offerId,
        driverId: t.driverId,
        generation: t.generation,
        version: t.version,
      };
      if (
        r?.state === "CONFIRMING" &&
        r.offerId === t.offerId &&
        r.generation === t.generation &&
        r.driverId === t.driverId
      ) {
        this.mark(id, "redis_accepted", {
          generation: t.generation,
          offerId: t.offerId,
          redisMs: r.acceptedAt,
        });
        await this.checkpoint("accepted");
        let saved;
        try {
          saved = await this.trips.apply(id, op, {
            ...action,
            type: "accept",
            acceptedAt: r.acceptedAt,
          });
        } catch (error) {
          // A rejected owner must never turn into a later assignment on a retry.
          if (error.constraint !== "cab_one_driver") throw error;
          const end = await this.trips.apply(id, op, {
            ...action,
            type: "lost",
          });
          await reconcile(this, end);
          return end;
        }
        this.mark(id, "assignment_committed", {
          version: saved.version,
          generation: t.generation,
        });
        await this.checkpoint("committed");
        await reconcile(this, saved);
        return saved;
      }
      if (r?.state === "OFFERED" && r.offerId === t.offerId) {
        if ((await clock(this.redis)) < t.untilMs) return t;
        await m.resolve(t.offerId, t.driverId, "expire");
        return this.progress(id);
      }
      const type = r?.state === "SEARCHING" ? r.lastOutcome : "lost";
      await this.trips.apply(id, op, { ...action, type });
      return this.progress(id);
    }
    if (r?.state === "SEARCHING") {
      const timings = {};
      await m.dispatch(id, timings, (step, details) =>
        this.mark(id, step, details),
      );
      this.trace.set(id, timings);
      if (this.trace.size > 500)
        this.trace.delete(this.trace.keys().next().value);
      r = JSON.parse(await m.read(id));
    }
    if (r?.state === "OFFERED") {
      const { offerId, driverId, generation, untilMs, etaSeconds, degraded } =
        r;
      const saved = await this.trips.apply(id, "offer:" + offerId, {
        type: "offer",
        version: t.version,
        offerId,
        driverId,
        generation,
        untilMs,
        etaSeconds,
        degraded,
      });
      this.mark(id, "offer_ready", {
        generation,
        version: saved.version,
        offerId,
      });
      if ((await clock(this.redis)) >= untilMs) return this.progress(id);
      return saved;
    }
    if (r?.state === "SEARCHING") return t;
    const end = await this.trips.apply(id, "unmatched", {
      type: "unmatched",
      version: t.version,
      reason: r?.reason ?? "dispatch_evidence_lost",
    });
    await reconcile(this, end);
    return end;
  }
  async respondToOffer({ offerId, driverId, accepted }) {
    check(typeof accepted === "boolean");
    const offer = await this.trips.attempt(identifier(offerId));
    if (offer.driverId !== identifier(driverId)) fail(409, "Wrong driver");
    const id = offer.rideId;
    return this.serial(id, async () => {
      const receipt = (await this.trips.history(id)).find(
        (x) => x.op === "reply:" + offerId,
      );
      if (receipt) {
        if (accepted && receipt.data.state === "DRIVER_ASSIGNED")
          return receipt.data;
        if (!accepted && receipt.data.reason === "decline")
          return this.progress(id);
        fail(409, "Conflicting response");
      }
      const current = await this.trips.get(id);
      if (current.state !== "OFFERED" || current.offerId !== offerId)
        fail(409, "Stale offer");
      await this.match.respondToOffer({ offerId, driverId, accepted });
      const result = await this.progress(id);
      if (accepted && result.state !== "DRIVER_ASSIGNED")
        fail(409, "Assignment unavailable");
      return result;
    });
  }
  async command(id, type, { version, driverId, riderId }, key) {
    identifier(id);
    identifier(key);
    check(
      ["cancel", "start", "complete"].includes(type) &&
        Number.isInteger(version),
    );
    const actor =
      type === "cancel"
        ? { riderId: identifier(riderId) }
        : { driverId: identifier(driverId) };
    return this.serial(id, async () => {
      const t = await this.trips.apply(id, "cmd:" + key, {
        type,
        version,
        ...actor,
      });
      this.mark(id, type + "_returned", { version: t.version });
      try {
        await reconcile(this, await this.trips.get(id));
      } catch {
        console.warn("Projection deferred", id);
      }
      return t;
    });
  }
  async recover(all = false) {
    if (this.paused.has("recovery")) return;
    const rows = await this.trips.work(all);
    await bounded(rows, 4, (t) =>
      this.serial(t.rideId, () => this.progress(t.rideId)),
    );
  }
  async inspect(id) {
    const trip = await this.trips.get(id);
    const redisRide = JSON.parse(
      await this.redis.get(this.match.key("ride", id)),
    );
    return {
      trip,
      redisState: redisRide?.state ?? null,
      owner: trip.driverId
        ? await this.redis.get(this.match.key("owner", trip.driverId))
        : null,
      timings: this.trace.get(id),
      timeline: this.timeline.get(id) ?? [],
      history: await this.trips.history(id),
      payment: await payment(this.db, this.run, id),
    };
  }
  async send() {
    if (!this.paused.has("payment"))
      return deliver(this.db, this.run, this.checkpoint, (id, step, details) =>
        this.mark(id, step, details),
      );
  }
}
