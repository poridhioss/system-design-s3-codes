/**
 * trafficGenerator.js - High-Throughput Concurrent Traffic Generator
 *
 * Simulates concurrent client requests across multiple parallel virtual workers
 * to evaluate write striping, throughput scaling, and contention mitigation.
 */

/**
 * Dispatches concurrent atomic increments across a sharded counter.
 *
 * @param {Object} shardedCounter - Instance of ShardedCounter
 * @param {string} counterId - Target counter identifier
 * @param {number} totalHits - Total number of increments to dispatch
 * @param {number} concurrency - Number of concurrent worker streams
 * @returns {Promise<Object>} Execution metrics (elapsedMs, qps, completedHits)
 */
export async function simulateBurst(shardedCounter, counterId, totalHits = 1000, concurrency = 10) {
  const hitsPerWorker = Math.floor(totalHits / concurrency);
  const startTime = process.hrtime.bigint();

  const workers = Array.from({ length: concurrency }, async (_, workerId) => {
    let completed = 0;
    for (let i = 0; i < hitsPerWorker; i++) {
      await shardedCounter.increment(counterId, 1);
      completed++;
    }
    return completed;
  });

  const workerResults = await Promise.all(workers);
  const endTime = process.hrtime.bigint();

  const completedHits = workerResults.reduce((sum, count) => sum + count, 0);
  const elapsedMs = Number(endTime - startTime) / 1_000_000;
  const qps = Math.round((completedHits / (elapsedMs / 1000)));

  return {
    counterId,
    totalHits: completedHits,
    concurrency,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    qps
  };
}

/**
 * Dispatches high-volume writes using Redis pipeline batching.
 *
 * @param {Object} shardedCounter - Instance of ShardedCounter
 * @param {string} counterId - Target counter identifier
 * @param {number} totalHits - Total increments to dispatch
 * @param {number} batchSize - Number of hits per pipeline batch
 * @returns {Promise<Object>} Execution metrics
 */
export async function simulatePipelinedBurst(shardedCounter, counterId, totalHits = 10000, batchSize = 100) {
  const numBatches = Math.ceil(totalHits / batchSize);
  const startTime = process.hrtime.bigint();

  for (let b = 0; b < numBatches; b++) {
    const hitsPerShard = new Array(shardedCounter.numShards).fill(0);
    const hitsInThisBatch = Math.min(batchSize, totalHits - (b * batchSize));

    for (let h = 0; h < hitsInThisBatch; h++) {
      const shardIndex = Math.floor(Math.random() * shardedCounter.numShards);
      hitsPerShard[shardIndex]++;
    }

    await shardedCounter.incrementBatch(counterId, hitsPerShard);
  }

  const endTime = process.hrtime.bigint();
  const elapsedMs = Number(endTime - startTime) / 1_000_000;
  const qps = Math.round((totalHits / (elapsedMs / 1000)));

  return {
    counterId,
    totalHits,
    batchSize,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    qps
  };
}
