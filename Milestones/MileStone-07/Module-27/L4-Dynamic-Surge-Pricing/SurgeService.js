import { PricingStore, validate, WINDOW } from "./pricingStore.js";
import { check, identifier } from "./spatial.js";

export function price(rows, previous = 1, { alpha = 0.3, cap = 3 } = {}) {
  let demand = 0, supply = 0, current = 0;
  for (const row of rows) {
    demand += row.weight * row.demand;
    supply += row.weight * row.mean;
    current += row.current;
  }
  const pressure = supply > 0 ? demand / supply : null;
  const emptyTarget = demand > 0 ? cap : 1;
  const target = pressure === null
    ? emptyTarget
    : Math.min(cap, 1 + 0.5 * Math.max(0, pressure - 1));
  const next = previous + alpha * (target - previous);
  const multiplier = Math.max(1, Math.min(cap, next));
  return { demand, supply, pressure, available: current > 0, target, multiplier };
}

export class SurgeService extends PricingStore {
  calculate(rows, previous) {
    return price(rows, previous, this.policy);
  }

  async recordDemand({ city, cellId, requestId, timestampMs }) {
    validate(city, cellId);
    identifier(requestId);
    const now = this.now();
    const cutoff = now - WINDOW;
    check(Number.isSafeInteger(timestampMs), "Invalid time");
    check(timestampMs > cutoff && timestampMs <= now, "Outside demand window");
    const decision = await this.insert(cellId, requestId, timestampMs, cutoff);
    check(decision !== "conflict", "Request already belongs to another cell");
    return { requestId, decision };
  }
}
