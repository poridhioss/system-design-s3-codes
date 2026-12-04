/**
 * MonotonicClock provides non-decreasing millisecond time readings
 * backed by hardware nanoseconds (CLOCK_MONOTONIC_RAW via process.hrtime.bigint()).
 */
export class MonotonicClock {
  constructor() {
    this.initialWallMs = BigInt(Date.now());
    this.initialHardwareNs = process.hrtime.bigint();
    this.lastEmittedMs = this.initialWallMs;
  }

  nowMs() {
    const currentHardwareNs = process.hrtime.bigint();
    const elapsedNs = currentHardwareNs - this.initialHardwareNs;
    const elapsedMs = elapsedNs / 1000000n;
    const calculatedMs = this.initialWallMs + elapsedMs;

    if (calculatedMs < this.lastEmittedMs) {
      return this.lastEmittedMs;
    }

    this.lastEmittedMs = calculatedMs;
    return calculatedMs;
  }

  nowNs() {
    return process.hrtime.bigint();
  }

  waitUntilNextMs(lastTimestampMs) {
    let current = this.nowMs();
    while (current <= lastTimestampMs) {
      current = this.nowMs();
    }
    return current;
  }
}
