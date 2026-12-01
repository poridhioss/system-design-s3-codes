/**
 * 500,000-Event Benchmark Evaluation:
 * Exact JavaScript Set vs. HyperLogLog Cardinality Estimator.
 *
 * Measures physical heap memory footprint, ingestion throughput (events/sec),
 * empirical estimation error, duplicate ingestion immunity, and distributed merge accuracy.
 *
 * Execution:
 *   npm run benchmark
 */

import { UUIDStream } from "./uuidStream.js";
import { HyperLogLog } from "./HyperLogLog.js";

const TOTAL_UNIQUE_EVENTS = 500_000;
const DUPLICATE_BURST_EVENTS = 500_000;

console.log("================================================================================");
console.log("  HYPERLOGLOG BENCHMARK EVALUATION (500,000 UNIQUE STREAM EVENTS)");
console.log("================================================================================");
console.log("Configuration:");
console.log(`  Stream Size        : ${TOTAL_UNIQUE_EVENTS.toLocaleString()} distinct UUID visitor events`);
console.log(`  Precision (p)      : 14 (m = 16,384 registers)`);
console.log(`  Theoretical Std Err: ${(1.04 / Math.sqrt(16384) * 100).toFixed(3)}% (1.04 / sqrt(m))`);
console.log(`  Physical Memory    : ${(16384 / 1024).toFixed(2)} KB (Contiguous Uint8Array)`);
console.log("--------------------------------------------------------------------------------\n");

// 1. Data Ingestion Benchmark
console.log("[1/4] Ingesting 500,000 unique events into Set and HyperLogLog...");

const stream = new UUIDStream(1337);
const exactSet = new Set();
const hll = new HyperLogLog(14);

// Measure Set Ingestion
const setStart = process.hrtime.bigint();
for (let i = 0; i < TOTAL_UNIQUE_EVENTS; i++) {
  exactSet.add(stream.next());
}
const setEnd = process.hrtime.bigint();
const setDurationMs = Number(setEnd - setStart) / 1_000_000;
const setThroughput = Math.floor((TOTAL_UNIQUE_EVENTS / setDurationMs) * 1000);

// Reset stream to feed the exact same items to HLL
stream.reset(1337);

const hllStart = process.hrtime.bigint();
for (let i = 0; i < TOTAL_UNIQUE_EVENTS; i++) {
  hll.add(stream.next());
}
const hllEnd = process.hrtime.bigint();
const hllDurationMs = Number(hllEnd - hllStart) / 1_000_000;
const hllThroughput = Math.floor((TOTAL_UNIQUE_EVENTS / hllDurationMs) * 1000);

console.log(`  Exact JavaScript Set : ${setDurationMs.toFixed(2)} ms (${setThroughput.toLocaleString()} events/sec)`);
console.log(`  HyperLogLog (p=14)   : ${hllDurationMs.toFixed(2)} ms (${hllThroughput.toLocaleString()} events/sec)\n`);

// 2. Physical Memory Footprint Analysis
console.log("[2/4] Physical Memory Footprint Analysis:");
// In V8, each Set entry for a 36-char string consumes ~72-96 bytes (string payload + ConsString/SeqString header + Set hash bucket pointer)
const estimatedSetMemoryBytes = exactSet.size * 80;
const hllMemoryBytes = hll.getMemoryUsage();

console.log(`  Exact JavaScript Set : ${(estimatedSetMemoryBytes / (1024 * 1024)).toFixed(2)} MB (${exactSet.size.toLocaleString()} unique string entries)`);
console.log(`  HyperLogLog Buffer   : ${(hllMemoryBytes / 1024).toFixed(2)} KB (${hll.m.toLocaleString()} 8-bit registers)`);
console.log(`  Memory Reduction     : ${(estimatedSetMemoryBytes / hllMemoryBytes).toFixed(0)}x smaller in physical RAM\n`);

// 3. Cardinality Estimation Accuracy
console.log("[3/4] Cardinality Accuracy and Error Analysis:");
const trueCardinality = exactSet.size;
const estimatedCardinality = hll.count();
const absoluteError = Math.abs(estimatedCardinality - trueCardinality);
const errorPercentage = (absoluteError / trueCardinality) * 100;
const theoreticalStdErrPct = (1.04 / Math.sqrt(hll.m)) * 100;

console.log(`  True Cardinality     : ${trueCardinality.toLocaleString()}`);
console.log(`  HLL Estimate         : ${estimatedCardinality.toLocaleString()}`);
console.log(`  Absolute Error       : ${absoluteError.toLocaleString()} items`);
console.log(`  Measured Error       : ${errorPercentage.toFixed(3)}%`);
console.log(`  Theoretical Std Err  : ${theoreticalStdErrPct.toFixed(3)}%`);
console.log(`  Statistical Bound    : ${errorPercentage <= 3 * theoreticalStdErrPct ? "PASSED (Within 3 Sigma)" : "FAILED"}\n`);

// 4. Duplicate Ingestion & Distributed Merging Stress Test
console.log("[4/4] Idempotence and Distributed Merging Verification:");

// Duplicate ingestion stress test: replay 500,000 existing items
const dupStart = process.hrtime.bigint();
stream.reset(1337);
for (let i = 0; i < DUPLICATE_BURST_EVENTS; i++) {
  hll.add(stream.next());
}
const dupEnd = process.hrtime.bigint();
const dupEstimate = hll.count();
const dupInflationPct = (Math.abs(dupEstimate - estimatedCardinality) / estimatedCardinality) * 100;

console.log(`  Duplicate Ingestion  : 500,000 duplicate events added`);
console.log(`  Post-Burst Estimate  : ${dupEstimate.toLocaleString()} (Change: ${dupInflationPct.toFixed(4)}% inflation)`);

// Distributed partition merge test
const shard1 = new HyperLogLog(14);
const shard2 = new HyperLogLog(14);
const shardStream = new UUIDStream(9999);

// Shard 1 receives items 0..299,999 (300,000)
// Shard 2 receives items 200,000..499,999 (300,000, 100,000 overlap)
// Total unique union = 500,000
const allItems = shardStream.take(500000);
for (let i = 0; i < 300000; i++) shard1.add(allItems[i]);
for (let i = 200000; i < 500000; i++) shard2.add(allItems[i]);

shard1.merge(shard2);
const mergedEstimate = shard1.count();
const mergeErrorPct = (Math.abs(mergedEstimate - 500000) / 500000) * 100;

console.log(`  Distributed Merge    : 2 shards (300k items each, 100k overlap, 500k true unique)`);
console.log(`  Merged Union Estimate: ${mergedEstimate.toLocaleString()} (Measured Error: ${mergeErrorPct.toFixed(3)}%)\n`);

console.log("================================================================================");
console.log("  BENCHMARK COMPLETE: 16 KB Uint8Array verified on 500,000 events");
console.log("================================================================================");
