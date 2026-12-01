/**
 * Consolidated Test Suite: HyperLogLog Cardinality Estimator.
 * Validates uniform hashing, contiguous typed memory allocation, leading zero extraction,
 * LinearCounting small-cardinality fallback, theoretical error bounds, duplicate immunity,
 * and homomorphic distributed sketch merging.
 *
 * Execution:
 *   node --test test_hyperloglog.js
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { murmur3, murmur3_64 } from "./MurmurHash3.js";
import { UUIDStream } from "./uuidStream.js";
import { HyperLogLog } from "./HyperLogLog.js";

describe("Suite 1: MurmurHash3 64-Bit Uniformity and Independence", () => {
  it("should produce deterministic 64-bit unsigned hash pairs", () => {
    const [h1a, h2a] = murmur3_64("visitor-100", 0x12345678);
    const [h1b, h2b] = murmur3_64("visitor-100", 0x12345678);

    assert.equal(h1a, h1b, "h1 must be deterministic across identical inputs");
    assert.equal(h2a, h2b, "h2 must be deterministic across identical inputs");
    assert.ok(h1a >= 0 && h1a <= 4294967295, "h1 must be an unsigned 32-bit integer");
    assert.ok(h2a >= 0 && h2a <= 4294967295, "h2 must be an unsigned 32-bit integer");
  });

  it("should produce independent distributions between h1 and h2", () => {
    const [h1, h2] = murmur3_64("visitor-alpha", 42);
    assert.notEqual(h1, h2, "h1 and h2 must be pairwise independent");
  });

  it("should demonstrate bit avalanche on single-character variations", () => {
    const [h1a] = murmur3_64("visitor-session-a", 1337);
    const [h1b] = murmur3_64("visitor-session-b", 1337);

    let xor = (h1a ^ h1b) >>> 0;
    let flippedBits = 0;
    while (xor > 0) {
      flippedBits += xor & 1;
      xor >>>= 1;
    }
    assert.ok(flippedBits >= 8, `Single-character change should flip >= 8 bits (flipped: ${flippedBits})`);
  });
});

describe("Suite 2: Register Geometry and Contiguous Typed Memory Allocation", () => {
  it("should allocate exactly 2^p registers in a contiguous Uint8Array", () => {
    const p = 14;
    const hll = new HyperLogLog(p);

    assert.equal(hll.p, 14, "Precision p must equal 14");
    assert.equal(hll.m, 16384, "Register count m must equal 2^14 = 16,384");
    assert.ok(hll.registers instanceof Uint8Array, "Backing store must be a Uint8Array");
    assert.equal(hll.registers.length, 16384, "Register array length must be 16,384");
    assert.equal(hll.getMemoryUsage(), 16384, "Memory usage must be exactly 16,384 bytes (16.0 KB)");
    assert.equal(hll.registers.byteOffset, 0, "TypedArray must start at byte offset 0");
  });

  it("should throw RangeError for invalid precision parameters", () => {
    assert.throws(() => new HyperLogLog(3), RangeError);
    assert.throws(() => new HyperLogLog(17), RangeError);
    assert.throws(() => new HyperLogLog(0), RangeError);
  });

  it("should correctly calculate theoretical standard error", () => {
    const hll = new HyperLogLog(14);
    const expectedError = 1.04 / Math.sqrt(16384); // 1.04 / 128 = 0.008125 (0.8125%)
    assert.ok(Math.abs(hll.getStandardError() - expectedError) < 1e-6);
  });
});

describe("Suite 3: Bit Partitioning and Leading Zero Counting", () => {
  it("should extract bucket indices strictly within [0, m - 1]", () => {
    const hll = new HyperLogLog(14);
    const stream = new UUIDStream(42);

    for (let i = 0; i < 1000; i++) {
      const { bucket, rho } = hll._extractBucketAndRank(stream.next());
      assert.ok(bucket >= 0 && bucket < 16384, `Bucket index ${bucket} must be within [0, 16383]`);
      assert.ok(rho >= 1 && rho <= 51, `Rank ${rho} must be within [1, 51]`);
    }
  });

  it("should correctly count leading zeros and update registers with maximum rank", () => {
    const hll = new HyperLogLog(14);
    const item = "test-visitor-unique-123";
    const { bucket, rho } = hll._extractBucketAndRank(item);

    assert.equal(hll.getRegister(bucket), 0, "Initial register value must be zero");
    hll.add(item);
    assert.equal(hll.getRegister(bucket), rho, "Register must be updated to item rank");

    // Adding the exact same item again should leave register unchanged
    hll.add(item);
    assert.equal(hll.getRegister(bucket), rho, "Duplicate item must not alter register value");
  });
});

describe("Suite 4: Small-Cardinality Accuracy via LinearCounting Fallback", () => {
  it("should return zero for an empty sketch", () => {
    const hll = new HyperLogLog(14);
    assert.equal(hll.count(), 0, "Empty sketch must estimate 0 cardinality");
  });

  it("should accurately estimate small streams using LinearCounting", () => {
    const testCases = [10, 50, 100, 500, 1000, 5000];

    for (const N of testCases) {
      const hll = new HyperLogLog(14);
      const stream = new UUIDStream(N * 7);

      for (let i = 0; i < N; i++) {
        hll.add(stream.next());
      }

      const estimate = hll.count();
      const errorPct = (Math.abs(estimate - N) / N) * 100;

      assert.ok(
        errorPct < 3.0,
        `Small-range estimate for N=${N} (got: ${estimate}) exceeded 3% error (was: ${errorPct.toFixed(2)}%)`
      );
    }
  });
});

describe("Suite 5: Large-Stream Distinct Cardinality and Theoretical Error Bounds", () => {
  it("should estimate 50,000 unique items within theoretical standard error bounds", () => {
    const N = 50000;
    const hll = new HyperLogLog(14);
    const stream = new UUIDStream(101);

    for (let i = 0; i < N; i++) {
      hll.add(stream.next());
    }

    const estimate = hll.count();
    const errorRatio = Math.abs(estimate - N) / N;
    const stdErr = hll.getStandardError(); // 0.008125

    // In statistics, an estimate should comfortably fall within 3 standard errors (99.7% confidence)
    assert.ok(
      errorRatio < 3 * stdErr,
      `Estimate ${estimate} for N=${N} exceeded 3 standard deviations (error: ${(errorRatio * 100).toFixed(2)}%, max: ${(3 * stdErr * 100).toFixed(2)}%)`
    );
  });

  it("should estimate 100,000 unique items within theoretical standard error bounds", () => {
    const N = 100000;
    const hll = new HyperLogLog(14);
    const stream = new UUIDStream(202);

    for (let i = 0; i < N; i++) {
      hll.add(stream.next());
    }

    const estimate = hll.count();
    const errorRatio = Math.abs(estimate - N) / N;
    const stdErr = hll.getStandardError();

    assert.ok(
      errorRatio < 3 * stdErr,
      `Estimate ${estimate} for N=${N} exceeded 3 standard deviations (error: ${(errorRatio * 100).toFixed(2)}%)`
    );
  });
});

describe("Suite 6: Idempotence and Duplicate Ingestion Immunity", () => {
  it("should not inflate cardinality when the same items are repeatedly ingested", () => {
    const N = 5000;
    const REPEATS = 20;
    const hll = new HyperLogLog(14);
    const stream = new UUIDStream(303);

    const pool = stream.take(N);

    // Ingest the same 5,000 items 20 times (100,000 total events)
    for (let r = 0; r < REPEATS; r++) {
      for (let i = 0; i < N; i++) {
        hll.add(pool[i]);
      }
    }

    const estimate = hll.count();
    const errorPct = (Math.abs(estimate - N) / N) * 100;

    assert.ok(
      errorPct < 2.0,
      `100,000 events with 5,000 unique items estimated ${estimate} (error: ${errorPct.toFixed(2)}%)`
    );
  });
});

describe("Suite 7: Homomorphic Register Merging Across Partitions", () => {
  it("should accurately compute union cardinality across two merged sketches", () => {
    const hllA = new HyperLogLog(14);
    const hllB = new HyperLogLog(14);

    const stream = new UUIDStream(404);

    // Partition A has items 0 to 29,999 (30,000 items)
    // Partition B has items 20,000 to 49,999 (30,000 items, with 10,000 overlapping items)
    // Total unique items across both partitions: exactly 50,000 items
    const allItems = stream.take(50000);

    for (let i = 0; i < 30000; i++) {
      hllA.add(allItems[i]);
    }
    for (let i = 20000; i < 50000; i++) {
      hllB.add(allItems[i]);
    }

    // Merge Partition B into Partition A
    hllA.merge(hllB);

    const mergedEstimate = hllA.count();
    const errorRatio = Math.abs(mergedEstimate - 50000) / 50000;

    assert.ok(
      errorRatio < 3 * hllA.getStandardError(),
      `Merged estimate ${mergedEstimate} for true 50,000 unique items had error ${(errorRatio * 100).toFixed(2)}%`
    );
  });

  it("should throw Error when merging sketches with mismatched precision", () => {
    const hll14 = new HyperLogLog(14);
    const hll12 = new HyperLogLog(12);

    assert.throws(() => hll14.merge(hll12), /precision/);
  });
});
