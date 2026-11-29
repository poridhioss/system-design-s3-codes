/**
 * benchmark.js
 * 
 * Contention and performance benchmark suite for StripedCounter.
 * Compares single-slot contention, unpadded false-sharing striping, and
 * cache-line padded striping across concurrent Node.js worker threads,
 * and measures the scatter-gather read-amplification trade-off curve.
 */

import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import { StripedCounter } from './StripedCounter.js';

const NUM_WORKERS = Math.min(8, Math.max(4, os.cpus().length));
const ITERATIONS_PER_WORKER = 500_000;
const TOTAL_OPS = NUM_WORKERS * ITERATIONS_PER_WORKER;

/**
 * Spawns concurrent worker threads and waits for all of them to finish.
 */
function runWorkerBatch(slots, stride, mode) {
  const counter = new StripedCounter(slots, stride);
  const workers = [];

  const start = performance.now();

  return new Promise((resolve, reject) => {
    let completed = 0;
    const results = [];

    for (let i = 0; i < NUM_WORKERS; i++) {
      const worker = new Worker(new URL('./counter_worker.js', import.meta.url), {
        workerData: {
          sharedBuffer: counter.buffer,
          slots,
          stride,
          iterations: ITERATIONS_PER_WORKER,
          threadId: i,
          mode
        }
      });

      worker.on('message', (msg) => {
        results.push(msg);
      });

      worker.on('error', reject);

      worker.on('exit', (code) => {
        if (code !== 0) {
          reject(new Error(`Worker stopped with exit code ${code}`));
          return;
        }
        completed++;
        if (completed === NUM_WORKERS) {
          const totalDurationMs = performance.now() - start;
          resolve({
            counter,
            totalDurationMs,
            workerResults: results
          });
        }
      });

      workers.push(worker);
    }
  });
}

/**
 * Profiles scatter-gather read latency across different slot counts.
 */
function profileReadAmplification() {
  const slotVariants = [1, 4, 16, 64, 256, 1024];
  const readResults = [];

  for (const slots of slotVariants) {
    const counter = new StripedCounter(slots, 16);
    // Populate some values
    for (let i = 0; i < slots; i++) {
      counter.add(100, i);
    }

    const trials = 100_000;
    const start = performance.now();
    for (let t = 0; t < trials; t++) {
      counter.getCount();
    }
    const durationMs = performance.now() - start;
    const avgLatencyUs = (durationMs / trials) * 1000;

    readResults.push({
      slots,
      durationMs,
      avgLatencyUs
    });
  }

  return readResults;
}

async function main() {
  console.log('================================================================');
  console.log('     IN-MEMORY STRIPED COUNTER PERFORMANCE BENCHMARK SUITE     ');
  console.log('================================================================');
  console.log(`Hardware Topology      : ${os.cpus().length} Logical CPU Cores`);
  console.log(`Active Worker Threads  : ${NUM_WORKERS} Threads`);
  console.log(`Workload per Worker    : ${ITERATIONS_PER_WORKER.toLocaleString()} Increments`);
  console.log(`Total Target Operations: ${TOTAL_OPS.toLocaleString()} Increments`);
  console.log('----------------------------------------------------------------\n');

  // Benchmark 1: Single Slot Contention
  process.stdout.write('[Benchmark 1] Running Single Shared Slot Contention (Mode: single)...\n');
  const singleResult = await runWorkerBatch(1, 1, 'single');
  const singleThroughput = (TOTAL_OPS / (singleResult.totalDurationMs / 1000));
  const singleAvgLatencyUs = (singleResult.totalDurationMs / TOTAL_OPS) * 1000;

  console.log(`  - Completed in  : ${singleResult.totalDurationMs.toFixed(2)} ms`);
  console.log(`  - Total Count   : ${singleResult.counter.getCount().toLocaleString()}`);
  console.log(`  - Throughput    : ${Math.round(singleThroughput).toLocaleString()} ops/sec`);
  console.log(`  - Avg Latency   : ${singleAvgLatencyUs.toFixed(3)} μs per op\n`);

  // Benchmark 2: Unpadded Striped Counter (False Sharing)
  process.stdout.write('[Benchmark 2] Running 16 Striped Slots Unpadded (stride = 1, False Sharing)...\n');
  const unpaddedResult = await runWorkerBatch(16, 1, 'striped-unpadded');
  const unpaddedThroughput = (TOTAL_OPS / (unpaddedResult.totalDurationMs / 1000));
  const unpaddedAvgLatencyUs = (unpaddedResult.totalDurationMs / TOTAL_OPS) * 1000;
  const unpaddedSpeedup = unpaddedThroughput / singleThroughput;

  console.log(`  - Completed in  : ${unpaddedResult.totalDurationMs.toFixed(2)} ms`);
  console.log(`  - Total Count   : ${unpaddedResult.counter.getCount().toLocaleString()}`);
  console.log(`  - Throughput    : ${Math.round(unpaddedThroughput).toLocaleString()} ops/sec`);
  console.log(`  - Avg Latency   : ${unpaddedAvgLatencyUs.toFixed(3)} μs per op`);
  console.log(`  - Throughput Gain: ${unpaddedSpeedup.toFixed(2)}x Speedup\n`);

  // Benchmark 3: Cache-Line Padded Striped Counter (64-byte Stride)
  process.stdout.write('[Benchmark 3] Running 16 Striped Slots Padded (stride = 16, 64-byte Cache-Line Aligned)...\n');
  const paddedResult = await runWorkerBatch(16, 16, 'striped-padded');
  const paddedThroughput = (TOTAL_OPS / (paddedResult.totalDurationMs / 1000));
  const paddedAvgLatencyUs = (paddedResult.totalDurationMs / TOTAL_OPS) * 1000;
  const paddedSpeedup = paddedThroughput / singleThroughput;

  console.log(`  - Completed in  : ${paddedResult.totalDurationMs.toFixed(2)} ms`);
  console.log(`  - Total Count   : ${paddedResult.counter.getCount().toLocaleString()}`);
  console.log(`  - Throughput    : ${Math.round(paddedThroughput).toLocaleString()} ops/sec`);
  console.log(`  - Avg Latency   : ${paddedAvgLatencyUs.toFixed(3)} μs per op`);
  console.log(`  - Throughput Gain: ${paddedSpeedup.toFixed(2)}x Speedup over Single Slot\n`);

  // Slot breakdown inspection
  console.log('  - Slot Breakdown (16 padded slots):');
  const breakdown = paddedResult.counter.getSlotBreakdown();
  console.log(`    [ ${breakdown.map((val) => val.toLocaleString()).join(', ')} ]\n`);

  // Benchmark 4: Read Amplification Profile
  process.stdout.write('[Benchmark 4] Profiling Read Amplification across Slot Counts (100k reads)...\n');
  const readProfiles = profileReadAmplification();
  for (const p of readProfiles) {
    console.log(`  - Slots: ${String(p.slots).padStart(4)} | Total: ${p.durationMs.toFixed(2).padStart(6)} ms | Read Latency: ${p.avgLatencyUs.toFixed(4)} μs`);
  }

  console.log('\n================================================================');
  console.log('                   BENCHMARK SCORECARD SUMMARY                  ');
  console.log('================================================================');
  console.log('| Counter Architecture         | Slots | Stride | Throughput (ops/s) | Speedup |');
  console.log('| :--------------------------- | :---- | :----- | :----------------- | :------ |');
  console.log(`| Single Slot Contention       | 1     | 1      | ${Math.round(singleThroughput).toLocaleString().padEnd(18)} | 1.00x   |`);
  console.log(`| Striped Unpadded (False Shar)| 16    | 1      | ${Math.round(unpaddedThroughput).toLocaleString().padEnd(18)} | ${unpaddedSpeedup.toFixed(2)}x   |`);
  console.log(`| Striped Padded (Cache-Line)  | 16    | 16     | ${Math.round(paddedThroughput).toLocaleString().padEnd(18)} | ${paddedSpeedup.toFixed(2)}x   |`);
  console.log('================================================================');
  console.log('Key Observation: Separating slots by 64-byte strides prevents CPU cache-line');
  console.log('bouncing across CPU cores, scaling write throughput while read latency remains sub-microsecond.');
  console.log('================================================================\n');
}

main().catch((err) => {
  console.error('[FATAL] Benchmark failure:', err);
  process.exit(1);
});
