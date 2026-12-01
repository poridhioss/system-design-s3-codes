/**
 * High-Speed Visitor Stream Generator.
 * Generates deterministic and high-throughput unique visitor UUIDs for testing and benchmarking.
 */

export class UUIDStream {
  /**
   * @param {number} seed - Deterministic seed for PRNG.
   */
  constructor(seed = 1337) {
    this.state = seed >>> 0;
    this.index = 0;
  }

  /**
   * Fast 32-bit Mulberry32 PRNG.
   * Returns a 32-bit unsigned integer.
   */
  _nextUint32() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  }

  /**
   * Generates a 36-character UUID string.
   * Format: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
   */
  next() {
    this.index++;
    const p1 = this._nextUint32().toString(16).padStart(8, "0");
    const p2 = (this._nextUint32() & 0xffff).toString(16).padStart(4, "0");
    const p3 = ((this._nextUint32() & 0x0fff) | 0x4000).toString(16).padStart(4, "0");
    const p4 = ((this._nextUint32() & 0x3fff) | 0x8000).toString(16).padStart(4, "0");
    const p5 = this._nextUint32().toString(16).padStart(8, "0") + 
               this._nextUint32().toString(16).padStart(4, "0");

    return `${p1}-${p2}-${p3}-${p4}-${p5}`;
  }

  /**
   * Generates an array of N unique UUID strings.
   * @param {number} count
   * @returns {string[]}
   */
  take(count) {
    const list = new Array(count);
    for (let i = 0; i < count; i++) {
      list[i] = this.next();
    }
    return list;
  }

  /**
   * Resets the stream state to initial seed.
   */
  reset(seed = 1337) {
    this.state = seed >>> 0;
    this.index = 0;
  }
}

export default UUIDStream;
