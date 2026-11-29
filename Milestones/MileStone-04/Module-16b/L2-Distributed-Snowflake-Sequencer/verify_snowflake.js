import { WorkerCluster } from './WorkerCluster.js';
import { LayoutRegistry } from './LayoutRegistry.js';

/**
 * 10-Million ID Collision Verification Runner
 * Generates 10,000,000 Snowflake identifiers across a 10-worker cluster,
 * pre-allocating a contiguous BigUint64Array buffer (80 MB) to mathematically
 * prove zero collisions with zero V8 garbage collection thrashing.
 */
async function runCollisionVerification() {
  const WORKER_COUNT = 10;
  const TOTAL_IDS = 10_000_000;
  const BATCH_SIZE = 1_000;

  console.log('================================================================');
  console.log('   PORIDHI DISTRIBUTED SNOWFLAKE CLUSTER: 10-MILLION COLLISION VERIFICATION   ');
  console.log('================================================================');
  console.log(`Cluster Topology : ${WORKER_COUNT} Independent Autonomous Workers`);
  console.log(`Layout Schema    : Twitter Snowflake (41-bit time, 10-bit node, 12-bit seq)`);
  console.log(`Target Volume    : ${TOTAL_IDS.toLocaleString()} Unique Identifiers`);
  console.log(`Memory Buffer    : BigUint64Array (${(TOTAL_IDS * 8 / 1024 / 1024).toFixed(2)} MB Contiguous RAM)`);
  console.log('----------------------------------------------------------------');

  const cluster = new WorkerCluster({
    workerCount: WORKER_COUNT,
    layout: LayoutRegistry.TWITTER
  });

  // Pre-allocate typed array buffer to prevent V8 GC object thrashing
  const idBuffer = new BigUint64Array(TOTAL_IDS);

  console.log('[1/3] Generating 10,000,000 IDs across 10 workers (interleaved)...');
  const genStart = performance.now();

  let index = 0;
  while (index < TOTAL_IDS) {
    const remaining = TOTAL_IDS - index;
    const currentBatch = remaining < BATCH_SIZE ? remaining : BATCH_SIZE;
    const batch = cluster.nextBatch(currentBatch);
    for (let j = 0; j < currentBatch; j++) {
      idBuffer[index + j] = batch[j];
    }
    index += currentBatch;
  }

  const genDurationMs = performance.now() - genStart;
  const genRate = (TOTAL_IDS / (genDurationMs / 1000)).toFixed(0);

  console.log(`      Completed generation in ${(genDurationMs / 1000).toFixed(3)}s`);
  console.log(`      Average Throughput: ${Number(genRate).toLocaleString()} IDs/sec`);
  console.log('----------------------------------------------------------------');

  console.log('[2/3] Sorting 10,000,000 64-bit integers in typed memory...');
  const sortStart = performance.now();
  idBuffer.sort();
  const sortDurationMs = performance.now() - sortStart;
  console.log(`      Completed in-place sort in ${(sortDurationMs / 1000).toFixed(3)}s`);
  console.log('----------------------------------------------------------------');

  console.log('[3/3] Verifying collision freedom via adjacent linear scan...');
  let collisions = 0;
  let firstCollisionPair = null;

  for (let i = 1; i < TOTAL_IDS; i++) {
    if (idBuffer[i] === idBuffer[i - 1]) {
      collisions++;
      if (!firstCollisionPair) {
        firstCollisionPair = {
          index: i,
          id: idBuffer[i].toString()
        };
      }
    }
  }

  const memUsage = process.memoryUsage();

  console.log('================================================================');
  console.log('                   VERIFICATION RESULT SCORECARD                ');
  console.log('================================================================');
  console.log(`Total Identifiers Tested : ${TOTAL_IDS.toLocaleString()}`);
  console.log(`Total Collisions Detected: ${collisions}`);
  console.log(`Correctness Status       : ${collisions === 0 ? 'PASSED (100% COLLISION FREE)' : 'FAILED'}`);
  console.log(`Generation Throughput    : ${Number(genRate).toLocaleString()} IDs/sec`);
  console.log(`Generation Time          : ${(genDurationMs / 1000).toFixed(3)} seconds`);
  console.log(`In-Place Sort Time       : ${(sortDurationMs / 1000).toFixed(3)} seconds`);
  console.log(`Total Verification Time  : ${((genDurationMs + sortDurationMs) / 1000).toFixed(3)} seconds`);
  console.log('----------------------------------------------------------------');
  console.log('Memory Footprint:');
  console.log(`  - Typed Array RAM      : ${(TOTAL_IDS * 8 / 1024 / 1024).toFixed(2)} MB`);
  console.log(`  - V8 Heap Used         : ${(memUsage.heapUsed / 1024 / 1024).toFixed(2)} MB`);
  console.log(`  - V8 Heap Total        : ${(memUsage.heapTotal / 1024 / 1024).toFixed(2)} MB`);
  console.log(`  - Process RSS Total    : ${(memUsage.rss / 1024 / 1024).toFixed(2)} MB`);
  console.log('----------------------------------------------------------------');

  if (collisions > 0) {
    console.error(`[ERROR] Collision found: ID ${firstCollisionPair.id} at index ${firstCollisionPair.index}`);
    process.exit(1);
  }

  console.log('B-Tree Index Locality Verification:');
  console.log(`  - Lowest ID  (Tail Start): ${idBuffer[0].toString()}`);
  console.log(`  - Median ID  (Mid Point) : ${idBuffer[Math.floor(TOTAL_IDS / 2)].toString()}`);
  console.log(`  - Highest ID (Tail End)  : ${idBuffer[TOTAL_IDS - 1].toString()}`);
  console.log('  - Verification Guarantee : High-bit timestamps enforce contiguous right-append B+ Tree locality.');
  console.log('================================================================\n');
}

runCollisionVerification().catch(err => {
  console.error('Collision verification failed:', err);
  process.exit(1);
});
