/**
 * Top-K Heavy Hitters Streaming Tracker.
 * Integrates Count-Min Sketch (frequency estimation) with a Bounded Min-Heap (top ranking).
 * Updates top heavy hitters in O(log K) time per streaming event.
 */

import { CountMinSketch } from "./CountMinSketch.js";
import { BoundedMinHeap } from "./BoundedMinHeap.js";

export class TopKTracker {
  /**
   * @param {number} k Number of top frequent items to track (default 10)
   * @param {number} epsilon Sketch error margin (default 0.001)
   * @param {number} delta Sketch failure probability (default 0.01)
   * @param {boolean} conservative Use conservative update heuristic (default true)
   */
  constructor(k = 10, epsilon = 0.001, delta = 0.01, conservative = true) {
    this.k = Math.max(1, Math.floor(k));
    this.sketch = new CountMinSketch(epsilon, delta, conservative);
    this.heap = new BoundedMinHeap(this.k);
  }

  /**
   * Ingests a stream item, updates the frequency sketch, and updates the Top-K heap.
   * @param {string} item Stream item key
   * @param {number} value Increment count (default 1)
   * @returns {number} The updated point estimate for the item
   */
  process(item, value = 1) {
    const key = String(item);
    const est = this.sketch.update(key, value);
    this.heap.offer(key, est);
    return est;
  }

  /**
   * Returns the current Top-K heavy hitters sorted from highest to lowest frequency.
   * @returns {Array<{ key: string, count: number }>}
   */
  getTopK() {
    return this.heap.getTopK();
  }

  /**
   * Queries the estimated frequency count for any item in the stream.
   * @param {string} item Stream item key
   * @returns {number}
   */
  query(item) {
    return this.sketch.query(item);
  }

  /**
   * Clears both the underlying sketch and the Top-K heap.
   */
  clear() {
    this.sketch.clear();
    this.heap.clear();
  }

  /**
   * Returns physical memory allocated by the underlying sketch in bytes.
   * @returns {number}
   */
  getMemoryUsage() {
    return this.sketch.getMemoryUsage();
  }
}

export default TopKTracker;
