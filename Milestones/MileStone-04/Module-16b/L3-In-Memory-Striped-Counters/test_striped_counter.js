/**
 * test_striped_counter.js
 * 
 * Consolidated unit and concurrency test suite for StripedCounter.
 * Validates slot allocation, cache-line stride padding, atomic mutations,
 * scatter-gather aggregation, and race-condition freedom across concurrent worker threads.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { StripedCounter } from './StripedCounter.js';

describe('StripedCounter: Initialization & Memory Layout', () => {
  test('initializes default 16 slots with 64-byte cache-line padding (stride = 16)', () => {
    const counter = new StripedCounter();
    assert.equal(counter.slots, 16);
    assert.equal(counter.stride, 16);
    assert.equal(counter.totalElements, 256);
    assert.equal(counter.buffer.byteLength, 1024); // 256 elements * 4 bytes = 1024 bytes
    assert.equal(counter.getCount(), 0);
  });

  test('initializes unpadded counter with stride = 1', () => {
    const counter = new StripedCounter(16, 1);
    assert.equal(counter.slots, 16);
    assert.equal(counter.stride, 1);
    assert.equal(counter.totalElements, 16);
    assert.equal(counter.buffer.byteLength, 64);
  });

  test('accepts existing pre-allocated SharedArrayBuffer', () => {
    const buffer = new SharedArrayBuffer(1024);
    const counter = new StripedCounter(16, 16, buffer);
    assert.equal(counter.buffer, buffer);
  });

  test('rejects non-integer, zero, or negative slot or stride counts', () => {
    assert.throws(() => new StripedCounter(0), RangeError);
    assert.throws(() => new StripedCounter(-4), RangeError);
    assert.throws(() => new StripedCounter(16, 0), RangeError);
    assert.throws(() => new StripedCounter(16, -1), RangeError);
    assert.throws(() => new StripedCounter('16'), RangeError);
  });

  test('rejects buffers of insufficient size or invalid type', () => {
    const smallBuffer = new SharedArrayBuffer(64); // Only 16 elements, but stride=16 needs 256 elements
    assert.throws(() => new StripedCounter(16, 16, smallBuffer), RangeError);
    assert.throws(() => new StripedCounter(16, 16, new ArrayBuffer(1024)), TypeError);
  });
});

describe('StripedCounter: Single-Threaded Operations', () => {
  test('increments dedicated slots and calculates total sum', () => {
    const counter = new StripedCounter(8, 16);
    counter.increment(0);
    counter.increment(0);
    counter.increment(1);
    counter.increment(7);

    assert.equal(counter.getCount(), 4);
    const breakdown = counter.getSlotBreakdown();
    assert.equal(breakdown[0], 2);
    assert.equal(breakdown[1], 1);
    assert.equal(breakdown[7], 1);
    assert.equal(breakdown[2], 0);
  });

  test('adds arbitrary amounts and validates inputs', () => {
    const counter = new StripedCounter(4, 16);
    counter.add(50, 0);
    counter.add(25, 2);

    assert.equal(counter.getCount(), 75);
    assert.throws(() => counter.add(-5, 0), RangeError);
    assert.throws(() => counter.add(2.5, 0), RangeError);
  });

  test('atomically resets all slots to zero', () => {
    const counter = new StripedCounter(4, 16);
    counter.add(100, 0);
    counter.add(200, 1);
    assert.equal(counter.getCount(), 300);

    counter.reset();
    assert.equal(counter.getCount(), 0);
    assert.deepEqual(counter.getSlotBreakdown(), [0, 0, 0, 0]);
  });

  test('handles random slot striping when threadId is omitted', () => {
    const counter = new StripedCounter(8, 16);
    for (let i = 0; i < 100; i++) {
      counter.increment();
    }
    assert.equal(counter.getCount(), 100);
    const breakdown = counter.getSlotBreakdown();
    const activeSlots = breakdown.filter((count) => count > 0).length;
    assert.ok(activeSlots > 1, 'Random increments should distribute across more than 1 slot');
  });
});

describe('StripedCounter: Multi-Threaded Concurrency Correctness', () => {
  test('8 concurrent workers achieve 100% mathematical accuracy with zero lost counts', async () => {
    const numWorkers = 8;
    const iterationsPerWorker = 50_000;
    const expectedTotal = numWorkers * iterationsPerWorker; // 400,000

    const counter = new StripedCounter(16, 16);
    const workers = [];

    const workerPromises = Array.from({ length: numWorkers }, (_, i) => {
      return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./counter_worker.js', import.meta.url), {
          workerData: {
            sharedBuffer: counter.buffer,
            slots: counter.slots,
            stride: counter.stride,
            iterations: iterationsPerWorker,
            threadId: i,
            mode: 'striped-padded'
          }
        });

        worker.on('message', resolve);
        worker.on('error', reject);
        worker.on('exit', (code) => {
          if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
        });

        workers.push(worker);
      });
    });

    await Promise.all(workerPromises);

    assert.equal(
      counter.getCount(),
      expectedTotal,
      `Counter total (${counter.getCount()}) must strictly equal expected iterations (${expectedTotal})`
    );

    const breakdown = counter.getSlotBreakdown();
    const activeSlots = breakdown.filter((count) => count > 0);
    assert.equal(activeSlots.length, 8, '8 workers must have incremented 8 distinct slots');
  });

  test('single-slot mode prevents race conditions under high contention', async () => {
    const numWorkers = 4;
    const iterationsPerWorker = 25_000;
    const expectedTotal = numWorkers * iterationsPerWorker; // 100,000

    const counter = new StripedCounter(4, 16);

    const workerPromises = Array.from({ length: numWorkers }, (_, i) => {
      return new Promise((resolve, reject) => {
        const worker = new Worker(new URL('./counter_worker.js', import.meta.url), {
          workerData: {
            sharedBuffer: counter.buffer,
            slots: counter.slots,
            stride: counter.stride,
            iterations: iterationsPerWorker,
            threadId: i,
            mode: 'single' // All workers force write to element 0
          }
        });

        worker.on('message', resolve);
        worker.on('error', reject);
        worker.on('exit', (code) => {
          if (code !== 0) reject(new Error(`Worker exited with code ${code}`));
        });
      });
    });

    await Promise.all(workerPromises);

    assert.equal(counter.getCount(), expectedTotal);
    assert.equal(counter.view[0], expectedTotal, 'All counts must reside in element 0');
  });
});
