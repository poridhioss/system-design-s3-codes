/**
 * Zipfian Distribution Stream Generator.
 * Simulates skewed power-law distributions typical of real-world internet traffic,
 * search queries, hashtag trends, and cache request streams.
 *
 * Probability of item with rank k (1 <= k <= n):
 * P(k) = (1 / k^alpha) / sum_{i=1}^n (1 / i^alpha)
 */

export class ZipfGenerator {
  /**
   * @param {number} n Universe size (total distinct items, default 10,000)
   * @param {number} alpha Skew parameter (default 0.9; typical web traffic is 0.8 - 1.2)
   * @param {string} prefix Key prefix for generated item strings (default "item_")
   */
  constructor(n = 10000, alpha = 0.9, prefix = "item_") {
    this.n = Math.max(1, Math.floor(n));
    this.alpha = alpha;
    this.prefix = prefix;

    // Precompute Cumulative Distribution Function (CDF) for O(log n) binary search sampling
    this.cdf = new Float64Array(this.n);
    let sum = 0.0;
    for (let i = 1; i <= this.n; i++) {
      sum += 1.0 / Math.pow(i, this.alpha);
      this.cdf[i - 1] = sum;
    }

    // Normalize CDF to [0, 1]
    const total = this.cdf[this.n - 1];
    for (let i = 0; i < this.n; i++) {
      this.cdf[i] /= total;
    }
  }

  /**
   * Samples a single item rank according to the Zipf distribution.
   * Uses binary search over precomputed CDF: O(log n) time per sample.
   * @returns {number} Rank between 1 and n
   */
  sampleRank() {
    const u = Math.random();
    let low = 0;
    let high = this.n - 1;

    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.cdf[mid] >= u) {
        high = mid;
      } else {
        low = mid + 1;
      }
    }

    return low + 1; // 1-indexed rank
  }

  /**
   * Returns a string key for the sampled item (e.g. "item_1", "item_42").
   * Rank 1 is the most frequent item (heavy hitter).
   * @returns {string}
   */
  next() {
    return this.prefix + this.sampleRank();
  }

  /**
   * Generates a batch of stream items.
   * @param {number} count Number of events to generate
   * @returns {string[]}
   */
  generateBatch(count) {
    const batch = new Array(count);
    for (let i = 0; i < count; i++) {
      batch[i] = this.next();
    }
    return batch;
  }
}

export default ZipfGenerator;
