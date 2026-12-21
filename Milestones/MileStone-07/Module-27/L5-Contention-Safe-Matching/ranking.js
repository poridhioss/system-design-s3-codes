import { check } from "./spatial.js";

// Return a strict ordering. Only the leading ETA band gets the idle-time preference.
export function order(rows, band = null) {
  const list = rows.filter(r => Number.isFinite(r.etaSeconds))
    .sort((a, b) => a.etaSeconds - b.etaSeconds || a.driverId.localeCompare(b.driverId));
  if (!list.length || band === null) return list;
  const edge = list[0].etaSeconds + band;
  return list.filter(r => r.etaSeconds <= edge)
    .sort((a, b) => b.idleSeconds - a.idleSeconds)
    .concat(list.filter(r => r.etaSeconds > edge));
}

export function compare(matrix = [[120, 180], [180, 720]], delay = 4) {
  check(Array.isArray(matrix) && matrix.length > 0 && matrix.length <= 4);
  check(Number.isFinite(delay) && delay >= 0 && delay <= 60);
  for (const row of matrix) check(Array.isArray(row) && row.length === matrix[0].length &&
    row.length > 0 && row.length <= 4 &&
    row.every(v => v === null || Number.isFinite(v) && v >= 0 && v <= 86400));
  function score(pair, wait) {
    const waits = pair.map((d, i) => d === null ? null : matrix[i][d] + wait);
    const served = waits.filter(v => v !== null);
    return {
      pair, waits, unserved: pair.length - served.length,
      total: served.reduce((a, b) => a + b, 0), worst: Math.max(0, ...served)
    };
  }
  const greedy = [];
  for (const row of matrix) {
    let best = null;
    row.forEach((v, d) => {
      if (v !== null && !greedy.includes(d) && (best === null || v < row[best])) best = d;
    });
    greedy.push(best);
  }
  let batch;
  function visit(pair) {
    if (pair.length === matrix.length) {
      const next = score(pair, delay);
      if (!batch || next.unserved < batch.unserved ||
        next.unserved === batch.unserved && next.total < batch.total) batch = next;
      return;
    }
    matrix[pair.length].forEach((v, d) => {
      if (v !== null && !pair.includes(d)) visit([...pair, d]);
    });
    visit([...pair, null]);
  }
  visit([]);
  return { greedy: score(greedy, 0), batch };
}

// Three cars become eligible together again after each simulated trip.
export function fairness(band = 15) {
  check(band === null || Number.isFinite(band) && band >= 0 && band <= 120);
  const cars = [180, 190, 210].map((etaSeconds, i) => ({
    driverId: ["B", "C", "D"][i], etaSeconds, idleSeconds: 0, offers: 0, longest: 0
  }));
  let total = 0;
  for (let i = 0; i < 30; i++) {
    const chosen = order(cars, band)[0];
    total += chosen.etaSeconds;
    chosen.offers++;
    for (const car of cars) {
      car.idleSeconds = car === chosen ? 0 : car.idleSeconds + 300;
      car.longest = Math.max(car.longest, car.idleSeconds);
    }
  }
  return { meanPickup: total / 30, cars };
}
