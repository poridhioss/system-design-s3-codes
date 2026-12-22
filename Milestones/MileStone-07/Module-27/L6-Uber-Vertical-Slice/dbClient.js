import pg from "pg";
import { randomUUID } from "node:crypto";
import { fail } from "./dispatchStore.js";

const schema = [
  `CREATE TABLE IF NOT EXISTS cab_trip(
    run text, id text, rider text NOT NULL, request_key text NOT NULL, driver text,
    state text NOT NULL, version integer NOT NULL, data jsonb NOT NULL,
    dirty boolean DEFAULT true, PRIMARY KEY(run,id), UNIQUE(run,rider,request_key))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cab_one_driver ON cab_trip(run,driver)
    WHERE state IN ('DRIVER_ASSIGNED','IN_PROGRESS')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cab_one_rider ON cab_trip(run,rider)
    WHERE state IN ('REQUESTED','OFFERED','DRIVER_ASSIGNED','IN_PROGRESS')`,
  `CREATE TABLE IF NOT EXISTS cab_event(
    run text, ride text, version integer, event_id text NOT NULL, op text NOT NULL,
    signature text NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT clock_timestamp(),
    PRIMARY KEY(run,ride,version), UNIQUE(run,ride,op), UNIQUE(run,event_id))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS cab_offer ON cab_event(run,(data->>'offerId'))
    WHERE data->>'state'='OFFERED'`,
  `CREATE TABLE IF NOT EXISTS cab_outbox(
    run text, event_id text, ride text, kind text DEFAULT 'trip.completed',
    amount integer NOT NULL, currency text NOT NULL, attempts integer DEFAULT 0,
    token text, due timestamptz DEFAULT now(), created timestamptz DEFAULT now(),
    delivered timestamptz, PRIMARY KEY(run,event_id), UNIQUE(run,ride))`,
  `CREATE INDEX IF NOT EXISTS cab_pending ON cab_outbox(run,due) WHERE delivered IS NULL`,
  `CREATE TABLE IF NOT EXISTS cab_instruction(
    run text,event_id text,ride text,amount integer,currency text,PRIMARY KEY(run,event_id),UNIQUE(run,ride))`,
];

export async function database() {
  if (!process.env.DATABASE_URL) throw Error("Export DATABASE_URL");
  const db = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: 8,
    query_timeout: 10000,
    statement_timeout: 9000,
    connectionTimeoutMillis: 5000,
    idle_in_transaction_session_timeout: 10000,
  });
  db.on("error", (e) => console.error("Pool", e.code));
  try {
    for (const sql of schema) await db.query(sql);
    return db;
  } catch (e) {
    await db.end();
    throw e;
  }
}
export async function transaction(db, work) {
  const c = await db.connect();
  let broken = false;
  try {
    await c.query("BEGIN");
    const result = await work(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    try {
      await c.query("ROLLBACK");
    } catch {
      broken = true;
    }
    if (e.code === "23505")
      throw Object.assign(Error("Active trip or operation conflict"), {
        status: 409,
        constraint: e.constraint,
      });
    throw e;
  } finally {
    c.release(broken);
  }
}
export const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
export async function append(c, run, t, op, signature) {
  const eventId = randomUUID();
  await c.query(
    "INSERT INTO cab_event(run,ride,version,event_id,op,signature,data) SELECT run,id,version,$3,$4,$5,data FROM cab_trip WHERE run=$1 AND id=$2",
    [run, t.rideId, eventId, op, signature],
  );
  return eventId;
}
export class Ledger {
  constructor(db, run) {
    Object.assign(this, { db, run });
  }
  async get(id) {
    const row = await one(
      this.db,
      "SELECT data FROM cab_trip WHERE run=$1 AND id=$2",
      [this.run, id],
    );
    return row?.data ?? fail(404, "Unknown ride");
  }
  async prior(rider, key) {
    return (
      await one(
        this.db,
        "SELECT data FROM cab_trip WHERE run=$1 AND rider=$2 AND request_key=$3",
        [this.run, rider, key],
      )
    )?.data;
  }
  async admit(r, key) {
    const t = {
      rideId: r.rideId,
      riderId: r.riderId,
      quoteId: r.quoteId,
      amountMinor: r.amountMinor,
      currency: r.currency,
      deadline: r.deadline,
      version: 1,
      generation: 0,
      state: "REQUESTED",
    };
    return transaction(this.db, async (c) => {
      const inserted = await one(
        c,
        `INSERT INTO cab_trip(run,id,rider,request_key,state,version,data)
        VALUES($1,$2,$3,$4,'REQUESTED',1,$5) ON CONFLICT DO NOTHING RETURNING id`,
        [this.run, t.rideId, t.riderId, key, t],
      );
      if (!inserted) {
        const prior = await one(
          c,
          "SELECT data FROM cab_trip WHERE run=$1 AND rider=$2 AND request_key=$3",
          [this.run, t.riderId, key],
        );
        if (prior?.data.quoteId !== t.quoteId)
          fail(409, "Rider already active or request changed");
        return prior.data;
      }
      await append(c, this.run, t, "admit", t.quoteId);
      return t;
    });
  }
  async history(id, after = 0) {
    return (
      await this.db.query(
        `SELECT version,event_id AS "eventId",op,data,created FROM cab_event
      WHERE run=$1 AND ride=$2 AND version>$3 ORDER BY version`,
        [this.run, id, after],
      )
    ).rows;
  }
  async attempt(offer) {
    const row = await one(
      this.db,
      `SELECT data FROM cab_event WHERE run=$1 AND data->>'state'='OFFERED' AND data->>'offerId'=$2`,
      [this.run, offer],
    );
    return row?.data ?? fail(404, "Unknown offer");
  }
  async work(all = false) {
    return (
      await this.db.query(
        `SELECT data FROM cab_trip WHERE run=$1 AND
      (dirty OR state IN ('REQUESTED','OFFERED') OR ($2 AND state IN ('DRIVER_ASSIGNED','IN_PROGRESS')))
      ORDER BY id`,
        [this.run, all],
      )
    ).rows.map((x) => x.data);
  }
}
