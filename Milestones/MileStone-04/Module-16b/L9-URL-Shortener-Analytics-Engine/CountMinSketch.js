/**
 * Count-Min Sketch Implementation with flat Uint32Array matrix
 * and Conservative Update (CMS-CU) heuristic.
 */

import { murmur3 } from "./MurmurHash3.js";

export class CountMinSketch {
  constructor(epsilon = 0.001, delta = 0.01, conservative = true) {
    if (epsilon <= 0 || epsilon >= 1) {
      throw new RangeError("Epsilon must be between 0 and 1 exclusive.");
    }
    if (delta <= 0 || delta >= 1) {
      throw new RangeError("Delta must be between 0 and 1 exclusive.");
    }

    this.epsilon = epsilon;
    this.delta = delta;
    this.conservative = Boolean(conservative);

    this.width = Math.ceil(Math.E / epsilon);
    this.depth = Math.ceil(Math.log(1.0 / delta));

    this.matrix = new Uint32Array(this.depth * this.width);
    this.seeds = new Uint32Array(this.depth);
    for (let r = 0; r < this.depth; r++) {
      this.seeds[r] = (Math.imul(r + 1, 0x9e3779b9) ^ 0x85ebca6b) >>> 0;
    }

    this.totalEvents = 0;
  }

  _getIndex(row, col) {
    return row * this.width + col;
  }

  _getCol(item, row) {
    return murmur3(item, this.seeds[row]) % this.width;
  }

  update(item, value = 1) {
    const key = String(item);
    const inc = Math.max(1, Math.floor(value));

    const cols = new Int32Array(this.depth);
    for (let r = 0; r < this.depth; r++) {
      cols[r] = this._getCol(key, r);
    }

    if (!this.conservative) {
      let minEst = 4294967295;
      for (let r = 0; r < this.depth; r++) {
        const idx = this._getIndex(r, cols[r]);
        this.matrix[idx] = (this.matrix[idx] + inc) >>> 0;
        if (this.matrix[idx] < minEst) {
          minEst = this.matrix[idx];
        }
      }
      this.totalEvents += inc;
      return minEst;
    }

    let minVal = 4294967295;
    for (let r = 0; r < this.depth; r++) {
      const idx = this._getIndex(r, cols[r]);
      const current = this.matrix[idx];
      if (current < minVal) {
        minVal = current;
      }
    }

    const targetVal = (minVal + inc) >>> 0;
    for (let r = 0; r < this.depth; r++) {
      const idx = this._getIndex(r, cols[r]);
      if (this.matrix[idx] < targetVal) {
        this.matrix[idx] = targetVal;
      }
    }

    this.totalEvents += inc;
    return targetVal;
  }

  query(item) {
    const key = String(item);
    let minVal = 4294967295;

    for (let r = 0; r < this.depth; r++) {
      const col = this._getCol(key, r);
      const idx = this._getIndex(r, col);
      const val = this.matrix[idx];
      if (val < minVal) {
        minVal = val;
      }
    }

    return minVal === 4294967295 ? 0 : minVal;
  }

  getMemoryUsage() {
    return this.matrix.byteLength;
  }

  clear() {
    this.matrix.fill(0);
    this.totalEvents = 0;
  }

  decay(shift = 1) {
    const s = Math.max(1, Math.floor(shift));
    const len = this.matrix.length;
    for (let i = 0; i < len; i++) {
      this.matrix[i] = this.matrix[i] >>> s;
    }
    this.totalEvents = this.totalEvents >>> s;
  }

  merge(other) {
    if (this.width !== other.width || this.depth !== other.depth) {
      throw new Error("Cannot merge CountMinSketches with differing dimensions.");
    }
    const len = this.matrix.length;
    for (let i = 0; i < len; i++) {
      this.matrix[i] = (this.matrix[i] + other.matrix[i]) >>> 0;
    }
    this.totalEvents += other.totalEvents;
  }
}

export default CountMinSketch;
