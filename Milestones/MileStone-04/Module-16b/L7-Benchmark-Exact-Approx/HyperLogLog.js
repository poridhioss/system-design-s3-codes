/**
 * HyperLogLog Cardinality Estimator.
 * Estimates the number of distinct items in high-speed unbounded streams in fixed memory.
 *
 * Backed by a contiguous Uint8Array of m = 2^p registers.
 * Default precision p = 14 allocates 16,384 registers (exactly 16.0 KB).
 * Guarantees standard error of ~0.81% (1.04 / sqrt(m)).
 */

import { murmur3_64 } from "./MurmurHash3.js";

export class HyperLogLog {
  /**
   * @param {number} p - Precision parameter (4 <= p <= 16). Default is 14.
   */
  constructor(p = 14) {
    if (p < 4 || p > 16) {
      throw new RangeError("Precision p must be an integer between 4 and 16");
    }

    this.p = p;
    this.m = 1 << p;
    this.registers = new Uint8Array(this.m);

    // Flajolet bias correction constant alpha_m
    if (this.m === 16) {
      this.alpha = 0.673;
    } else if (this.m === 32) {
      this.alpha = 0.697;
    } else if (this.m === 64) {
      this.alpha = 0.709;
    } else {
      this.alpha = 0.7213 / (1 + 1.079 / this.m);
    }

    // Pre-computed multiplier: alpha_m * m^2
    this.alphaMM = this.alpha * this.m * this.m;
  }

  /**
   * Extracts the register bucket index and rank (leading zeros + 1).
   * Uses 64-bit MurmurHash3 and hardware Math.clz32.
   *
   * @param {string|number} item
   * @returns {{ bucket: number, rho: number }}
   */
  _extractBucketAndRank(item) {
    const [h1, h2] = murmur3_64(item);

    // 1. First p bits select the register bucket
    const shift = 32 - this.p;
    const bucket = h1 >>> shift;

    // 2. Remaining (32 - p) bits of h1 plus all 32 bits of h2 form the 50-bit test pattern
    const highRemainder = h1 & ((1 << shift) - 1);
    let clz;

    if (highRemainder !== 0) {
      clz = Math.clz32(highRemainder << this.p);
    } else {
      clz = shift + Math.clz32(h2);
    }

    // Rank is the number of leading zeros plus one
    const rho = clz + 1;

    return { bucket, rho };
  }

  /**
   * Adds an item to the sketch.
   * Idempotently updates the bucket register with the maximum observed rank.
   *
   * @param {string|number} item
   */
  add(item) {
    const { bucket, rho } = this._extractBucketAndRank(item);
    if (rho > this.registers[bucket]) {
      this.registers[bucket] = rho;
    }
  }

  /**
   * Computes the estimated distinct cardinality.
   * Uses harmonic mean variance reduction and LinearCounting small-range fallback.
   *
   * @returns {number} Estimated distinct count.
   */
  count() {
    let sumReciprocals = 0;
    let emptyRegisters = 0;

    for (let j = 0; j < this.m; j++) {
      const val = this.registers[j];
      sumReciprocals += Math.pow(2, -val);
      if (val === 0) {
        emptyRegisters++;
      }
    }

    const rawEstimate = this.alphaMM / sumReciprocals;

    // Small-range correction (LinearCounting fallback)
    if (rawEstimate <= 2.5 * this.m) {
      if (emptyRegisters > 0) {
        return Math.round(this.m * Math.log(this.m / emptyRegisters));
      }
    }

    return Math.round(rawEstimate);
  }

  /**
   * Merges another HyperLogLog sketch into this one.
   * Element-wise bitwise maximum union with zero error degradation.
   *
   * @param {HyperLogLog} other
   */
  merge(other) {
    if (this.p !== other.p) {
      throw new Error("Cannot merge HyperLogLog sketches with different precision parameters");
    }

    for (let j = 0; j < this.m; j++) {
      if (other.registers[j] > this.registers[j]) {
        this.registers[j] = other.registers[j];
      }
    }
  }

  /**
   * Returns physical memory usage in bytes.
   * @returns {number}
   */
  getMemoryUsage() {
    return this.registers.byteLength;
  }

  /**
   * Returns theoretical standard error.
   * @returns {number}
   */
  getStandardError() {
    return 1.04 / Math.sqrt(this.m);
  }

  /**
   * Returns the register value at a given bucket index.
   * @param {number} index
   * @returns {number}
   */
  getRegister(index) {
    return this.registers[index];
  }
}

export default HyperLogLog;
