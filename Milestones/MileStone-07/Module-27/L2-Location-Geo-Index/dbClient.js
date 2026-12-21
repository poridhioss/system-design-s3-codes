import pg from "pg";
import { rank, coverage } from "./spatial.js";
export function database() {
  if (!process.env.DATABASE_URL) throw Error("Set DATABASE_URL first");
  const pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    query_timeout: 10000,
    statement_timeout: 10000,
    connectionTimeoutMillis: 10000,
    max: 6,
  });
  pool.on("error", (e) => console.error("PostgreSQL:", e.message));
  return pool;
}
export async function init(db) {
  const { rows } = await db.query(
    "SELECT version(),to_regtype('geography') IS NOT NULL AS gis",
  );
  const gis = rows[0].gis;
  await db.query(`CREATE TABLE IF NOT EXISTS loc27_history (
 run text, driver text, session text, seq bigint, observed bigint, city text,
 lat double precision, lon double precision, speed real, status text,
 PRIMARY KEY(run,driver,session,seq))`);
  await db.query(`CREATE TABLE IF NOT EXISTS loc27_positions (
 run text, driver text, city text, lat double precision, lon double precision,
 expiry bigint, status text, PRIMARY KEY(run,driver))`);
  await db.query(
    "CREATE INDEX IF NOT EXISTS loc27_box ON loc27_positions(run,city,lat,lon)",
  );
  if (gis)
    await db.query(
      "CREATE INDEX IF NOT EXISTS loc27_gis ON loc27_positions USING gist ((ST_SetSRID(ST_MakePoint(lon,lat),4326)::geography))",
    );
  return rows[0];
}
export function batches(run, rows, history) {
  const table = history ? "loc27_history" : "loc27_positions";
  const tail = history
    ? " ON CONFLICT DO NOTHING"
    : " ON CONFLICT(run,driver) DO UPDATE SET lat=excluded.lat,lon=excluded.lon,expiry=excluded.expiry,status=excluded.status,city=excluded.city";
  const result = [];
  function add(chunk) {
    const values = [run];
    const tuples = chunk.map((p) => {
      const fields = history
        ? [
            p.driverId,
            p.sessionId,
            p.seq,
            p.timestampMs,
            p.city,
            p.lat,
            p.lon,
            p.speedKmh,
            p.status,
          ]
        : [p.driverId, p.city, p.lat, p.lon, p.expiresAt, p.status];
      return "($1," + fields.map((f) => "$" + values.push(f)).join(",") + ")";
    });
    const text = "INSERT INTO " + table + " VALUES " + tuples.join(",") + tail;
    const bytes =
      Buffer.byteLength(text) +
      values.reduce((sum, x) => sum + 4 + Buffer.byteLength(String(x)), 0);
    if (bytes >= 700) {
      if (chunk.length === 1) throw Error("Oversized observation");
      const mid = Math.floor(chunk.length / 2);
      add(chunk.slice(0, mid));
      add(chunk.slice(mid));
    } else result.push({ text, values, bytes });
  }
  for (let i = 0; i < rows.length; i += 5) add(rows.slice(i, i + 5));
  return result;
}
export async function save(db, run, rows, history = false) {
  for (const { text, values } of batches(run, rows, history))
    await db.query(text, values);
}
export async function sqlNearby(db, run, q, now, gis) {
  coverage(q);
  const { city, lat, lon, radiusKm: r } = q;
  const condition = gis
    ? "ST_DWithin(ST_SetSRID(ST_MakePoint(lon,lat),4326)::geography,ST_SetSRID(ST_MakePoint($5,$4),4326)::geography,$6)"
    : "lat BETWEEN $4::float8-$6 AND $4::float8+$6 AND lon BETWEEN $5::float8-$7 AND $5::float8+$7";
  const values = [
    run,
    city,
    now,
    lat,
    lon,
    ...(gis ? [r * 1010] : [r / 110, r / 80]),
  ];
  const { rows } = await db.query(
    `SELECT driver AS "driverId",lat,lon FROM loc27_positions
 WHERE run=$1 AND city=$2 AND expiry>$3 AND status='available' AND ` +
      condition,
    values,
  );
  return rank(rows, q);
}
