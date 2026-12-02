/**
 * EventBatcher.js - Dual-Trigger Asynchronous Micro-Batch Scheduler
 *
 * Decouples synchronous HTTP request paths from slow network telemetry sinks by
 * buffering events in a bounded RingBuffer and flushing batches whenever either:
 *   1. Size Trigger  : buffered events reach maxBatchSize (via queueMicrotask)
 *   2. Timer Trigger : flushIntervalMs elapses (via .unref() interval timer)
 *
 * Enforces single-flight async flush concurrency, isolates downstream errors,
 * and drains all pending batches cleanly during graceful shutdown.
 */

import { RingBuffer } from "./RingBuffer.js";

export class EventBatcher {
  /**
   * @param {Function} onFlush Async batch handler receiving (batch, meta)
   * @param {Object} [options]
   * @param {number} [options.bufferCapacity=4096] RingBuffer slot capacity
   * @param {number} [options.maxBatchSize=200] Size threshold triggering immediate flush
   * @param {number} [options.flushIntervalMs=50] Linger delay timer in milliseconds
   * @param {"drop-oldest"|"drop-newest"} [options.overflowPolicy="drop-oldest"]
   * @param {number} [options.maxConcurrentFlushes=1] Max parallel in-flight flushes
   * @param {Function} [options.onError] Optional error hook receiving (err, batch, meta)
   */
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

  /**
   * Starts the background linger-timer loop.
   * Calls .unref() so idle background timers never block process exit.
   */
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

  /**
   * Stops the periodic linger timer without draining buffered events.
   */
  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.isRunning = false;
  }

  /**
   * Buffers one telemetry event in O(1) time without blocking the caller.
   * Schedules a microtask flush once pending items reach maxBatchSize.
   *
   * @param {Object} event
   * @returns {boolean} True if buffered, false if shutting down or dropped under drop-newest
   */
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

  /**
   * Drains up to maxBatchSize events and forwards them to the async onFlush sink.
   * Respects maxConcurrentFlushes and isolates downstream failures.
   *
   * @param {"size"|"timer"|"drain"|"manual"} [trigger="manual"]
   * @returns {Promise<{ flushed: number, trigger: string, skipped: boolean }>}
   */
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

  /**
   * Stops accepting new events, clears the periodic timer, awaits any active
   * flushes, and drains all remaining buffered events before returning stats.
   *
   * @returns {Promise<Object>}
   */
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
