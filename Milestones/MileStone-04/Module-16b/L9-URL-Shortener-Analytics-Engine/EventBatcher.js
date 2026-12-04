/**
 * EventBatcher.js - Dual-Trigger Asynchronous Micro-Batch Scheduler
 *
 * Buffers click events inside a bounded RingBuffer and flushes batches via
 * either size threshold (queueMicrotask) or linger timer (.unref() interval),
 * enforcing single-flight flush concurrency, error isolation, and graceful drain.
 */

import { RingBuffer } from "./RingBuffer.js";

export class EventBatcher {
  constructor(onFlush, options = {}) {
    if (typeof onFlush !== "function") {
      throw new TypeError("EventBatcher requires an onFlush callback function");
    }

    const bufferCapacity = options.bufferCapacity ?? 4096;
    const maxBatchSize = options.maxBatchSize ?? 200;
    const flushIntervalMs = options.flushIntervalMs ?? 50;
    const overflowPolicy = options.overflowPolicy ?? "drop-oldest";
    const maxConcurrentFlushes = options.maxConcurrentFlushes ?? 1;

    if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1) {
      throw new RangeError(`maxBatchSize must be a positive integer, received: ${maxBatchSize}`);
    }
    if (!Number.isInteger(flushIntervalMs) || flushIntervalMs < 1) {
      throw new RangeError(
        `flushIntervalMs must be a positive integer, received: ${flushIntervalMs}`
      );
    }
    if (!Number.isInteger(maxConcurrentFlushes) || maxConcurrentFlushes < 1) {
      throw new RangeError(
        `maxConcurrentFlushes must be a positive integer, received: ${maxConcurrentFlushes}`
      );
    }

    this.onFlush = onFlush;
    this.onError = typeof options.onError === "function" ? options.onError : null;
    this.bufferCapacity = bufferCapacity;
    this.maxBatchSize = maxBatchSize;
    this.flushIntervalMs = flushIntervalMs;
    this.overflowPolicy = overflowPolicy;
    this.maxConcurrentFlushes = maxConcurrentFlushes;

    this.buffer = new RingBuffer(this.bufferCapacity, {
      overflowPolicy: this.overflowPolicy
    });

    this.timer = null;
    this.isRunning = false;
    this.isShuttingDown = false;
    this.flushScheduled = false;
    this.pendingFollowUp = false;
    this.inFlightFlushes = 0;
    this.activeFlushPromises = new Set();

    this.flushCount = 0;
    this.sizeTriggeredFlushes = 0;
    this.timerTriggeredFlushes = 0;
    this.drainFlushes = 0;
    this.manualFlushes = 0;
    this.failedFlushes = 0;
    this.totalFlushedEvents = 0;
    this.lastError = null;
  }

  start() {
    if (this.isRunning || this.isShuttingDown) {
      return;
    }

    this.isRunning = true;
    this.timer = setInterval(() => {
      this.flush("timer");
    }, this.flushIntervalMs);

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

  enqueue(event) {
    if (this.isShuttingDown) {
      return false;
    }

    const accepted = this.buffer.enqueue(event);

    if (
      accepted &&
      this.buffer.size >= this.maxBatchSize &&
      !this.flushScheduled &&
      !this.isShuttingDown
    ) {
      this.flushScheduled = true;
      queueMicrotask(() => {
        this.flush("size");
      });
    }

    return accepted;
  }

  async flush(trigger = "manual") {
    this.flushScheduled = false;

    if (this.buffer.isEmpty()) {
      return { flushed: 0, trigger, skipped: false };
    }

    if (this.inFlightFlushes >= this.maxConcurrentFlushes) {
      this.pendingFollowUp = true;
      return { flushed: 0, trigger, skipped: true };
    }

    const batch = this.buffer.drainBatch(this.maxBatchSize);
    if (batch.length === 0) {
      return { flushed: 0, trigger, skipped: false };
    }

    this.inFlightFlushes++;
    this.flushCount++;

    if (trigger === "size") {
      this.sizeTriggeredFlushes++;
    } else if (trigger === "timer") {
      this.timerTriggeredFlushes++;
    } else if (trigger === "drain") {
      this.drainFlushes++;
    } else {
      this.manualFlushes++;
    }

    const bufferStats = this.buffer.getStats();
    const meta = {
      trigger,
      batchNumber: this.flushCount,
      batchSize: batch.length,
      droppedTotal: bufferStats.totalDropped
    };

    const runFlush = async () => {
      try {
        await this.onFlush(batch, meta);
        this.totalFlushedEvents += batch.length;
        return { flushed: batch.length, trigger, skipped: false };
      } catch (err) {
        this.failedFlushes++;
        this.lastError = err;
        if (this.onError) {
          try {
            this.onError(err, batch, meta);
          } catch {
            // Isolate user error hook failures from the request loop
          }
        }
        return { flushed: 0, trigger, skipped: false, error: err };
      } finally {
        this.activeFlushPromises.delete(flushPromise);
        this.inFlightFlushes--;

        if (
          !this.isShuttingDown &&
          (this.buffer.size >= this.maxBatchSize ||
            (this.pendingFollowUp && !this.buffer.isEmpty()))
        ) {
          this.pendingFollowUp = false;
          if (!this.flushScheduled) {
            this.flushScheduled = true;
            queueMicrotask(() => {
              this.flush("drain");
            });
          }
        }
      }
    };

    const flushPromise = runFlush();
    this.activeFlushPromises.add(flushPromise);
    return flushPromise;
  }

  async shutdown() {
    this.isShuttingDown = true;
    this.stop();
    this.flushScheduled = false;
    this.pendingFollowUp = false;

    while (this.activeFlushPromises.size > 0 || !this.buffer.isEmpty()) {
      if (this.activeFlushPromises.size > 0) {
        await Promise.all([...this.activeFlushPromises]);
      }
      if (!this.buffer.isEmpty()) {
        await this.flush("drain");
      }
    }

    return this.getStats();
  }

  getStats() {
    return {
      isRunning: this.isRunning,
      isShuttingDown: this.isShuttingDown,
      maxBatchSize: this.maxBatchSize,
      flushIntervalMs: this.flushIntervalMs,
      maxConcurrentFlushes: this.maxConcurrentFlushes,
      inFlightFlushes: this.inFlightFlushes,
      flushCount: this.flushCount,
      sizeTriggeredFlushes: this.sizeTriggeredFlushes,
      timerTriggeredFlushes: this.timerTriggeredFlushes,
      drainFlushes: this.drainFlushes,
      manualFlushes: this.manualFlushes,
      failedFlushes: this.failedFlushes,
      totalFlushedEvents: this.totalFlushedEvents,
      buffer: this.buffer.getStats()
    };
  }
}

export default EventBatcher;
