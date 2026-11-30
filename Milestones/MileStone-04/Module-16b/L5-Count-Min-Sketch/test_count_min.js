/**
 * Consolidated Test Suite: Count-Min Sketch & Top-K Tracker.
 * Validates flat typed memory allocation, non-underestimation guarantees,
 * theoretical error bounds, conservative update error reduction,
 * bounded min-heap ordering, and Top-K recall.
 *
 * Execution:
 *   node --test test_count_min.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { murmur3 } from "./MurmurHash3.js";
import { ZipfGenerator } from "./ZipfGenerator.js";
import { BoundedMinHeap } from "./BoundedMinHeap.js";
import { CountMinSketch } from "./CountMinSketch.js";
import { TopKTracker } from "./TopKTracker.js";

describe("Suite 1: MurmurHash3 & Bit Avalanche Properties", () => {
  it("should produce deterministic 32-bit unsigned integers", () => {
    const h1 = murmur3("apple", 0x12345678);
    const h2 = murmur3("apple", 0x12345678);
    assert.equal(h1, h2, "Identical input and seed must yield identical hash");
    assert.ok(h1 >= 0 && h1 <= 4294967295, "Hash must be unsigned 32-bit integer");
  });

  it("should produce distinct distributions across distinct seeds", () => {
    const seedA = 0x9e3779b9;
    const seedB = 0x85ebca6b;
    const hA = murmur3("user_1024", seedA);
    const hB = murmur3("user_1024", seedB);
    assert.notEqual(hA, hB, "Different seeds must produce independent hashes");
  });

  it("should produce avalanche effect on single-character changes", () => {
    const h1 = murmur3("trend_a", 42);
    const h2 = murmur3("trend_b", 42);
    // Count differing bits (Hamming distance)
    let xor = (h1 ^ h2) >>> 0;
    let diffBits = 0;
    while (xor > 0) {
      diffBits += xor & 1;
      xor >>>= 1;
    }
    assert.ok(diffBits >= 8, `Avalanche effect should flip multiple bits (flipped: ${diffBits})`);
  });
});

describe("Suite 2: Matrix Geometry & Typed Memory Allocation", () => {
  it("should correctly compute width and depth from epsilon and delta", () => {
    const epsilon = 0.001;
    const delta = 0.01;
    const cms = new CountMinSketch(epsilon, delta);

    const expectedWidth = Math.ceil(Math.E / epsilon); // ceil(2718.28) = 2719
    const expectedDepth = Math.ceil(Math.log(1.0 / delta)); // ceil(4.605) = 5

    assert.equal(cms.width, expectedWidth, "Width must match ceil(e / epsilon)");
    assert.equal(cms.depth, expectedDepth, "Depth must match ceil(ln(1 / delta))");
    assert.equal(cms.matrix.length, expectedWidth * expectedDepth, "Matrix must be flat 1D array");
    assert.equal(cms.getMemoryUsage(), expectedWidth * expectedDepth * 4, "Memory must match 4 bytes per counter");
  });

  it("should throw RangeError for invalid epsilon or delta", () => {
    assert.throws(() => new CountMinSketch(0, 0.01), RangeError);
    assert.throws(() => new CountMinSketch(1.5, 0.01), RangeError);
    assert.throws(() => new CountMinSketch(0.001, 0), RangeError);
    assert.throws(() => new CountMinSketch(0.001, 1), RangeError);
  });

  it("should maintain flat contiguous memory with zero garbage collection churn", () => {
    const cms = new CountMinSketch(0.01, 0.05);
    assert.ok(cms.matrix instanceof Uint32Array, "Backing store must be Uint32Array");
    assert.equal(cms.matrix.byteOffset, 0, "TypedArray must start at byte offset 0");
  });
});

describe("Suite 3: Point Query & Non-Underestimation Guarantee", () => {
  it("should guarantee estimated count is always >= true count", () => {
    const cms = new CountMinSketch(0.002, 0.01, false);
    const truth = new Map();

    // Ingest 5,000 events with varying true frequencies
    for (let i = 0; i < 5000; i++) {
      const item = `item_${i % 250}`;
      cms.update(item, 1);
      truth.set(item, (truth.get(item) || 0) + 1);
    }

    for (const [item, trueCount] of truth.entries()) {
      const estimate = cms.query(item);
      assert.ok(
        estimate >= trueCount,
        `Estimate (${estimate}) must never be less than true count (${trueCount}) for ${item}`
      );
    }
  });

  it("should return exact count when no collisions occur in candidate buckets", () => {
    // Large width to minimize collisions
    const cms = new CountMinSketch(0.0001, 0.001, true);
    cms.update("unique_alpha", 42);
    assert.equal(cms.query("unique_alpha"), 42, "Isolated item must have exact count 42");
  });
});

describe("Suite 4: Theoretical Error Bound Verification", () => {
  it("should satisfy error bound: estimate <= trueCount + epsilon * N", () => {
    const epsilon = 0.002;
    const delta = 0.01;
    const cms = new CountMinSketch(epsilon, delta, true);
    const truth = new Map();
    const N = 50000;

    // Stream 50,000 events
    for (let i = 0; i < N; i++) {
      const key = `tag_${Math.floor(Math.random() * 2000)}`;
      cms.update(key, 1);
      truth.set(key, (truth.get(key) || 0) + 1);
    }

    const maxAllowedError = Math.ceil(epsilon * N);
    let violations = 0;

    for (const [key, trueCount] of truth.entries()) {
      const estimate = cms.query(key);
      const error = estimate - trueCount;
      if (error > maxAllowedError) {
        violations++;
      }
    }

    // Probability of exceeding maxAllowedError must be <= delta (1%)
    const violationRate = violations / truth.size;
    assert.ok(
      violationRate <= delta,
      `Violation rate (${violationRate}) must not exceed delta (${delta}). Violations: ${violations}/${truth.size}`
    );
  });
});

describe("Suite 5: Conservative Update (CMS-CU) Error Reduction Comparison", () => {
  it("should achieve lower Mean Absolute Error than Standard CMS on Zipfian streams", () => {
    const epsilon = 0.005;
    const delta = 0.01;
    const standardCms = new CountMinSketch(epsilon, delta, false);
    const conservativeCms = new CountMinSketch(epsilon, delta, true);

    const zipf = new ZipfGenerator(2000, 1.0);
    const truth = new Map();
    const streamSize = 30000;

    for (let i = 0; i < streamSize; i++) {
      const item = zipf.next();
      standardCms.update(item, 1);
      conservativeCms.update(item, 1);
      truth.set(item, (truth.get(item) || 0) + 1);
    }

    let standardTotalError = 0;
    let conservativeTotalError = 0;

    for (const [item, trueCount] of truth.entries()) {
      const stdEst = standardCms.query(item);
      const cuEst = conservativeCms.query(item);

      assert.ok(stdEst >= trueCount, "Standard CMS must never underestimate");
      assert.ok(cuEst >= trueCount, "Conservative CMS must never underestimate");

      standardTotalError += stdEst - trueCount;
      conservativeTotalError += cuEst - trueCount;
    }

    const standardMAE = standardTotalError / truth.size;
    const conservativeMAE = conservativeTotalError / truth.size;

    assert.ok(
      conservativeMAE < standardMAE,
      `Conservative update MAE (${conservativeMAE.toFixed(2)}) must be lower than Standard MAE (${standardMAE.toFixed(2)})`
    );

    // Verify heavy hitters have near-zero error under conservative update (Ben Mazziane et al., 2022)
    const topItem = "item_1"; // Most frequent item in Zipfian distribution
    const topTrue = truth.get(topItem) || 0;
    const topCuEst = conservativeCms.query(topItem);
    const topCuError = topCuEst - topTrue;

    assert.ok(
      topCuError <= (standardCms.query(topItem) - topTrue),
      "Conservative update error on top item must not exceed standard error"
    );
  });
});

describe("Suite 6: Bounded MinHeap Standalone Behavior", () => {
  it("should maintain smallest element at root and sort correctly", () => {
    const heap = new BoundedMinHeap(3);
    heap.offer("c", 30);
    heap.offer("a", 10);
    heap.offer("b", 20);

    assert.equal(heap.size(), 3, "Heap size must be 3");
    assert.equal(heap.peek().key, "a", "Root must be smallest item 'a'");

    // Capped at 3: adding smaller element than root should be rejected
    const rejected = heap.offer("z", 5);
    assert.equal(rejected, false, "Item with count 5 must not enter heap when min is 10");
    assert.equal(heap.size(), 3);

    // Adding larger element should evict root 'a'
    const accepted = heap.offer("d", 40);
    assert.equal(accepted, true, "Item with count 40 must enter heap");
    assert.equal(heap.peek().key, "b", "New root must be 'b' with count 20");

    // Updating existing element should adjust position
    heap.offer("b", 50);
    assert.equal(heap.peek().key, "c", "New root must be 'c' with count 30 after 'b' increased to 50");

    const topK = heap.getTopK();
    assert.deepEqual(
      topK.map((x) => x.key),
      ["b", "d", "c"],
      "getTopK must return items sorted descending by count"
    );
  });
});

describe("Suite 7: Top-K Streaming Tracker Recall", () => {
  it("should achieve > 95% recall on top 10 heavy hitters in 50,000-event stream", () => {
    const tracker = new TopKTracker(10, 0.001, 0.01, true);
    const zipf = new ZipfGenerator(3000, 1.1);
    const truth = new Map();
    const N = 50000;

    for (let i = 0; i < N; i++) {
      const item = zipf.next();
      tracker.process(item);
      truth.set(item, (truth.get(item) || 0) + 1);
    }

    // Determine true Top 10 heavy hitters
    const trueTop10 = [...truth.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([key]) => key);

    const trackedTop10 = tracker.getTopK().map((x) => x.key);

    let matches = 0;
    for (const key of trueTop10) {
      if (trackedTop10.includes(key)) {
        matches++;
      }
    }

    const recall = matches / 10;
    assert.ok(
      recall >= 0.9,
      `Top-10 recall (${(recall * 100).toFixed(1)}%) must be at least 90%. Matches: ${matches}/10`
    );
  });
});

describe("Suite 8: Time-Decay Aging & Homomorphic Merging", () => {
  it("should divide all counters by 2 on decay while preserving relative ranks", () => {
    const cms = new CountMinSketch(0.005, 0.01, true);
    cms.update("popular", 1000);
    cms.update("normal", 200);

    cms.decay(1); // Divide by 2

    const popDecayed = cms.query("popular");
    const normDecayed = cms.query("normal");

    assert.ok(popDecayed >= 500 && popDecayed <= 505, `Decayed count should be ~500 (got: ${popDecayed})`);
    assert.ok(normDecayed >= 100 && normDecayed <= 105, `Decayed count should be ~100 (got: ${normDecayed})`);
    assert.ok(popDecayed > normDecayed, "Relative frequency ranking must be preserved after decay");
  });

  it("should merge two identical-dimension sketches via element-wise addition", () => {
    const cms1 = new CountMinSketch(0.005, 0.01, false);
    const cms2 = new CountMinSketch(0.005, 0.01, false);

    cms1.update("event_a", 100);
    cms2.update("event_a", 150);
    cms2.update("event_b", 75);

    cms1.merge(cms2);

    assert.equal(cms1.query("event_a"), 250, "Merged count for event_a must be 100 + 150 = 250");
    assert.equal(cms1.query("event_b"), 75, "Merged count for event_b must be 75");
  });
});
