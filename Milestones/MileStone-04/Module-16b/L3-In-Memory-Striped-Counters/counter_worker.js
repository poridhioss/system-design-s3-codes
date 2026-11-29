/**
 * counter_worker.js
 * 
 * Worker thread execution script.
 * Operates on a SharedArrayBuffer using Atomics.add() in a tight loop.
 * Simulates concurrent multi-core write workloads under single-slot contention
 * versus multi-slot striped distribution (with and without cache-line stride padding).
 */

import { parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';

const { sharedBuffer, slots, stride = 16, iterations, threadId, mode } = workerData;

const view = new Uint32Array(sharedBuffer);

// Resolve target element index based on operational mode:
// 'single'          -> All threads write to element 0 (Single Shared Slot Contention)
// 'striped-unpadded'-> Slots packed at 4-byte boundaries (stride = 1, exhibits False Sharing)
// 'striped-padded'  -> Slots spaced at 64-byte boundaries (stride = 16, zero False Sharing)
let targetElement = 0;
if (mode === 'single') {
  targetElement = 0;
} else if (mode === 'striped-unpadded') {
  targetElement = (threadId % slots) * 1;
} else {
  targetElement = (threadId % slots) * stride;
}

const start = performance.now();

for (let i = 0; i < iterations; i++) {
  Atomics.add(view, targetElement, 1);
}

const durationMs = performance.now() - start;

parentPort.postMessage({
  threadId,
  targetElement,
  iterations,
  durationMs,
  mode
});
