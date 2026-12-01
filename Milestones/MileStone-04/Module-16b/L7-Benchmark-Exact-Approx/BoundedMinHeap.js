/**
 * Bounded Min-Heap Implementation.
 * Maintains the Top-K items by frequency in O(log K) insertion and update time.
 * The root node always contains the item with the smallest frequency among the Top-K.
 * An internal Map tracks item indices in the heap array for O(1) lookup during updates.
 */

export class BoundedMinHeap {
  /**
   * @param {number} capacity Maximum number of elements to maintain (K)
   */
  constructor(capacity = 10) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.heap = []; // Array of { key: string, count: number }
    this.itemIndices = new Map(); // key -> heap array index
  }

  size() {
    return this.heap.length;
  }

  isEmpty() {
    return this.heap.length === 0;
  }

  /**
   * Returns the minimum item in the heap without removing it.
   * @returns {{ key: string, count: number } | null}
   */
  peek() {
    return this.heap.length > 0 ? this.heap[0] : null;
  }

  has(key) {
    return this.itemIndices.has(key);
  }

  getCount(key) {
    const idx = this.itemIndices.get(key);
    return idx !== undefined ? this.heap[idx].count : 0;
  }

  /**
   * Inserts or updates an item in the bounded min-heap.
   * @param {string} key Item key
   * @param {number} count Estimated frequency
   * @returns {boolean} True if the item is in the Top-K heap after operation
   */
  offer(key, count) {
    if (this.itemIndices.has(key)) {
      // Key already in heap: update count and restore heap property
      const idx = this.itemIndices.get(key);
      if (count > this.heap[idx].count) {
        this.heap[idx].count = count;
        this._siftDown(idx);
      }
      return true;
    }

    if (this.heap.length < this.capacity) {
      // Space available in heap
      const idx = this.heap.length;
      this.heap.push({ key, count });
      this.itemIndices.set(key, idx);
      this._siftUp(idx);
      return true;
    }

    // Heap is full: compare with minimum element at root
    if (count > this.heap[0].count) {
      const evictedKey = this.heap[0].key;
      this.itemIndices.delete(evictedKey);

      this.heap[0] = { key, count };
      this.itemIndices.set(key, 0);
      this._siftDown(0);
      return true;
    }

    return false; // Did not qualify for Top-K
  }

  /**
   * Returns all items currently in the heap, sorted from highest count to lowest count.
   * @returns {Array<{ key: string, count: number }>}
   */
  getTopK() {
    return [...this.heap].sort((a, b) => b.count - a.count);
  }

  clear() {
    this.heap = [];
    this.itemIndices.clear();
  }

  _swap(i, j) {
    const temp = this.heap[i];
    this.heap[i] = this.heap[j];
    this.heap[j] = temp;

    this.itemIndices.set(this.heap[i].key, i);
    this.itemIndices.set(this.heap[j].key, j);
  }

  _siftUp(idx) {
    let current = idx;
    while (current > 0) {
      const parent = (current - 1) >> 1;
      if (this.heap[current].count < this.heap[parent].count) {
        this._swap(current, parent);
        current = parent;
      } else {
        break;
      }
    }
  }

  _siftDown(idx) {
    let current = idx;
    const length = this.heap.length;

    while (true) {
      let smallest = current;
      const left = (current << 1) + 1;
      const right = left + 1;

      if (left < length && this.heap[left].count < this.heap[smallest].count) {
        smallest = left;
      }
      if (right < length && this.heap[right].count < this.heap[smallest].count) {
        smallest = right;
      }

      if (smallest !== current) {
        this._swap(current, smallest);
        current = smallest;
      } else {
        break;
      }
    }
  }
}

export default BoundedMinHeap;
