/**
 * RingBuffer.js - Fixed-Capacity Circular Event Buffer
 *
 * Stores incoming telemetry objects inside a pre-allocated fixed-size array
 * with wrapping writePtr and readPtr indices for O(1) enqueue and dequeue.
 * Explicitly clears vacated slots to undefined so V8 garbage collection can
 * reclaim processed event objects promptly during low-traffic lulls.
 */

const VALID_OVERFLOW_POLICIES = new Set(["drop-oldest", "drop-newest"]);

export class RingBuffer {
  /**
   * @param {number} [capacity=4096] Fixed slot capacity (positive integer)
   * @param {Object} [options]
   * @param {"drop-oldest"|"drop-newest"} [options.overflowPolicy="drop-oldest"]
   */
  constructor(capacity = 4096, options = {}) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`Capacity must be a positive integer, received: ${capacity}`);
    }

    const overflowPolicy = options.overflowPolicy ?? "drop-oldest";
    if (!VALID_OVERFLOW_POLICIES.has(overflowPolicy)) {
      throw new RangeError(
        `Invalid overflowPolicy "${overflowPolicy}". Expected "drop-oldest" or "drop-newest".`
      );
    }

    this.capacity = capacity;
    this.overflowPolicy = overflowPolicy;

    // Pre-fill all slots with undefined so the backing array avoids holey elements
    this.slots = new Array(this.capacity).fill(undefined);

    this.writePtr = 0;
    this.readPtr = 0;
    this.size = 0;

    this.enqueuedCount = 0;
    this.dequeuedCount = 0;
    this.droppedOldest = 0;
    this.droppedNewest = 0;
    this.peakSize = 0;
  }

  /**
   * Inserts an event into the ring buffer in O(1) time.
   * Handles full-buffer backpressure using the configured overflow policy.
   *
   * @param {*} item Event object to buffer (must not be undefined)
   * @returns {boolean} True if buffered, false if shed under drop-newest
   */
  enqueue(item) {
    if (item === undefined) {
      throw new TypeError("Cannot enqueue undefined into RingBuffer");
    }

    if (this.size === this.capacity) {
      if (this.overflowPolicy === "drop-newest") {
        this.droppedNewest++;
        return false;
      }

      // Overwrite oldest unread event at readPtr/writePtr and advance both pointers
      this.slots[this.writePtr] = item;
      this.writePtr = (this.writePtr + 1) % this.capacity;
      this.readPtr = (this.readPtr + 1) % this.capacity;
      this.droppedOldest++;
      this.enqueuedCount++;
      return true;
    }

    this.slots[this.writePtr] = item;
    this.writePtr = (this.writePtr + 1) % this.capacity;
    this.size++;
    this.enqueuedCount++;

    if (this.size > this.peakSize) {
      this.peakSize = this.size;
    }

    return true;
  }

  /**
   * Removes and returns the oldest event in O(1) time.
   * Clears the read slot to undefined so V8 can reclaim popped objects.
   *
   * @returns {*|undefined}
   */
  dequeue() {
    if (this.size === 0) {
      return undefined;
    }

    const item = this.slots[this.readPtr];
    this.slots[this.readPtr] = undefined;
    this.readPtr = (this.readPtr + 1) % this.capacity;
    this.size--;
    this.dequeuedCount++;

    return item;
  }

  /**
   * Drains up to maxCount events in FIFO order, clearing every vacated slot.
   *
   * @param {number} [maxCount=this.size]
   * @returns {Array<*>}
   */
  drainBatch(maxCount = this.size) {
    const requested = Number.isFinite(maxCount) ? Math.floor(maxCount) : this.size;
    const count = Math.min(this.size, Math.max(0, requested));
    if (count === 0) {
      return [];
    }

    const batch = new Array(count);
    for (let i = 0; i < count; i++) {
      batch[i] = this.dequeue();
    }
    return batch;
  }

  /**
   * Inspects the oldest pending event without removing it.
   * @returns {*|undefined}
   */
  peek() {
    return this.size === 0 ? undefined : this.slots[this.readPtr];
  }

  isFull() {
    return this.size === this.capacity;
  }

  isEmpty() {
    return this.size === 0;
  }

  clear() {
    this.slots.fill(undefined);
    this.writePtr = 0;
    this.readPtr = 0;
    this.size = 0;
  }

  getStats() {
    return {
      capacity: this.capacity,
      size: this.size,
      peakSize: this.peakSize,
      utilizationPct: Number(((this.size / this.capacity) * 100).toFixed(2)),
      overflowPolicy: this.overflowPolicy,
      enqueuedCount: this.enqueuedCount,
      dequeuedCount: this.dequeuedCount,
      droppedOldest: this.droppedOldest,
      droppedNewest: this.droppedNewest,
      totalDropped: this.droppedOldest + this.droppedNewest
    };
  }
}

export default RingBuffer;
