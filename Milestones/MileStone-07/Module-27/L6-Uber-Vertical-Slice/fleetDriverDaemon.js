import { randomUUID } from "node:crypto";
import { nodes } from "./cityRoadGraph.js";
import { driver } from "./trafficFeed.js";
import { distance, check, bounded } from "./spatial.js";
import { decide, normalize } from "./locationStore.js";

export function plausible(old, p) {
  if (!old?.payload || old.sessionId !== p.sessionId) return true;
  return (
    distance(JSON.parse(old.payload), p) <=
    35 + (40 * (p.timestampMs - old.timestampMs)) / 1000
  );
}
export async function trusted(locations, p) {
  const old = await locations.read(p.driverId);
  if (
    decide(old, normalize(p), Date.now(), locations.lease) === "accepted" &&
    !plausible(old, p)
  )
    return { decision: "jump", version: old.seq };
  return locations.ingestHeartbeat(p);
}
export function position(path, meters) {
  for (let i = 1; i < path.length; i++) {
    const a = nodes[path[i - 1]],
      b = nodes[path[i]],
      length = distance(a, b);
    if (meters < length) {
      const f = meters / length;
      return {
        city: a.city,
        lat: a.lat + (b.lat - a.lat) * f,
        lon: a.lon + (b.lon - a.lon) * f,
      };
    }
    meters -= length;
  }
  return nodes[path.at(-1)];
}
export class Fleet {
  constructor(locations, count) {
    check(Number.isInteger(count) && count >= 2 && count <= 100);
    this.locations = locations;
    this.ids = Array.from({ length: count }, (_, i) =>
      i === 0 ? "A" : i === 1 ? "B" : "car" + i,
    );
    this.offline = new Set();
    this.returned = new Set();
    this.moving = new Map();
  }
  async beat(id, reconnect = false, jump = false) {
    check(this.ids.includes(id));
    const loc = this.locations,
      old = await loc.read(id);
    if (this.returned.delete(id)) reconnect = true;
    const sessionId = reconnect
      ? randomUUID()
      : (old?.sessionId ?? randomUUID());
    await loc.open(id, sessionId, "dhaka");
    const node = id === "A" ? "A" : id === "B" ? "B" : "F";
    const p = {
      ...driver(id, node),
      sessionId,
      seq: reconnect ? 1 : (old?.seq ?? 0) + 1,
    };
    const motion = this.moving.get(id);
    if (motion) {
      Object.assign(
        p,
        position(motion.path, (Date.now() - motion.start) * 0.015),
      );
      p.status = "busy";
    }
    if (this.offline.has(id)) p.status = "offline";
    if (jump) p.lat += 0.1;
    return trusted(loc, p);
  }
  async sync(rows) {
    const busy = new Map(
      rows
        .filter((t) => ["IN_PROGRESS", "DRIVER_ASSIGNED"].includes(t.state))
        .map((t) => [t.driverId, t]),
    );
    for (const id of this.ids) {
      const t = busy.get(id),
        prev = this.moving.get(id);
      if (!t) {
        if (this.moving.delete(id)) this.returned.add(id);
      } else if (prev?.ride !== t.rideId) {
        const path =
          id === "B"
            ? ["B", "J", "S"]
            : id === "A"
              ? ["A", "W", "E", "S"]
              : ["F", "D", "A", "W", "E", "S"];
        this.moving.set(id, { ride: t.rideId, start: Date.now(), path });
      }
      const m = this.moving.get(id);
      // The outbound market link belongs to the trip animation, outside pickup routing.
      if (t?.state === "IN_PROGRESS" && m.path.at(-1) !== "M")
        m.path.push("J", "M");
    }
    return bounded(this.ids, 4, (id) => this.beat(id));
  }
}
