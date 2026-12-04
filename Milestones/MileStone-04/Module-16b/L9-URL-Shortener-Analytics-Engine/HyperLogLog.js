/**
 * HyperLogLog Cardinality Estimator backed by a contiguous Uint8Array (16.00 KB at p=14).
 */

import { murmur3_64 } from "./MurmurHash3.js";

export class HyperLogLog {
  constructor(p = 14) {
    if (p < 4 || p > 16) {
      throw new RangeError("Precision p must be an integer between 4 and 16");
    }

    this.p = p;
    this.m = 1 << p;
    this.registers = new Uint8Array(this.m);

    if (this.m === 16) {
      this.alpha = 0.673;
    } else if (this.m === 32) {
      this.alpha = 0.697;
    } else if (this.m === 64) {
      this.alpha = 0.709;
    } else {
      this.alpha = 0.7213 / (1 + 1.079 / this.m);
    }

    this.alphaMM = this.alpha * this.m * this.m;
  }

  _extractBucketAndRank(item) {
    const [h1, h2] = murmur3_64(item);

    const shift = 32 - this.p;
    const bucket = h1 >>> shift;

    const highRemainder = h1 & ((1 << shift) - 1);
    let clz;

    if (highRemainder !== 0) {
      clz = Math.clz32(highRemainder << this.p);
    } else {
      clz = shift + Math.clz32(h2);
    }

    return { bucket, rho: clz + 1 };
  }

  add(item) {
    const { bucket, rho } = this._extractBucketAndRank(item);
    if (rho > this.registers[bucket]) {
      this.registers[bucket] = rho;
    }
  }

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

    if (rawEstimate <= 2.5 * this.m && emptyRegisters > 0) {
      return Math.round(this.m * Math.log(this.m / emptyRegisters));
    }

    return Math.round(rawEstimate);
  }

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

  clear() {
    this.registers.fill(0);
  }

  getMemoryUsage() {
    return this.registers.byteLength;
  }

  getStandardError() {
    return 1.04 / Math.sqrt(this.m);
  }

  getRegister(index) {
    return this.registers[index];
  }
}

export default HyperLogLog;
