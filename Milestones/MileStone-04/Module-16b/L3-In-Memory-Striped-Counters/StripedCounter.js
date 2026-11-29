/**
 * StripedCounter.js
 * 
 * Thread-safe multi-slot in-memory counter using SharedArrayBuffer and Atomics.
 * Partitions writes across N isolated 32-bit slots with cache-line stride padding
 * to eliminate CPU cache-line bouncing, false sharing, and memory bus contention.
 */

export class StripedCounter {
  /**
   * Initializes a new StripedCounter instance.
   * 
   * @param {number} [slots=16] Number of isolated counter slots (must be >= 1).
   * @param {number} [stride=16] Element spacing between slots to prevent false sharing
   *                             (default: 16 elements = 64 bytes, matching CPU cache line size).
   * @param {SharedArrayBuffer} [sharedBuffer] Optional pre-allocated SharedArrayBuffer.
   */
  constructor(slots = 16, stride = 16, sharedBuffer = null) {
    if (!Number.isInteger(slots) || slots < 1) {
      throw new RangeError(`Slot count must be a positive integer, received: ${slots}`);
    }
    if (!Number.isInteger(stride) || stride < 1) {
      throw new RangeError(`Stride must be a positive integer, received: ${stride}`);
    }

    this.slots = slots;
    this.stride = stride;
    this.totalElements = this.slots * this.stride;
    const requiredBytes = this.totalElements * Uint32Array.BYTES_PER_ELEMENT;

    if (sharedBuffer) {
      if (!(sharedBuffer instanceof SharedArrayBuffer)) {
        throw new TypeError('Provided buffer must be an instance of SharedArrayBuffer');
      }
      if (sharedBuffer.byteLength < requiredBytes) {
        throw new RangeError(
          `Provided buffer size (${sharedBuffer.byteLength} bytes) is smaller than required (${requiredBytes} bytes)`
        );
      }
      this.buffer = sharedBuffer;
    } else {
      this.buffer = new SharedArrayBuffer(requiredBytes);
    }

    this.view = new Uint32Array(this.buffer, 0, this.totalElements);
  }

  /**
   * Increments a slot atomically by 1.
   * Routes to a dedicated slot based on threadId if provided,
   * or selects a random slot to evenly distribute anonymous write traffic.
   * 
   * @param {number} [threadId] Optional worker thread identifier for hash striping.
   * @returns {number} The previous value of the incremented slot.
   */
  increment(threadId) {
    const slotIndex = this._resolveSlot(threadId);
    const elementIndex = slotIndex * this.stride;
    return Atomics.add(this.view, elementIndex, 1);
  }

  /**
   * Adds an arbitrary positive integer amount to a slot atomically.
   * 
   * @param {number} amount Positive integer amount to add.
   * @param {number} [threadId] Optional worker thread identifier.
   * @returns {number} The previous value of the updated slot.
   */
  add(amount, threadId) {
    if (!Number.isInteger(amount) || amount < 0) {
      throw new RangeError(`Amount must be a non-negative integer, received: ${amount}`);
    }
    const slotIndex = this._resolveSlot(threadId);
    const elementIndex = slotIndex * this.stride;
    return Atomics.add(this.view, elementIndex, amount);
  }

  /**
   * Calculates the global total by executing a scatter-gather traversal
   * across all N slots using atomic load operations.
   * 
   * @returns {number} Aggregated global counter value.
   */
  getCount() {
    let total = 0;
    for (let i = 0; i < this.slots; i++) {
      total += Atomics.load(this.view, i * this.stride);
    }
    return total;
  }

  /**
   * Resets all counter slots to zero atomically.
   */
  reset() {
    for (let i = 0; i < this.slots; i++) {
      Atomics.store(this.view, i * this.stride, 0);
    }
  }

  /**
   * Returns a snapshot array showing the current count of each individual slot.
   * 
   * @returns {number[]} Array containing the counts across all slots.
   */
  getSlotBreakdown() {
    const breakdown = new Array(this.slots);
    for (let i = 0; i < this.slots; i++) {
      breakdown[i] = Atomics.load(this.view, i * this.stride);
    }
    return breakdown;
  }

  /**
   * Resolves the target slot index using either threadId hashing or random selection.
   * 
   * @private
   * @param {number} [threadId]
   * @returns {number} Valid slot index in range [0, this.slots - 1].
   */
  _resolveSlot(threadId) {
    if (threadId !== undefined && Number.isInteger(threadId)) {
      return Math.abs(threadId) % this.slots;
    }
    return Math.floor(Math.random() * this.slots);
  }
}
