import { randomUUID } from "node:crypto";
import { fleet } from "./fleetSimulator.js";
import { bucket, route, distance } from "./spatial.js";
import { connect } from "./redisClient.js";
const ports = [6381, 6382, 6383];
const prefix = "loc27:" + randomUUID() + ":";
const points = fleet(10000, true);
const pickup = { lat: 40.755, lon: -73.985 };
const results = await Promise.all(
  ports.map(async (port, i) => {
    const redis = connect("redis://127.0.0.1:" + port);
    const key = prefix + i;
    try {
      const owned = points.filter((p) => bucket(route(p, "split"), 3) === i);
      for (let j = 0; j < owned.length; j += 20) {
        const args = owned
          .slice(j, j + 20)
          .flatMap((p) => [p.lon, p.lat, p.driverId]);
        await redis.geoadd(key, ...args);
        if (!j) await redis.expire(key, 300);
      }
      const found = await redis.geosearch(
        key,
        "FROMLONLAT",
        pickup.lon,
        pickup.lat,
        "BYRADIUS",
        305,
        "m",
      );
      const ids = new Set(found);
      const nearby = owned.filter(
        (p) => ids.has(p.driverId) && distance(p, pickup) <= 300,
      ).length;
      await redis.del(key);
      return { port, indexed: owned.length, nearby };
    } catch (e) {
      return { port, unavailable: true, error: e.message };
    } finally {
      redis.disconnect();
    }
  }),
);
console.log({
  results,
  complete: results.every((r) => !r.unavailable),
  expected: points.filter((p) => distance(p, pickup) <= 300).length,
});
