/**
 * 1,000,000-Event Benchmark Evaluation:
 * Exact Map vs. Standard Count-Min Sketch vs. Conservative Update (CMS-CU).
 *
 * Verifies throughput, memory footprint, and the IEEE INFOCOM 2022 theoretical finding:
 * Heavy hitters experience near-zero estimation error under Conservative Updates.
 *
 * Execution:
 *   npm start
 */

import { ZipfGenerator } from "./ZipfGenerator.js";
import { CountMinSketch } from "./CountMinSketch.js";
import { TopKTracker } from "./TopKTracker.js";

const TOTAL_EVENTS = 1_000_000;
const UNIVERSE_SIZE = 20_000;
const ZIPF_ALPHA = 0.95; // Real-world web/search skew
const EPSILON = 0.001; // Width = ceil(e / 0.001) = 2,719
const DELTA = 0.01; // Depth = ceil(ln(1 / 0.01)) = 5
const TOP_K = 10;

console.log("================================================================================");
console.log("  COUNT-MIN SKETCH BENCHMARK (1,000,000 ZIPFIAN STREAM EVENTS)");
console.log("================================================================================");
console.log(`Stream Configuration:`);
console.log(`  Total Events       : ${TOTAL_EVENTS.toLocaleString()}`);
console.log(`  Universe Size (N)  : ${UNIVERSE_SIZE.toLocaleString()} distinct items`);
console.log(`  Zipfian Skew (a)   : ${ZIPF_ALPHA} (Power-Law Distribution)`);
console.log(`  Sketch Dimensions  : width=${Math.ceil(Math.E / EPSILON)}, depth=${Math.ceil(Math.log(1 / DELTA))}`);
console.log(`  Physical Memory    : ${(Math.ceil(Math.E / EPSILON) * Math.ceil(Math.log(1 / DELTA)) * 4 / 1024).toFixed(2)} KB (Flat Uint32Array)`);
console.log("--------------------------------------------------------------------------------\n");

// 1. Initialize data structures
const exactMap = new Map();
const standardCms = new CountMinSketch(EPSILON, DELTA, false);
const conservativeCms = new CountMinSketch(EPSILON, DELTA, true);
const topKTracker = new TopKTracker(TOP_K, EPSILON, DELTA, true);

// 2. Stream generation and ingestion
console.log("[1/3] Ingesting 1,000,000 events into data structures...");
const zipf = new ZipfGenerator(UNIVERSE_SIZE, ZIPF_ALPHA);

const startTime = process.hrtime.bigint();

for (let i = 0; i < TOTAL_EVENTS; i++) {
  const item = zipf.next();

  // Ingest into exact map
  exactMap.set(item, (exactMap.get(item) || 0) + 1);

  // Ingest into standard CMS
  standardCms.update(item, 1);

  // Ingest into conservative CMS
  conservativeCms.update(item, 1);

  // Ingest into Top-K tracker
  topKTracker.process(item, 1);
}

const endTime = process.hrtime.bigint();
const durationMs = Number(endTime - startTime) / 1_000_000;
const throughput = Math.floor((TOTAL_EVENTS / durationMs) * 1000);

console.log(`  Execution Time     : ${durationMs.toFixed(2)} ms`);
console.log(`  Aggregate Rate     : ${throughput.toLocaleString()} events/sec across all 4 pipelines\n`);

// 3. Memory Footprint Analysis
console.log("[2/3] Physical Memory Footprint Analysis:");
const roughMapMemoryBytes = exactMap.size * 96; // ~96 bytes per string key + pointer + V8 map entry
const sketchMemoryBytes = conservativeCms.getMemoryUsage();

console.log(`  Exact JavaScript Map : ${(roughMapMemoryBytes / (1024 * 1024)).toFixed(2)} MB (${exactMap.size.toLocaleString()} unique keys)`);
console.log(`  Count-Min Sketch     : ${(sketchMemoryBytes / 1024).toFixed(2)} KB (${conservativeCms.matrix.length.toLocaleString()} counters)`);
console.log(`  Memory Reduction     : ${(roughMapMemoryBytes / sketchMemoryBytes).toFixed(1)}x smaller in physical RAM\n`);

// 4. Accuracy & Heavy Hitters Comparison
console.log("[3/3] Accuracy Comparison: Top 10 Heavy Hitters (True vs Standard vs Conservative):");
console.log("--------------------------------------------------------------------------------");
console.log(
  "Rank | Key        | True Count | Std CMS Est | Std Error | CU CMS Est  | CU Error "
);
console.log("--------------------------------------------------------------------------------");

const sortedTruth = [...exactMap.entries()]
  .sort((a, b) => b[1] - a[1]);

const trueTop10 = sortedTruth.slice(0, TOP_K);

let stdTop10ErrorSum = 0;
let cuTop10ErrorSum = 0;

trueTop10.forEach(([key, trueCount], idx) => {
  const stdEst = standardCms.query(key);
  const cuEst = conservativeCms.query(key);

  const stdErr = stdEst - trueCount;
  const cuErr = cuEst - trueCount;

  stdTop10ErrorSum += stdErr;
  cuTop10ErrorSum += cuErr;

  const rankStr = String(idx + 1).padStart(4);
  const keyStr = key.padEnd(10);
  const trueStr = String(trueCount).padStart(10);
  const stdEstStr = String(stdEst).padStart(11);
  const stdErrStr = String(`+${stdErr}`).padStart(9);
  const cuEstStr = String(cuEst).padStart(11);
  const cuErrStr = String(`+${cuErr}`).padStart(8);

  console.log(`${rankStr} | ${keyStr} | ${trueStr} | ${stdEstStr} | ${stdErrStr} | ${cuEstStr} | ${cuErrStr}`);
});

console.log("--------------------------------------------------------------------------------");
console.log(`Top 10 Total Overestimation Error:`);
console.log(`  Standard CMS Error       : +${stdTop10ErrorSum.toLocaleString()} counts`);
console.log(`  Conservative CMS-CU Error: +${cuTop10ErrorSum.toLocaleString()} counts`);
const errorReduction = stdTop10ErrorSum > 0 
  ? (((stdTop10ErrorSum - cuTop10ErrorSum) / stdTop10ErrorSum) * 100).toFixed(1)
  : "0.0";
console.log(`  Error Reduction on Top 10: ${errorReduction}% reduction`);

// 5. Heavy Hitter Recall Evaluation
const trackerTop10 = topKTracker.getTopK();
const trueTop10Keys = new Set(trueTop10.map(([k]) => k));
let matches = 0;
for (const entry of trackerTop10) {
  if (trueTop10Keys.has(entry.key)) {
    matches++;
  }
}
const recall = ((matches / TOP_K) * 100).toFixed(1);

console.log(`\nHeavy Hitter Recall:`);
console.log(`  Top 10 Recall Rate       : ${recall}% (${matches}/${TOP_K} correct heavy hitters captured)`);
console.log("================================================================================\n");
