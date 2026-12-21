import { cities, distance } from "./spatial.js";
export function fleet(size = 10000, hot = false, seed = 27) {
  const rand = () =>
    (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const [lat, lon] = cities.manhattan;
  return Array.from({ length: size }, (_, i) => {
    const offset = () =>
      hot && i % 4 === 0 ? 0.001 + 0.008 * rand() : 0.2 * rand() - 0.1;
    return {
      driverId: "D" + i,
      city: "manhattan",
      sessionId: "run",
      lat: lat + offset(),
      lon: lon + offset(),
      speedKmh: 24,
      status: "available",
      seq: 1,
    };
  });
}
export function advance(p) {
  return { ...p, seq: p.seq + 1, lon: p.lon + 0.00025 };
}
export function pickups(n = 200) {
  const points = fleet(n, false, 72);
  return points.map(({ lat, lon, city }, i) => ({
    city,
    lat: i % 4 ? lat : 40.755,
    lon: i % 4 ? lon : -73.985,
    radiusKm: i % 4 ? 1 : 0.3,
    limit: 10,
  }));
}
// The reference deliberately knows nothing about cells or Redis.
export function scan(rows, q, now) {
  return rows
    .filter(
      (p) => p.city === q.city && p.status === "available" && p.expiresAt > now,
    )
    .map((p) => ({ driverId: p.driverId, distanceM: distance(p, q) }))
    .filter((p) => p.distanceM <= 1000 * q.radiusKm)
    .sort(
      (a, b) =>
        a.distanceM - b.distanceM || a.driverId.localeCompare(b.driverId),
    )
    .slice(0, q.limit);
}
