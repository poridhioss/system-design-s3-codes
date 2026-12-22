export const cities = { dhaka: [23.73, 90.43], manhattan: [40.75, -73.99] };
export function check(ok, message = "Invalid input") {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}
export function identifier(s) {
  check(
    typeof s === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(s),
    "Invalid identifier",
  );
  return s;
}
export const earth = 6371000;
const rad = Math.PI / 180;
export function distance(a, b) {
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((a.lon - b.lon) * rad) / 2) ** 2;
  return 2 * earth * Math.asin(Math.min(1, Math.sqrt(h)));
}
function center(city) {
  check(
    typeof city === "string" && Object.hasOwn(cities, city),
    "Unknown city",
  );
  return cities[city];
}
function index(x, base) {
  return Math.floor((x - base) * 100 + 1e-10);
}
export function cell({ city, lat, lon }) {
  const [y, x] = center(city);
  check(
    Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      Math.abs(lat - y) <= 0.25 &&
      Math.abs(lon - x) <= 0.25,
    "Outside the city window",
  );
  return index(lat, y) + "_" + index(lon, x);
}
export function coverage(q) {
  cell(q);
  const { city, lat, lon, radiusKm, limit } = q;
  check(
    Number.isFinite(radiusKm) &&
      radiusKm > 0 &&
      radiusKm <= 5 &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 100,
    "Radius (0,5] km, limit 1..100",
  );
  const [y, x] = center(city);
  const dy = (radiusKm * 1000) / earth / rad;
  const dx = dy / Math.cos((Math.abs(lat) + dy) * rad);
  const ids = [];
  for (let i = index(lat - dy, y); i <= index(lat + dy, y); i++)
    for (let j = index(lon - dx, x); j <= index(lon + dx, x); j++)
      ids.push(i + "_" + j);
  return ids;
}
export function bucket(id, n) {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) % n;
}
export function owners(city, id, layout) {
  center(city);
  check(
    typeof id === "string" && /^-?\d{1,2}_-?\d{1,2}$/.test(id),
    "Invalid cell",
  );
  if (layout === "city") return [city];
  const count = layout === "split" && id === "0_0" ? 4 : 1;
  return Array.from({ length: count }, (_, i) => city + ":" + id + ":" + i);
}
export function route(p, layout) {
  const keys = owners(p.city, cell(p), layout);
  return keys[bucket(p.driverId, keys.length)];
}
export function rank(rows, q) {
  return rows
    .map((p) => ({ ...p, distanceM: distance(p, q) }))
    .filter((p) => p.distanceM <= q.radiusKm * 1000)
    .sort(
      (a, b) =>
        a.distanceM - b.distanceM || a.driverId.localeCompare(b.driverId),
    )
    .slice(0, q.limit);
}
export async function bounded(items, n, fn) {
  let cursor = 0;
  const out = [];
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}
