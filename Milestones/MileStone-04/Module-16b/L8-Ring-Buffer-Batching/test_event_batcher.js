/**
 * test_event_batcher.js - Consolidated Verification Suite (node:test)
 *
 * Validates:
 * 1. RingBuffer input validation, FIFO order, and wrap-around pointers
 * 2. V8 slot nulling (undefined clearing) on dequeue and drainBatch
 * 3. Bounded backpressure policies (drop-oldest vs drop-newest)
 * 4. EventBatcher size-threshold trigger via non-blocking microtask scheduling
 * 5. EventBatcher linger-timer trigger for sparse low-traffic batches
 * 6. Single-flight async flush concurrency guard and error isolation
 * 7. Graceful shutdown draining all pending events with zero drops
 */

import test from "node:test";
import assert from "node:assert/strict";
import { RingBuffer } from "./RingBuffer.js";
import { EventBatcher } from "./EventBatcher.js";
import { ClickEventGenerator } from "./ClickEventGenerator.js";
import { delay, createAsyncSink } from "./LoadSimulator.js";

test("Suite 1: RingBuffer Validation, FIFO Ordering, and Wrap-Around Mechanics", async (t) => {
  await t.test("rejects invalid capacity, overflowPolicy, and undefined items", () => {
    assert.throws(() => new RingBuffer(0), RangeError);
    assert.throws(() => new RingBuffer(-4), RangeError);
    assert.throws(() => new RingBuffer(10, { overflowPolicy: "block" }), RangeError);

    const rb = new RingBuffer(4);
    assert.equal(rb.slots.length, 4);
    assert.throws(() => rb.enqueue(undefined), TypeError);
  });

  await t.test("preserves strict FIFO order across multiple wrap-around cycles", () => {
    const rb = new RingBuffer(4);

    assert.equal(rb.enqueue("e1"), true);
    assert.equal(rb.enqueue("e2"), true);
    assert.equal(rb.enqueue("e3"), true);
    assert.equal(rb.peek(), "e1");
    assert.equal(rb.size, 3);

    assert.equal(rb.dequeue(), "e1");
    assert.equal(rb.dequeue(), "e2");
    assert.equal(rb.readPtr, 2);
    assert.equal(rb.size, 1);

    // Push 3 more items to force writePtr to wrap from 3 -> 0 -> 1 -> 2
    assert.equal(rb.enqueue("e4"), true);
    assert.equal(rb.enqueue("e5"), true);
    assert.equal(rb.enqueue("e6"), true);

    assert.equal(rb.isFull(), true);
    assert.equal(rb.writePtr, rb.readPtr);

    const drained = rb.drainBatch(10);
    assert.deepEqual(drained, ["e3", "e4", "e5", "e6"]);
    assert.equal(rb.isEmpty(), true);
    assert.equal(rb.dequeue(), undefined);
  });
});

test("Suite 2: RingBuffer Clears Vacated Slots to Undefined for V8 GC", async (t) => {
  await t.test("drainBatch and clear leave zero stale object references in backing slots", () => {
    const rb = new RingBuffer(8);
    for (let i = 0; i < 8; i++) {
      rb.enqueue({ id: i, payload: `click-${i}` });
    }

    const batch = rb.drainBatch(6);
    assert.equal(batch.length, 6);
    assert.equal(rb.size, 2);

    let activeSlotCount = 0;
    let clearedSlotCount = 0;
    for (const slot of rb.slots) {
      if (slot === undefined) {
        clearedSlotCount++;
      } else {
        activeSlotCount++;
      }
    }

    assert.equal(activeSlotCount, 2);
    assert.equal(clearedSlotCount, 6);

    rb.clear();
    assert.equal(rb.size, 0);
    assert.equal(rb.writePtr, 0);
    assert.equal(rb.readPtr, 0);
    assert.ok(rb.slots.every((slot) => slot === undefined));
  });
});

test("Suite 3: Bounded Backpressure Drop Policies (drop-oldest vs drop-newest)", async (t) => {
  await t.test("drop-oldest overwrites oldest slots and keeps latest events", () => {
    const rb = new RingBuffer(3, { overflowPolicy: "drop-oldest" });

    for (let i = 1; i <= 5; i++) {
      assert.equal(rb.enqueue(`item-${i}`), true);
    }

    const stats = rb.getStats();
    assert.equal(stats.size, 3);
    assert.equal(stats.peakSize, 3);
    assert.equal(stats.droppedOldest, 2);
    assert.equal(stats.droppedNewest, 0);

    const remaining = rb.drainBatch();
    assert.deepEqual(remaining, ["item-3", "item-4", "item-5"]);

    const after = rb.getStats();
    assert.equal(after.enqueuedCount - after.droppedOldest, after.dequeuedCount + after.size);
  });

  await t.test("drop-newest rejects incoming items once capacity saturates", () => {
    const rb = new RingBuffer(3, { overflowPolicy: "drop-newest" });

    assert.equal(rb.enqueue("item-1"), true);
    assert.equal(rb.enqueue("item-2"), true);
    assert.equal(rb.enqueue("item-3"), true);
    assert.equal(rb.enqueue("item-4"), false);
    assert.equal(rb.enqueue("item-5"), false);

    const stats = rb.getStats();
    assert.equal(stats.size, 3);
    assert.equal(stats.droppedNewest, 2);
    assert.equal(stats.droppedOldest, 0);
    assert.deepEqual(rb.drainBatch(), ["item-1", "item-2", "item-3"]);
  });
});

test("Suite 4: EventBatcher Size-Threshold Microtask Decoupling", async (t) => {
  await t.test("enqueue returns synchronously before onFlush executes", async () => {
    const batches = [];
    const batcher = new EventBatcher(
      async (batch, meta) => {
        batches.push({ batch, meta });
      },
      {
        bufferCapacity: 64,
        maxBatchSize: 5,
        flushIntervalMs: 5000
      }
    );

    for (let i = 0; i < 5; i++) {
      assert.equal(batcher.enqueue({ id: i }), true);
    }

    // Because flush triggers via queueMicrotask, zero flushes ran inline on enqueue
    assert.equal(batches.length, 0);

    // Yield one macrotask tick so queued microtask completes
    await delay(10);

    assert.equal(batches.length, 1);
    assert.equal(batches[0].meta.trigger, "size");
    assert.equal(batches[0].batch.length, 5);

    const stats = await batcher.shutdown();
    assert.equal(stats.sizeTriggeredFlushes, 1);
    assert.equal(stats.totalFlushedEvents, 5);
    assert.equal(stats.buffer.size, 0);
  });
});

test("Suite 5: EventBatcher Linger-Timer Trigger for Sparse Low-Traffic Batches", async (t) => {
  await t.test("flushes partial batches once flushIntervalMs expires", async () => {
    const triggers = [];
    const batcher = new EventBatcher(
      async (batch, meta) => {
        triggers.push({ size: batch.length, trigger: meta.trigger });
      },
      {
        bufferCapacity: 100,
        maxBatchSize: 50,
        flushIntervalMs: 25
      }
    );

    batcher.start();
    batcher.enqueue({ id: 1 });
    batcher.enqueue({ id: 2 });
    batcher.enqueue({ id: 3 });

    // Below maxBatchSize (50), so timer must drain the 3 sparse events
    await delay(85);

    assert.ok(triggers.length >= 1);
    assert.equal(triggers[0].trigger, "timer");
    assert.equal(triggers[0].size, 3);

    const stats = await batcher.shutdown();
    assert.equal(stats.timerTriggeredFlushes >= 1, true);
    assert.equal(stats.totalFlushedEvents, 3);
    assert.equal(stats.isRunning, false);
  });
});

test("Suite 6: Single-Flight Flush Concurrency Guard and Error Isolation", async (t) => {
  await t.test("never exceeds maxConcurrentFlushes and isolates transient sink errors", async () => {
    let activeNow = 0;
    let peakConcurrent = 0;
    let attempt = 0;
    const capturedErrors = [];

    const batcher = new EventBatcher(
      async (batch) => {
        attempt++;
        activeNow++;
        if (activeNow > peakConcurrent) {
          peakConcurrent = activeNow;
        }
        try {
          await delay(30);
          if (attempt === 1) {
            throw new Error("Simulated Redis socket reset");
          }
          return batch.length;
        } finally {
          activeNow--;
        }
      },
      {
        bufferCapacity: 100,
        maxBatchSize: 10,
        flushIntervalMs: 15,
        maxConcurrentFlushes: 1,
        onError: (err, batch, meta) => {
          capturedErrors.push({ message: err.message, size: batch.length, batchNumber: meta.batchNumber });
        }
      }
    );

    batcher.start();
    for (let i = 0; i < 30; i++) {
      batcher.enqueue({ id: i });
    }

    const stats = await batcher.shutdown();

    assert.equal(peakConcurrent, 1);
    assert.equal(stats.failedFlushes, 1);
    assert.equal(capturedErrors.length, 1);
    assert.equal(capturedErrors[0].size, 10);
    // Batch 1 failed (10 items), Batches 2 & 3 succeeded (20 items)
    assert.equal(stats.totalFlushedEvents, 20);
    assert.equal(stats.buffer.size, 0);
  });
});

test("Suite 7: End-to-End Deterministic Stream Drain with Zero Dropped Clicks", async (t) => {
  await t.test("drains 1,000 Zipfian click events cleanly across size and shutdown triggers", async () => {
    const gen = new ClickEventGenerator({ seed: 20261202 });
    const events = gen.generateBatch(1000);
    const { flushHandler, getMetrics } = createAsyncSink({ latencyMs: 2 });

    const batcher = new EventBatcher(flushHandler, {
      bufferCapacity: 2048,
      maxBatchSize: 150,
      flushIntervalMs: 25,
      overflowPolicy: "drop-oldest"
    });

    batcher.start();
    for (const ev of events) {
      assert.equal(batcher.enqueue(ev), true);
    }

    const stats = await batcher.shutdown();
    const sinkMetrics = getMetrics();

    assert.equal(batcher.enqueue({ id: "late" }), false);
    assert.equal(stats.totalFlushedEvents, 1000);
    assert.equal(sinkMetrics.totalDeliveredEvents, 1000);
    assert.equal(stats.buffer.totalDropped, 0);
    assert.equal(stats.buffer.size, 0);
    assert.equal(stats.isShuttingDown, true);
  });
});
