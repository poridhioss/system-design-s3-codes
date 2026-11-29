/**
 * RollupWorker.js - Asynchronous Background Aggregator & Cache Manager
 *
 * Mitigates the O(N) read-amplification penalty of sharded counters by
 * periodically pre-aggregating shard sums into an O(1) cached total key.
 */

export class RollupWorker {
  /**
   * Initializes the background rollup worker.
   *
   * @param {Object} shardedCounter - Instance of ShardedCounter to read from
   * @param {Object} redisClient - Active ioredis client instance to write cached total to
   * @param {Object} options - Configuration options (intervalMs, keyPrefix, trackedIds)
   */
  constructor(shardedCounter, redisClient, options = {}) {
    if (!shardedCounter || !redisClient) {
      throw new Error("RollupWorker requires both a ShardedCounter and an active Redis client.");
    }
    this.counter = shardedCounter;
    this.redis = redisClient;
    this.intervalMs = options.intervalMs || 1000;
    this.keyPrefix = options.keyPrefix || "counter";
    this.trackedIds = new Set(options.trackedIds || []);
    this.timer = null;
    this.isRunning = false;
  }

  /**
   * Generates the Redis key name for the cached total count.
   *
   * @param {string} id - Counter identifier
   * @returns {string} Formatted cached total key name
   */
  getTotalKey(id) {
    return `${this.keyPrefix}:${id}:total`;
  }

  /**
   * Registers a counter ID for periodic background rollup aggregation.
   *
   * @param {string} id - Counter identifier
   */
  track(id) {
    this.trackedIds.add(id);
  }

  /**
   * Unregisters a counter ID from background aggregation.
   *
   * @param {string} id - Counter identifier
   */
  untrack(id) {
    this.trackedIds.delete(id);
  }

  /**
   * Challenge 3: Asynchronous Background Rollup
   * Aggregates all shard counts for a given counter and caches the sum.
   *
   * @param {string} id - Counter identifier
   * @returns {Promise<number>} Aggregated count written to cache
   */
  async rollup(id) {
    const total = await this.counter.getExactCount(id);
    const key = this.getTotalKey(id);
    await this.redis.set(key, total);
    return total;
  }

  /**
   * Runs rollup aggregation across all currently tracked counter IDs.
   *
   * @returns {Promise<Record<string, number>>} Map of counter ID to aggregated count
   */
  async rollupAll() {
    const results = {};
    for (const id of this.trackedIds) {
      results[id] = await this.rollup(id);
    }
    return results;
  }

  /**
   * Starts the background rollup interval loop.
   */
  start() {
    if (this.isRunning) return;
    this.isRunning = true;

    this.timer = setInterval(async () => {
      try {
        await this.rollupAll();
      } catch (err) {
        console.error("[RollupWorker Error]:", err.message);
      }
    }, this.intervalMs);

    // Prevent the background interval from holding the Node.js event loop open during shutdown
    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  /**
   * Stops the background rollup interval loop.
   */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
  }

  /**
   * High-Performance Fast-Path Read (O(1))
   * Reads the pre-aggregated count directly from the rollup cache key.
   *
   * @param {string} id - Counter identifier
   * @returns {Promise<number>} Cached count, or 0 if uninitialized
   */
  async getCachedTotal(id) {
    const key = this.getTotalKey(id);
    const cached = await this.redis.get(key);
    return cached !== null ? Number(cached) : 0;
  }

  /**
   * On-Demand Immediate Synchronization
   * Forces an immediate rollup aggregation for read-your-writes consistency.
   *
   * @param {string} id - Counter identifier
   * @returns {Promise<number>} Freshly aggregated count
   */
  async syncNow(id) {
    return await this.rollup(id);
  }
}
