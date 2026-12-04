/**
 * Bounded Min-Heap Implementation.
 * Maintains the Top-K items by frequency in O(log K) time.
 */

export class BoundedMinHeap {
  constructor(capacity = 10) {
    this.capacity = Math.max(1, Math.floor(capacity));
    this.heap = [];
    this.itemIndices = new Map();
  }

  size() {
    return this.heap.length;
  }

  isEmpty() {
    return this.heap.length === 0;
  }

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

  offer(key, count) {
    if (this.itemIndices.has(key)) {
      const idx = this.itemIndices.get(key);
      if (count > this.heap[idx].count) {
        this.heap[idx].count = count;
        this._siftDown(idx);
      }
      return true;
    }

    if (this.heap.length < this.capacity) {
      const idx = this.heap.length;
      this.heap.push({ key, count });
      this.itemIndices.set(key, idx);
      this._siftUp(idx);
      return true;
    }

    if (count > this.heap[0].count) {
      const evictedKey = this.heap[0].key;
      this.itemIndices.delete(evictedKey);

      this.heap[0] = { key, count };
      this.itemIndices.set(key, 0);
      this._siftDown(0);
      return true;
    }

    return false;
  }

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
