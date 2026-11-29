/**
 * ShardedCounter.js - Distributed Striped Counter over Redis
 *
 * Partitions high-velocity writes across N isolated Redis keys to prevent
 * single-threaded event loop saturation, and aggregates total counts via
 * scatter-gather MGET operations.
 */

export class ShardedCounter {
  /**
   * Initializes the distributed sharded counter.
   *
   * @param {Object} redisClient - Active ioredis client instance
   * @param {Object} options - Configuration options (numShards, keyPrefix)
   */
  constructor(redisClient, options = {}) {
    if (!redisClient) {
      throw new Error("ShardedCounter requires an active Redis client instance.");
    }
    this.redis = redisClient;
    this.numShards = options.numShards || 16;
    this.keyPrefix = options.keyPrefix || "counter";
  }

  /**
   * Generates the Redis key name for a specific counter shard.
   *
   * @param {string} id - Counter identifier
   * @param {number} shardIndex - Index of the shard (0 to numShards - 1)
   * @returns {string} Formatted Redis key name
   */
  getShardKey(id, shardIndex) {
    return `${this.keyPrefix}:${id}:shard_${shardIndex}`;
  }

  /**
   * Challenge 1: Distributed Write Striping
   * Selects a random shard key and atomically increments it.
   *
   * @param {string} id - Counter identifier
   * @param {number} delta - Amount to increment by (default 1)
   * @returns {Promise<number>} New shard value returned by Redis
   */
  async increment(id, delta = 1) {
    const shardIndex = Math.floor(Math.random() * this.numShards);
    const key = this.getShardKey(id, shardIndex);
    return await this.redis.incrby(key, delta);
  }

  /**
   * High-throughput write batching using Redis pipelining.
   *
   * @param {string} id - Counter identifier
   * @param {number[]} hitsPerShard - Array containing hits per shard
   * @returns {Promise<Array>} Pipeline execution responses
   */
  async incrementBatch(id, hitsPerShard) {
    const pipeline = this.redis.pipeline();
    for (let i = 0; i < this.numShards; i++) {
      const hits = hitsPerShard[i] || 0;
      if (hits > 0) {
        pipeline.incrby(this.getShardKey(id, i), hits);
      }
    }
    return await pipeline.exec();
  }

  /**
   * Challenge 2: Scatter-Gather Exact Read Aggregation
   * Reads all N shard keys in a single MGET command and calculates the global sum.
   *
   * @param {string} id - Counter identifier
   * @returns {Promise<number>} Exact global aggregated count
   */
  async getExactCount(id) {
    const keys = [];
    for (let i = 0; i < this.numShards; i++) {
      keys.push(this.getShardKey(id, i));
    }

    const values = await this.redis.mget(...keys);
    let total = 0;
    for (const val of values) {
      if (val !== null) {
        total += Number(val);
      }
    }
    return total;
  }

  /**
   * Inspects the current state of all individual shard keys.
   * Useful for diagnosing distribution balance and traffic skew.
   *
   * @param {string} id - Counter identifier
   * @returns {Promise<Array<{ shard: number, key: string, count: number }>>}
   */
  async getShards(id) {
    const keys = [];
    for (let i = 0; i < this.numShards; i++) {
      keys.push(this.getShardKey(id, i));
    }

    const values = await this.redis.mget(...keys);
    return values.map((val, idx) => ({
      shard: idx,
      key: keys[idx],
      count: val !== null ? Number(val) : 0
    }));
  }

  /**
   * Deletes all shard keys and cached totals for a given counter ID.
   *
   * @param {string} id - Counter identifier
   * @returns {Promise<void>}
   */
  async reset(id) {
    const keys = [];
    for (let i = 0; i < this.numShards; i++) {
      keys.push(this.getShardKey(id, i));
    }
    keys.push(`${this.keyPrefix}:${id}:total`);
    await this.redis.del(...keys);
  }
}
