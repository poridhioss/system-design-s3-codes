// Decimal units throughout. These are classroom assumptions, not measured ceilings.
export const DEFAULT_BASELINE = Object.freeze({
  activeDrivers: 2_000_000, pingIntervalSec: 4, searchesPerSec: 50_000,
  rideRequestsPerSec: 500, completionPct: 80,
  payloadBytes: 120, positionBytes: 128, tripBytes: 1_500,
  retentionDays: 1, copies: 2, headroomPct: 20,
  storageEngine: "sharded-redis-geo", shardCount: 16, hotShardSkewPct: 0,
  sqlWritesPerSec: 12_000, shardOpsPerSec: 80_000,
  downstreamDelayMs: 0, attemptsPerLayer: 1, retryLayers: 3
});

const presets = [
  ["baseline", "Ordinary afternoon", {}],
  ["more-drivers", "Evening shift", { activeDrivers: 3_000_000 }],
  ["faster-reporting", "Two-second updates", { pingIntervalSec: 2 }],
  ["rush-hour", "Evening shift with faster updates", { activeDrivers: 3_000_000, pingIntervalSec: 2 }],
  ["ping-flood-1s", "One-second updates", { pingIntervalSec: 1 }],
  ["single-store", "One PostgreSQL writer", { storageEngine: "single-postgres-btree" }],
  ["stadium", "A quarter of traffic reaches one partition", { hotShardSkewPct: 25 }],
  ["downstream-slow-cascade", "Delayed routing and layered retries", {
    downstreamDelayMs: 400, attemptsPerLayer: 3
  }]
];
export const PRESETS = Object.fromEntries(presets.map(([id, label, params]) => [id, { id, label, params }]));

// A step marks a change in the ride, not an elapsed time measurement.
const step = (state, explanation, offerId = null) => ({ state, explanation, offerId });
const request = step("REQUESTED", "Save one ride for this rider and request key.");
const nearby = step("SEARCHING", "Discard old locations and search both sides of the cell boundary.");
const ranked = step("RANKED", "Road time puts B ahead of A.");
const first = step("OFFERED", "Reserve B and send the first offer.", "B1");
const flows = [
  ["healthy-match-5hop", [request, nearby, ranked, first,
    step("DRIVER_ASSIGNED", "B accepts. Commit the assignment before notifying the rider.", "B1")]],
  ["offer-timeout-fallback", [request, nearby, ranked, first,
    step("EXPIRED", "Release only B1. A late acceptance cannot claim this ride.", "B1"),
    step("OFFERED", "Recheck A and send a new offer.", "A2"),
    step("DRIVER_ASSIGNED", "A accepts the current offer.", "A2")]],
  ["degraded-routing", [request, nearby,
    step("DEGRADED", "Routing timed out. Use a recent route estimate within its allowed age."),
    first, step("DRIVER_ASSIGNED", "B accepts. Record the assignment once.", "B1")]]
];
export const DISPATCH_FLOWS = Object.fromEntries(flows.map(([id, steps]) => [id, { id, steps }]));

// Only cadence and percentages can be fractional. Bounds keep all calculations finite.
export const INPUT_BOUNDS = {
  activeDrivers: [1, 25_000_000], pingIntervalSec: [0.1, 60, true],
  searchesPerSec: [0, 100_000_000], rideRequestsPerSec: [0, 1_000_000],
  completionPct: [0, 100, true], payloadBytes: [1, 1_000_000],
  positionBytes: [1, 1_000_000], tripBytes: [1, 1_000_000],
  retentionDays: [0, 3650], copies: [1, 10], headroomPct: [0, 99, true],
  shardCount: [1, 4096], hotShardSkewPct: [0, 100, true],
  sqlWritesPerSec: [1, 1_000_000_000], shardOpsPerSec: [1, 1_000_000_000],
  downstreamDelayMs: [0, 60_000], attemptsPerLayer: [1, 5], retryLayers: [1, 5]
};

function resolveInputs(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RangeError("Expected an object");
  const { preset = "baseline", ...overrides } = raw;
  if (typeof preset !== "string" || !Object.hasOwn(PRESETS, preset)) throw new RangeError("Unknown preset");
  const input = { ...DEFAULT_BASELINE, ...PRESETS[preset].params };
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(input, key)) throw new RangeError("Unknown input: " + key);
    if (key === "storageEngine") {
      if (!["sharded-redis-geo", "single-postgres-btree"].includes(value)) {
        throw new RangeError("Unknown storage engine");
      }
      input[key] = value;
      continue;
    }
    const [min, max, fractional] = INPUT_BOUNDS[key];
    const number = typeof value === "string" && /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) ? Number(value) : value;
    if (!Number.isFinite(number) || number < min || number > max || (!fractional && !Number.isInteger(number))) {
      throw new RangeError(key + " must be " + (fractional ? "a number" : "an integer") + " from " + min + " to " + max);
    }
    input[key] = number;
  }
  return input;
}

function storage(input, writes) {
  const current = input.activeDrivers * input.positionBytes / 1e6;
  const history = writes * 86400 * input.positionBytes / 1e12;
  const trips = input.rideRequestsPerSec * 86400 * input.completionPct / 100;
  const dailyGB = trips * input.tripBytes / 1e9;
  return {
    activeGeoRamMB: current, copiedPositionMB: current * input.copies,
    historyTBPerDay: history, retainedHistoryTBWithCopies: history * input.retentionDays * input.copies,
    dailyTripCount: trips, dailyTripStorageGB: dailyGB,
    yearlyTripTBWithCopies: dailyGB * 365 * input.copies / 1000
  };
}

function partitions(input, writes) {
  // One search counts as one operation here. Real searches can visit several cells.
  const total = writes + input.searchesPerSec;
  const usable = input.shardOpsPerSec * (100 - input.headroomPct) / 100;
  const even = total / input.shardCount;
  const hottest = Math.max(even, total * input.hotShardSkewPct / 100);
  return {
    totalOpsPerSec: total, usableOpsPerShardSec: usable,
    minBalancedShards: Math.ceil(total / usable),
    evenShardOpsPerSec: even, hotShardOpsPerSec: hottest,
    singleWriterLoadRatio: writes / input.sqlWritesPerSec
  };
}

export const BASE_BUDGET_MS = Object.freeze({
  gateway: 15, lookup: 30, routing: 80, quote: 20, reservation: 50, push: 75
});

export function evaluateBotec(raw = {}) {
  const inputs = resolveInputs(raw);
  const writes = inputs.activeDrivers / inputs.pingIntervalSec;
  const reads = inputs.searchesPerSec;
  const mbps = writes * inputs.payloadBytes / 1e6;
  const sharding = partitions(inputs, writes);
  const allocatedMs = Object.values(BASE_BUDGET_MS).reduce((sum, ms) => sum + ms, 0);
  const modeledMs = allocatedMs + inputs.downstreamDelayMs;
  const maxAttempts = inputs.attemptsPerLayer ** inputs.retryLayers;
  const events = [];
  const warn = (id, explanation) => events.push({ id, explanation });

  if (inputs.storageEngine === "single-postgres-btree") {
    if (sharding.singleWriterLoadRatio > 1) warn("writer", "Updates exceed the assumed single writer capacity.");
  } else if (sharding.evenShardOpsPerSec > sharding.usableOpsPerShardSec) {
    warn("fleet", "Even a balanced split exceeds the planned capacity. Reduce writes or add partitions.");
  } else if (sharding.hotShardOpsPerSec > sharding.usableOpsPerShardSec) {
    warn("hotspot", "One area exceeds its share. Split the busy area or move traffic.");
  }
  if (modeledMs >= 500) warn("deadline", "The modeled path uses all the first offer budget or more.");
  if (maxAttempts > 1) warn("retries", "Repeated attempts can multiply work during a sustained failure.");

  return {
    basis: "Illustrative estimates. No database load or latency was measured.",
    inputs,
    throughput: {
      writesPerSec: writes, searchesPerSec: reads,
      writeToReadRatio: reads ? writes / reads : null,
      payloadMBps: mbps, payloadMbps: mbps * 8
    },
    memoryAndStorage: storage(inputs, writes),
    sharding,
    littlesLaw: {
      assumedMeanMs: modeledMs,
      avgInFlightRequests: inputs.rideRequestsPerSec * modeledMs / 1000,
      maxLeafAttemptsPerRequest: maxAttempts
    },
    latencyBudget: {
      componentsMs: BASE_BUDGET_MS, allocatedMs, modeledFirstOfferMs: modeledMs,
      medianTargetBelowMs: 500, p99TargetBelowMs: 2000, responseWindowSec: 30
    },
    overallStatus: events.length ? "review" : "within-assumptions", events
  };
}
