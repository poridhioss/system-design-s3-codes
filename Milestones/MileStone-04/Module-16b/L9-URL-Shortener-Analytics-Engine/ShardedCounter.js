/**
 * ShardedCounter.js - Distributed Striped Counter over Redis
 *
 * Partitions high-velocity writes across N isolated Redis keys to prevent
 * single-key saturation, supports single-pipeline multi-URL batching,
 * and aggregates total counts via scatter-gather MGET operations.
 */

export class ShardedCounter {
  /**
   * @param {Object} redisClient - Active ioredis client instance
   * @param {Object} [options] - Configuration options (numShards, keyPrefix)
   */
  constructor(redisClient, options = {}) {
    if (!redisClient) {
      throw new Error("ShardedCounter requires an active Redis client instance.");
    }
    this.redis = redisClient;
    this.numShards = options.numShards || 16;
    this.keyPrefix = options.keyPrefix || "l9:counter";
  }

  /**
   * Generates the Redis key name for a specific counter shard.
   *
   * @param {string} id - Counter identifier (e.g. shortCode)
   * @param {number} shardIndex - Shard slot (0 to numShards - 1)
   * @returns {string}
   */
  getShardKey(id, shardIndex) {
    return `${this.keyPrefix}:${id}:shard_${shardIndex}`;
  }

  /**
   * Selects a random shard key and atomically increments it.
   *
   * @param {string} id
   * @param {number} [delta=1]
   * @returns {Promise<number>}
   */
  async increment(id, delta = 1) {
    const shardIndex = Math.floor(Math.random() * this.numShards);
    const key = this.getShardKey(id, shardIndex);
    return await this.redis.incrby(key, delta);
  }

  /**
   * Batches shard increments for a single counter ID in one Redis pipeline.
   *
   * @param {string} id
   * @param {number[]|Int32Array|Uint32Array} hitsPerShard
   * @returns {Promise<Array>}
   */
  async incrementBatch(id, hitsPerShard) {
    const pipeline = this.redis.pipeline();
    let ops = 0;
    for (let i = 0; i < this.numShards; i++) {
      const hits = hitsPerShard[i] || 0;
      if (hits > 0) {
        pipeline.incrby(this.getShardKey(id, i), hits);
        ops++;
      }
    }
    if (ops === 0) {
      return [];
    }
    const results = await pipeline.exec();
    for (const [err] of results) {
      if (err) {
        throw err;
      }
    }
    return results;
  }

  /**
   * Appends sharded INCRBY operations across many counter IDs onto an existing Redis pipeline.
   * Allows a multi-URL batch flush to cross the network in one round trip.
   *
   * @param {Object} pipeline - Active ioredis pipeline instance
   * @param {Map<string, number[]|Int32Array|Uint32Array>|Record<string, number[]>} countsById
   * @returns {number} Number of Redis commands appended
   */
  appendMultiUrlOps(pipeline, countsById) {
    const entries = countsById instanceof Map ? countsById.entries() : Object.entries(countsById);
    let ops = 0;

    for (const [id, hitsPerShard] of entries) {
      for (let i = 0; i < this.numShards; i++) {
        const hits = hitsPerShard[i] || 0;
        if (hits > 0) {
          pipeline.incrby(this.getShardKey(id, i), hits);
          ops++;
        }
      }
    }

    return ops;
  }

  /**
   * Flushes sharded increments across multiple counter IDs in one combined Redis pipeline.
   *
   * @param {Map<string, number[]|Int32Array|Uint32Array>|Record<string, number[]>} countsById
   * @returns {Promise<Array>}
   */
  async incrementMany(countsById) {
    const pipeline = this.redis.pipeline();
    const ops = this.appendMultiUrlOps(pipeline, countsById);
    if (ops === 0) {
      return [];
    }
    const results = await pipeline.exec();
    for (const [err] of results) {
      if (err) {
        throw err;
      }
    }
    return results;
  }

  /**
   * Reads all N shard keys in a single MGET command and computes the exact global sum.
   *
   * @param {string} id
   * @returns {Promise<number>}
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
   * Inspects individual shard counts for a counter ID.
   *
   * @param {string} id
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
   * Deletes all shard keys and cached total for a single counter ID.
   *
   * @param {string} id
   */
  async reset(id) {
    const keys = [];
    for (let i = 0; i < this.numShards; i++) {
      keys.push(this.getShardKey(id, i));
    }
    keys.push(`${this.keyPrefix}:${id}:total`);
    await this.redis.del(...keys);
  }

  /**
   * Deletes all shard keys and cached totals across multiple counter IDs in one pipeline.
   *
   * @param {string[]} ids
   */
  async resetMany(ids) {
    if (!ids || ids.length === 0) {
      return;
    }
    const pipeline = this.redis.pipeline();
    for (const id of ids) {
      const keys = [];
      for (let i = 0; i < this.numShards; i++) {
        keys.push(this.getShardKey(id, i));
      }
      keys.push(`${this.keyPrefix}:${id}:total`);
      pipeline.del(...keys);
    }
    await pipeline.exec();
  }
}

export default ShardedCounter;
