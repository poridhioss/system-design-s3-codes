import { LocationStore, normalize, decide } from "./locationStore.js";
import { bounded, rank, route } from "./spatial.js";

export class LocationService extends LocationStore {
  async ingestHeartbeat(input) {
    const p = normalize(input);
    for (let attempt = 0; attempt < 4; attempt++) {
      const old = await this.read(p.driverId);
      const now = this.now();
      const decision = decide(old, p, now, this.lease);
      if (decision !== "accepted") return { decision, version: old?.seq };
      const owner = route(p, this.layout);
      const expiresAt = Math.min(now, p.timestampMs) + this.lease;
      const live = { ...p, owner, expiresAt };
      const next = {
        driverId: p.driverId,
        sessionId: p.sessionId,
        city: p.city,
        seq: p.seq,
        timestampMs: p.timestampMs,
        owner,
        payload: JSON.stringify(p),
      };
      const result = await this.commit(old, next, live);
      if (result === "retry") continue;
      if (result !== "accepted") return { decision: result };
      this.writer?.enqueue(live);
      return { decision: result, version: p.seq, cellId: p.cellId, expiresAt };
    }
    throw Object.assign(
      Error("Concurrent update, retry with the same sequence"),
      { status: 409 },
    );
  }

  async findNearbyDrivers(q) {
    const keys = this.targets(q);
    const groups = await bounded(keys, 6, (owner) => this.search(owner, q));
    const candidates = await this.eligible(q.city, groups);
    return rank(candidates, q);
  }
}
