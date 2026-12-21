import { price } from "./SurgeService.js";
import { advance } from "./pricingStore.js";
import { check } from "./spatial.js";

export function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1] ?? null;
}

// One coordinate unit represents 30 seconds of driving on a straight road.
export function trace(seed = 27) {
  let state = seed;
  function draw() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  }
  return Array.from({ length: 500 }, (_, id) => {
    const at = Math.floor(1500 * draw());
    const origin = draw() < 0.8 ? 0 : 4;
    return {
      id,
      at,
      origin,
      end: Math.floor(draw() * 17) - 6,
      budget: 1 + Math.floor(draw() * 16) / 10,
      patience: 90 + Math.floor(draw() * 151),
    };
  }).sort((a, b) => a.at - b.at || a.id - b.id);
}

export function simulate(
  requests,
  {
    on = true,
    unlimited = false,
    cap = 3,
    alpha = 0.3,
    windowSeconds = 60,
    neighborWeight = 0.5,
  } = {},
) {
  check(cap >= 1 && cap <= 3 && alpha >= 0 && alpha <= 1);
  const cars = Array.from({ length: 60 }, (_, i) => ({ x: i % 5, free: 0 }));
  const horizon = 1800,
    pickups = [],
    quotes = [],
    timeline = [],
    trips = [],
    pending = [],
    recent = [];
  let index = 0,
    deferred = 0,
    left = 0,
    timedOut = 0,
    empty = 0,
    completed = 0;
  const zones = [0, 4].map((x) => ({ x, history: [], multiplier: 1 }));
  for (let t = 0; t < horizon; t++) {
    if (t % 5 === 0) {
      while (recent.length && recent[0].at <= t - windowSeconds) recent.shift();
      const rows = zones.map((z) => {
        const current = cars.filter(
          (c) => c.free <= t && (c.x < 2 ? 0 : 4) === z.x,
        ).length;
        const obs = advance(z.history, current, 1000 * t, 1000 * windowSeconds);
        z.history = obs.samples;
        return {
          current,
          mean: obs.mean,
          demand: recent.filter((r) => r.origin === z.x).length,
        };
      });
      for (const [i, z] of zones.entries()) {
        const local = rows.map((r, j) => ({
          ...r,
          weight: i === j ? 1 : neighborWeight,
        }));
        z.multiplier = on
          ? price(local, z.multiplier, { cap, alpha }).multiplier
          : 1;
      }
      timeline.push({
        t,
        idle: rows[0].current + rows[1].current,
        waiting: pending.length,
        station: zones[0].multiplier,
        east: zones[1].multiplier,
        observations: rows,
      });
    }
    while (requests[index]?.at === t) {
      const ride = requests[index++];
      recent.push(ride);
      pending.push({ ...ride, retry: t, accepted: false });
    }
    for (let i = 0; i < pending.length; ) {
      const r = pending[i];
      if (t - r.at >= r.patience) {
        if (r.accepted) timedOut++;
        else left++;
        pending.splice(i, 1);
        continue;
      }
      if (!r.accepted && t >= r.retry) {
        const m =
          Math.round(zones[r.origin === 0 ? 0 : 1].multiplier * 100) / 100;
        quotes.push(m);
        if (unlimited || m <= r.budget) r.accepted = true;
        else {
          if (t === r.at) deferred++;
          r.retry = t + 30;
        }
      }
      if (!r.accepted) {
        i++;
        continue;
      }
      let best,
        seconds = Infinity;
      for (const c of cars) {
        if (c.free > t) continue;
        const travel = 30 + Math.abs(c.x - r.origin) * 30;
        if (travel < seconds) {
          best = c;
          seconds = travel;
        }
      }
      if (!best) {
        i++;
        continue;
      }
      const journey = 120 + Math.abs(r.origin - r.end) * 30;
      best.free = t + seconds + journey;
      // Keep assignment times so a replay can reconstruct both legs without dispatching again.
      trips.push({
        driver: cars.indexOf(best),
        start: t,
        pickup: t + seconds,
        finish: best.free,
        from: best.x,
        origin: r.origin,
        destination: r.end,
      });
      best.x = r.end;
      empty += Math.min(seconds, horizon - t);
      if (t + seconds <= horizon) pickups.push(t - r.at + seconds);
      if (best.free <= horizon) completed++;
      pending.splice(i, 1);
    }
  }
  const inProgress = cars.filter((c) => c.free > horizon).length;
  const mean = quotes.reduce((sum, m) => sum + m, 0) / quotes.length;
  return {
    summary: {
      policy: on ? "ON" : "OFF",
      potential: requests.length,
      completed,
      inProgress,
      waiting: pending.length,
      pricedOut: left,
      timedOut,
      deferred,
      unserved: pending.length + left + timedOut,
      pickupP50: percentile(pickups, 0.5),
      pickupP95: percentile(pickups, 0.95),
      emptyMinutes: empty / 60,
      meanQuote: +mean.toFixed(2),
      maxQuote: Math.max(...quotes),
    },
    timeline,
    trips,
  };
}
