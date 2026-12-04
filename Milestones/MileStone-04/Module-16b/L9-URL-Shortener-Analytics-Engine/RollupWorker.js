/**
 * RollupWorker.js - Asynchronous Dirty-Tracking Aggregator & O(1) Cache Manager
 *
 * Mitigates the O(N) read-amplification penalty of sharded counters by tracking
 * active dirty counter IDs, pipelining scatter-gather MGET reads across only
 * recently modified IDs, and caching pre-aggregated sums into O(1) total keys.
 */

export class RollupWorker {
  /**
   * @param {Object} shardedCounter - ShardedCounter instance
   * @param {Object} redisClient - Active ioredis client instance
   * @param {Object} [options]
   */
  constructor(shardedCounter, redisClient, options = {}) {
    if (!shardedCounter || !redisClient) {
      throw new Error("RollupWorker requires both a ShardedCounter and an active Redis client.");
    }
    this.counter = shardedCounter;
    this.redis = redisClient;
    this.intervalMs = options.intervalMs || 1000;
    this.keyPrefix = options.keyPrefix || shardedCounter.keyPrefix || "l9:counter";
    this.trackedIds = new Set(options.trackedIds || []);
    this.dirtyIds = new Set();
    this.timer = null;
    this.isRunning = false;
    this.isRollingUp = false;
  }

  getTotalKey(id) {
    return `${this.keyPrefix}:${id}:total`;
  }

  track(id) {
    this.trackedIds.add(id);
  }

  untrack(id) {
    this.trackedIds.delete(id);
    this.dirtyIds.delete(id);
  }

  /**
   * Flags a counter ID as modified so the next background tick rolls it up.
   * @param {string} id
   */
  markDirty(id) {
    this.trackedIds.add(id);
    this.dirtyIds.add(id);
  }

  /**
   * Computes and caches the sum for one counter ID.
   * @param {string} id
   * @returns {Promise<number>}
   */
  async rollup(id) {
    const total = await this.counter.getExactCount(id);
    await this.redis.set(this.getTotalKey(id), total);
    this.dirtyIds.delete(id);
    return total;
  }

  /**
   * Aggregates and caches an arbitrary batch of counter IDs in two pipelined round trips:
   * 1. One pipelined MGET batch across all shards of the target IDs.
   * 2. One pipelined SET batch updating counter:{id}:total keys.
   *
   * @param {string[]} ids
   * @returns {Promise<Record<string, number>>}
   */
  async _rollupIdsBatched(ids) {
    if (!ids || ids.length === 0) {
      return {};
    }

    const readPipe = this.redis.pipeline();
    for (const id of ids) {
      const shardKeys = new Array(this.counter.numShards);
      for (let s = 0; s < this.counter.numShards; s++) {
        shardKeys[s] = this.counter.getShardKey(id, s);
      }
      readPipe.mget(...shardKeys);
    }

    const readResults = await readPipe.exec();
    const totals = {};
    const writePipe = this.redis.pipeline();

    for (let idx = 0; idx < ids.length; idx++) {
      const id = ids[idx];
      const [err, values] = readResults[idx];
      if (err) {
        throw err;
      }

      let sum = 0;
      if (Array.isArray(values)) {
        for (const val of values) {
          if (val !== null) {
            sum += Number(val);
          }
        }
      }
      totals[id] = sum;
      writePipe.set(this.getTotalKey(id), sum);
    }

    const writeResults = await writePipe.exec();
    for (const [err] of writeResults) {
      if (err) {
        throw err;
      }
    }

    return totals;
  }

  /**
   * Rolls up only links modified since the last tick using a single-flight guard.
   * Avoids scanning thousands of untouched cold links every second.
   *
   * @returns {Promise<Record<string, number>>}
   */
  async rollupDirty() {
    if (this.isRollingUp || this.dirtyIds.size === 0) {
      return {};
    }

    this.isRollingUp = true;
    const snapshot = Array.from(this.dirtyIds);
    this.dirtyIds.clear();

    try {
      return await this._rollupIdsBatched(snapshot);
    } catch (err) {
      for (const id of snapshot) {
        this.dirtyIds.add(id);
      }
      throw err;
    } finally {
      this.isRollingUp = false;
    }
  }

  /**
   * Rolls up all tracked counter IDs via batched pipelines.
   * @returns {Promise<Record<string, number>>}
   */
  async rollupAll() {
    if (this.isRollingUp || this.trackedIds.size === 0) {
      return {};
    }

    this.isRollingUp = true;
    const allIds = Array.from(this.trackedIds);
    this.dirtyIds.clear();

    try {
      return await this._rollupIdsBatched(allIds);
    } finally {
      this.isRollingUp = false;
    }
  }

  start() {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;

    this.timer = setInterval(async () => {
      try {
        await this.rollupDirty();
      } catch (err) {
        console.error("[RollupWorker Error]:", err.message);
      }
    }, this.intervalMs);

    if (this.timer.unref) {
      this.timer.unref();
    }
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
  }

  /**
   * Fast O(1) single-key read from the cached rollup total.
   * @param {string} id
   * @returns {Promise<number>}
   */
  async getCachedTotal(id) {
    const cached = await this.redis.get(this.getTotalKey(id));
    return cached !== null ? Number(cached) : 0;
  }

  /**
   * Reads cached rollup totals for multiple IDs in a single MGET round trip.
   * @param {string[]} ids
   * @returns {Promise<Map<string, number>>}
   */
  async getCachedTotals(ids) {
    const map = new Map();
    if (!ids || ids.length === 0) {
      return map;
    }

    const keys = ids.map((id) => this.getTotalKey(id));
    const values = await this.redis.mget(...keys);
    for (let i = 0; i < ids.length; i++) {
      map.set(ids[i], values[i] !== null ? Number(values[i]) : 0);
    }
    return map;
  }

  /**
   * Forces an immediate rollup calculation for read-your-writes synchronization.
   * @param {string} id
   * @returns {Promise<number>}
   */
  async syncNow(id) {
    return await this.rollup(id);
  }
}

export default RollupWorker;
