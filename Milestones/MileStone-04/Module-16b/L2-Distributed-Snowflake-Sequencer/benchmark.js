import { SnowflakeGenerator } from './SnowflakeGenerator.js';
import { WorkerCluster } from './WorkerCluster.js';
import { LayoutRegistry } from './LayoutRegistry.js';

/**
 * Micro-Benchmark Suite: Distributed Snowflake ID Generator
 * Measures single-worker, multi-worker cluster, batch pre-allocation,
 * and V8 heap vs typed array memory profiles.
 */
function formatNumber(num) {
  return Number(num.toFixed(0)).toLocaleString();
}

async function runBenchmark() {
  const TEST_VOLUME = 500_000;
  console.log('================================================================');
  console.log('   PORIDHI DISTRIBUTED SEQUENCER PERFORMANCE BENCHMARK SUITE    ');
  console.log('================================================================');
  console.log(`Workload Sample Size : ${TEST_VOLUME.toLocaleString()} IDs per benchmark`);
  console.log('----------------------------------------------------------------\n');

  // Benchmark 1: Single Worker Sequential Throughput
  console.log('[Benchmark 1] Single Worker Sequential Generation...');
  const singleWorker = new SnowflakeGenerator({ workerId: 1 });
  const startSingle = performance.now();
  for (let i = 0; i < TEST_VOLUME; i++) {
    singleWorker.nextId();
  }
  const durationSingle = performance.now() - startSingle;
  const qpsSingle = (TEST_VOLUME / (durationSingle / 1000));
  const avgLatencyUsSingle = (durationSingle / TEST_VOLUME) * 1000;

  console.log(`  - Total Time : ${durationSingle.toFixed(2)} ms`);
  console.log(`  - Throughput : ${formatNumber(qpsSingle)} IDs/sec`);
  console.log(`  - Latency    : ${avgLatencyUsSingle.toFixed(3)} μs per ID\n`);

  // Benchmark 2: 10-Worker Cluster Concurrent Round-Robin Throughput
  console.log('[Benchmark 2] 10-Worker Cluster Concurrent Round-Robin Dispatch...');
  const cluster = new WorkerCluster({ workerCount: 10 });
  const startCluster = performance.now();
  for (let i = 0; i < TEST_VOLUME; i++) {
    cluster.nextId();
  }
  const durationCluster = performance.now() - startCluster;
  const qpsCluster = (TEST_VOLUME / (durationCluster / 1000));
  const avgLatencyUsCluster = (durationCluster / TEST_VOLUME) * 1000;

  console.log(`  - Total Time : ${durationCluster.toFixed(2)} ms`);
  console.log(`  - Throughput : ${formatNumber(qpsCluster)} IDs/sec`);
  console.log(`  - Latency    : ${avgLatencyUsCluster.toFixed(3)} μs per ID\n`);

  // Benchmark 3: Batch Pre-Allocation Throughput (1,000 IDs per call)
  console.log('[Benchmark 3] Batch Pre-Allocation (1,000 IDs per memory slice)...');
  const BATCH_SIZE = 1000;
  const BATCH_ROUNDS = TEST_VOLUME / BATCH_SIZE;
  const startBatch = performance.now();
  for (let i = 0; i < BATCH_ROUNDS; i++) {
    cluster.nextBatch(BATCH_SIZE);
  }
  const durationBatch = performance.now() - startBatch;
  const qpsBatch = (TEST_VOLUME / (durationBatch / 1000));
  const avgLatencyUsBatch = (durationBatch / TEST_VOLUME) * 1000;

  console.log(`  - Total Time : ${durationBatch.toFixed(2)} ms`);
  console.log(`  - Throughput : ${formatNumber(qpsBatch)} IDs/sec`);
  console.log(`  - Latency    : ${avgLatencyUsBatch.toFixed(3)} μs per ID\n`);

  // Benchmark 4: V8 Memory Profile: BigUint64Array vs Array of Strings
  console.log('[Benchmark 4] V8 Memory Footprint (250,000 IDs Allocation)...');
  const MEM_SAMPLE = 250_000;

  // Measure Typed Array
  if (global.gc) global.gc();
  const memBeforeTyped = process.memoryUsage().heapUsed;
  const typedArray = new BigUint64Array(MEM_SAMPLE);
  for (let i = 0; i < MEM_SAMPLE; i++) {
    typedArray[i] = cluster.nextId();
  }
  const memAfterTyped = process.memoryUsage().heapUsed;
  const typedBytes = MEM_SAMPLE * 8; // exactly 2 MB
  const typedHeapDelta = memAfterTyped - memBeforeTyped;

  // Measure String Array
  if (global.gc) global.gc();
  const memBeforeString = process.memoryUsage().heapUsed;
  const stringArray = new Array(MEM_SAMPLE);
  for (let i = 0; i < MEM_SAMPLE; i++) {
    stringArray[i] = cluster.nextId().toString();
  }
  const memAfterString = process.memoryUsage().heapUsed;
  const stringHeapDelta = memAfterString - memBeforeString;

  console.log(`  - BigUint64Array Memory  : ${(typedBytes / 1024 / 1024).toFixed(2)} MB (Contiguous Typed RAM)`);
  console.log(`  - V8 String Array Heap   : ${(stringHeapDelta / 1024 / 1024).toFixed(2)} MB (Heap Object Overhead)`);
  console.log(`  - Memory Efficiency Gain : ~${(stringHeapDelta / typedBytes).toFixed(1)}x less memory using Typed Arrays\n`);

  console.log('================================================================');
  console.log('                    BENCHMARK SCORECARD SUMMARY                 ');
  console.log('================================================================');
  console.log('| Generation Architecture     | Throughput (IDs/sec) | Latency (μs/ID) |');
  console.log('| :-------------------------- | :------------------- | :-------------- |');
  console.log(`| Single Worker (Sequential)  | ${formatNumber(qpsSingle).padEnd(20)} | ${avgLatencyUsSingle.toFixed(3).padEnd(15)} |`);
  console.log(`| 10-Worker Cluster (Router)  | ${formatNumber(qpsCluster).padEnd(20)} | ${avgLatencyUsCluster.toFixed(3).padEnd(15)} |`);
  console.log(`| Batch Allocation (1,000 IDs)| ${formatNumber(qpsBatch).padEnd(20)} | ${avgLatencyUsBatch.toFixed(3).padEnd(15)} |`);
  console.log('================================================================\n');
}

runBenchmark().catch(err => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
