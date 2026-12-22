import { randomUUID } from "node:crypto";
import { one } from "./dbClient.js";

export async function deliver(db, run, checkpoint = () => {}, mark = () => {}) {
  // The claim commits before the consumer runs. The lease also acts as retry delay.
  const row = await one(
    db,
    `WITH candidate AS (
    SELECT event_id FROM cab_outbox WHERE run=$1 AND delivered IS NULL AND due<=now()
    ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE cab_outbox o SET token=$2, attempts=attempts+1,
      due=now()+(least(30,2^least(attempts,5))+random())*interval '1 second'
    FROM candidate c WHERE o.run=$1 AND o.event_id=c.event_id RETURNING o.*`,
    [run, randomUUID()],
  );
  if (!row) return false;
  await db.query(
    `INSERT INTO cab_instruction(run,event_id,ride,amount,currency)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(run,event_id) DO NOTHING`,
    [run, row.event_id, row.ride, row.amount, row.currency],
  );
  mark(row.ride, "consumer_returned", {
    eventId: row.event_id,
    attempt: row.attempts,
  });
  await checkpoint("consumed");
  const ack = await db.query(
    "UPDATE cab_outbox SET delivered=now() WHERE run=$1 AND event_id=$2 AND token=$3 AND delivered IS NULL",
    [run, row.event_id, row.token],
  );
  if (ack.rowCount === 1)
    mark(row.ride, "delivery_acknowledged", {
      eventId: row.event_id,
      attempt: row.attempts,
    });
  return ack.rowCount === 1;
}
export async function payment(db, run, id) {
  return (
    (await one(
      db,
      `SELECT o.kind,o.event_id,o.attempts,o.delivered,o.amount,o.currency,
    (SELECT count(*)::int FROM cab_instruction i WHERE i.run=o.run AND i.ride=o.ride) AS instructions
    FROM cab_outbox o WHERE run=$1 AND ride=$2`,
      [run, id],
    )) ?? null
  );
}
