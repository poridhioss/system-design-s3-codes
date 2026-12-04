/**
 * Top-K Heavy Hitters Streaming Tracker.
 * Pairs Count-Min Sketch frequency estimation with a Bounded Min-Heap.
 */

import { CountMinSketch } from "./CountMinSketch.js";
import { BoundedMinHeap } from "./BoundedMinHeap.js";

export class TopKTracker {
  constructor(k = 10, epsilon = 0.001, delta = 0.01, conservative = true) {
    this.k = Math.max(1, Math.floor(k));
    this.sketch = new CountMinSketch(epsilon, delta, conservative);
    this.heap = new BoundedMinHeap(this.k);
  }

  process(item, value = 1) {
    const key = String(item);
    const est = this.sketch.update(key, value);
    this.heap.offer(key, est);
    return est;
  }

  getTopK() {
    return this.heap.getTopK();
  }

  query(item) {
    return this.sketch.query(item);
  }

  clear() {
    this.sketch.clear();
    this.heap.clear();
  }

  getMemoryUsage() {
    return this.sketch.getMemoryUsage();
  }
}

export default TopKTracker;
