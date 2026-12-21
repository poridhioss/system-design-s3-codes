import { randomUUID } from "node:crypto";
import { LocationService } from "./LocationService.js";
import { EtaService } from "./EtaService.js";
import { TrafficStore, driver } from "./trafficFeed.js";
import { station } from "./pricingStore.js";
import { SurgeService } from "./SurgeService.js";
import { MatchingService } from "./MatchingService.js";
import { recover } from "./recovery.js";
import { check, identifier } from "./spatial.js";

export async function createStation(redis, prefix, options = {}) {
  const locations = new LocationService(redis, prefix);
  const traffic = new TrafficStore(redis, prefix);
  await traffic.init();
  const pricing = new SurgeService(redis, locations, prefix);
  const service = new MatchingService(redis, prefix, locations, new EtaService(traffic), pricing, options);
  async function heartbeat(id, reconnect = false) {
    check(["A", "B"].includes(id));
    const old = await locations.read(id);
    const sessionId = reconnect ? randomUUID() : old?.sessionId ?? randomUUID();
    await locations.open(id, sessionId, "dhaka");
    return locations.ingestHeartbeat({
      ...driver(id, id), sessionId,
      seq: reconnect ? 1 : (old?.seq ?? 0) + 1
    });
  }
  async function tick() {
    await Promise.all(["A", "B"].map(id => heartbeat(id)));
    await pricing.tick();
  }
  await tick();
  return {
    service, heartbeat, tick, paused: false,
    async issue({ riderId, requestId }) {
      identifier(riderId);
      const q = await pricing.issue({ riderId, requestId, pickup: station, destination: "market" });
      if (!q.quoteId) throw Object.assign(Error("Price unavailable"), { status: 503 });
      return q;
    }
  };
}

export function runWorkers(current) {
  const tasks = [];
  function every(period, fn) {
    let running = false;
    const timer = setInterval(async () => {
      if (running) return;
      running = true;
      try { await fn(current()); }
      catch (err) { console.error("Station worker:", err.message); }
      finally { running = false; }
    }, period);
    tasks.push(timer);
  }
  every(3000, s => s.tick());
  every(250, s => s.paused ? null : recover(s.service));
  return () => tasks.forEach(clearInterval);
}
