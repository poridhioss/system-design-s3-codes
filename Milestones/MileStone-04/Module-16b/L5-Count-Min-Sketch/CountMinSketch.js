/**
 * Count-Min Sketch Implementation.
 * Uses a single contiguous flat Uint32Array 2D matrix in row-major order: index = row * width + col.
 * Supports both Standard Update and Conservative Update (CMS-CU) heuristics.
 *
 * Parameters:
 *   epsilon (error margin): width = ceil(e / epsilon)
 *   delta (confidence): depth = ceil(ln(1 / delta))
 */

import { murmur3 } from "./MurmurHash3.js";

export class CountMinSketch {
  /**
   * @param {number} epsilon Maximum relative error margin (default 0.001)
   * @param {number} delta Failure probability threshold (default 0.01 -> 99% confidence)
   * @param {boolean} conservative Enable conservative update heuristic (default true)
   */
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

    // Compute dimensions according to classical Count-Min Sketch formulas
    this.width = Math.ceil(Math.E / epsilon);
    this.depth = Math.ceil(Math.log(1.0 / delta));

    // Allocate flat contiguous typed memory: depth * width 32-bit unsigned integers
    const totalCounters = this.depth * this.width;
    this.matrix = new Uint32Array(totalCounters);

    // Generate distinct 32-bit hash seeds for each row to guarantee pairwise independence
    this.seeds = new Uint32Array(this.depth);
    for (let r = 0; r < this.depth; r++) {
      // Deterministic, well-distributed 32-bit row seeds
      this.seeds[r] = (Math.imul(r + 1, 0x9e3779b9) ^ 0x85ebca6b) >>> 0;
    }

    // Keep track of total ingested events across the stream
    this.totalEvents = 0;
  }

  /**
   * Computes the flat 1D array index for a given row and column.
   * @param {number} row Row index (0 <= row < depth)
   * @param {number} col Column index (0 <= col < width)
   * @returns {number}
   */
  _getIndex(row, col) {
    return row * this.width + col;
  }

  /**
   * Computes the candidate column index for a row.
   * @param {string} item Item key
   * @param {number} row Row index
   * @returns {number}
   */
  _getCol(item, row) {
    return murmur3(item, this.seeds[row]) % this.width;
  }

  /**
   * Ingests an item into the sketch with an optional increment count.
   * @param {string} item Stream item key
   * @param {number} value Increment amount (default 1)
   * @returns {number} The updated point estimate for the item
   */
  update(item, value = 1) {
    const key = String(item);
    const inc = Math.max(1, Math.floor(value));

    // Pre-resolve candidate column indices across all rows
    const cols = new Int32Array(this.depth);
    for (let r = 0; r < this.depth; r++) {
      cols[r] = this._getCol(key, r);
    }

    if (!this.conservative) {
      // Standard Count-Min Sketch: increment all candidate row counters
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

    // Conservative Update Heuristic (CMS-CU):
    // 1. Find the current minimum estimate across all candidate row buckets
    let minVal = 4294967295;
    for (let r = 0; r < this.depth; r++) {
      const idx = this._getIndex(r, cols[r]);
      const current = this.matrix[idx];
      if (current < minVal) {
        minVal = current;
      }
    }

    // 2. Only update counters so their value reaches at least minVal + inc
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

  /**
   * Queries the estimated frequency count for an item.
   * Computes the minimum counter value across all independent rows:
   * estimate = min_{r=0}^{depth-1} matrix[r, hash_r(item)]
   * @param {string} item Stream item key
   * @returns {number} Estimated frequency count (never underestimates true count)
   */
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

  /**
   * Returns physical memory allocated for the matrix in bytes.
   * @returns {number}
   */
  getMemoryUsage() {
    return this.matrix.byteLength;
  }

  /**
   * Resets all counters and event counts to zero.
   */
  clear() {
    this.matrix.fill(0);
    this.totalEvents = 0;
  }

  /**
   * Time-decay aging mechanism: divides all counters by 2^shift using bitwise right-shift.
   * Halves older history while preserving relative frequency rankings.
   * @param {number} shift Number of bit positions to shift right (default 1 = divide by 2)
   */
  decay(shift = 1) {
    const s = Math.max(1, Math.floor(shift));
    const len = this.matrix.length;
    for (let i = 0; i < len; i++) {
      this.matrix[i] = this.matrix[i] >>> s;
    }
    this.totalEvents = this.totalEvents >>> s;
  }

  /**
   * Merges another Count-Min Sketch into this one via element-wise addition.
   * Requires identical dimensions (width, depth) and identical seeds.
   * @param {CountMinSketch} other
   */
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
