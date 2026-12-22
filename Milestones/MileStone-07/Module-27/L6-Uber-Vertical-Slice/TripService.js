import { Ledger, transaction, one, append } from "./dbClient.js";
import { fail } from "./dispatchStore.js";

export function advance(t, a) {
  if (a.version !== t.version) fail(409, "Read the current trip version");
  const next = { ...t, version: t.version + 1 };
  const driver = Boolean(t.driverId) && a.driverId === t.driverId;
  if (a.type === "offer" && a.offerId && a.driverId && t.state === "REQUESTED" && a.generation === t.generation + 1) {
    return { ...next, state: "OFFERED", offerId: a.offerId, driverId: a.driverId,
      generation: a.generation, untilMs: a.untilMs, etaSeconds: a.etaSeconds, degraded: a.degraded };
  }
  if (t.state === "OFFERED" && a.offerId === t.offerId && driver && a.generation === t.generation) {
    if (a.type === "accept" && Number.isSafeInteger(a.acceptedAt) && a.acceptedAt < Math.min(t.untilMs, t.deadline))
      return { ...next, state: "DRIVER_ASSIGNED" };
    if (a.type === "lost")
      return { ...next, state: "UNMATCHED", reason: "dispatch_evidence_lost" };
    if (["decline", "expired"].includes(a.type))
      return { ...next, state: "REQUESTED", offerId: null, driverId: null, reason: a.type };
  }
  if (a.type === "unmatched" && t.state === "REQUESTED")
    return { ...next, state: "UNMATCHED", reason: a.reason };
  if (a.type === "cancel" && a.riderId === t.riderId &&
      ["REQUESTED", "OFFERED", "DRIVER_ASSIGNED"].includes(t.state))
    return { ...next, state: "CANCELLED" };
  if (driver && a.type === "start" && t.state === "DRIVER_ASSIGNED")
    return { ...next, state: "IN_PROGRESS" };
  if (driver && a.type === "complete" && t.state === "IN_PROGRESS")
    return { ...next, state: "COMPLETED" };
  fail(409, "Invalid transition or actor");
}

export class TripService extends Ledger {
  async apply(id, op, action) {
    const run = this.run, signature = JSON.stringify(action);
    return transaction(this.db, async c => {
      const row = await one(c, "SELECT data FROM cab_trip WHERE run=$1 AND id=$2 FOR UPDATE", [run, id]);
      if (!row) fail(404, "Unknown ride");
      const prior = await one(c, "SELECT signature,data FROM cab_event WHERE run=$1 AND ride=$2 AND op=$3", [run, id, op]);
      if (prior) {
        if (prior.signature !== signature) fail(409, "Operation key reused");
        return prior.data;
      }
      const t = advance(row.data, action);
      await c.query(`UPDATE cab_trip SET state=$3,driver=$4,version=$5,data=$6,dirty=true
        WHERE run=$1 AND id=$2`, [run, id, t.state, t.driverId, t.version, t]);
      const event = await append(c, run, t, op, signature);
      if (t.state === "COMPLETED")
        await c.query("INSERT INTO cab_outbox(run,event_id,ride,amount,currency) VALUES($1,$2,$3,$4,$5)",
          [run, event, id, t.amountMinor, t.currency]);
      return t;
    });
  }
}
