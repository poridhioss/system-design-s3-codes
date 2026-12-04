import { BitTwiddler } from './BitTwiddler.js';
import { LayoutRegistry } from './LayoutRegistry.js';
import { MonotonicClock } from './MonotonicClock.js';
import { ClockDriftDetector } from './ClockDriftDetector.js';

/**
 * SnowflakeGenerator generates 64-bit, k-sorted, globally unique identifiers
 * coordinating worker identity, custom epoch, and sequence increments.
 */
export class SnowflakeGenerator {
  constructor({
    workerId = 0,
    layout = LayoutRegistry.TWITTER,
    clock = new MonotonicClock(),
    driftDetector = new ClockDriftDetector({ toleranceMs: 5n })
  } = {}) {
    this.layout = layout;
    this.workerId = BigInt(workerId);

    const maxWorker = BitTwiddler.createMask(layout.workerBits);
    if (this.workerId < 0n || this.workerId > maxWorker) {
      throw new RangeError(`Worker ID ${workerId} is out of bounds (0 to ${maxWorker})`);
    }

    this.clock = clock;
    this.driftDetector = driftDetector;
    this.sequence = 0n;
    this.lastTimestamp = -1n;
    this.maxSequence = BitTwiddler.createMask(layout.sequenceBits);
  }

  nextId() {
    let currentMs = this.clock.nowMs();

    if (this.lastTimestamp !== -1n) {
      const evaluation = this.driftDetector.check(currentMs, this.lastTimestamp);
      if (evaluation.action === 'PAUSE_AND_WAIT') {
        currentMs = this.clock.waitUntilNextMs(this.lastTimestamp);
      }
    }

    if (currentMs === this.lastTimestamp) {
      this.sequence = (this.sequence + 1n) & this.maxSequence;
      if (this.sequence === 0n) {
        currentMs = this.clock.waitUntilNextMs(this.lastTimestamp);
      }
    } else {
      this.sequence = 0n;
    }

    this.lastTimestamp = currentMs;

    return BitTwiddler.pack({
      timestamp: currentMs,
      workerId: this.workerId,
      sequence: this.sequence
    }, this.layout);
  }

  nextBatch(count) {
    const requested = Number(count);
    if (requested <= 0 || requested > 5000) {
      throw new RangeError(`Batch size must be between 1 and 5000 (requested: ${count})`);
    }

    const batch = new Array(requested);
    for (let i = 0; i < requested; i++) {
      batch[i] = this.nextId();
    }
    return batch;
  }

  decode(id) {
    const unpacked = BitTwiddler.unpack(id, this.layout);
    return {
      id: id.toString(),
      timestamp: unpacked.timestamp.toString(),
      date: new Date(Number(unpacked.timestamp)).toISOString(),
      workerId: Number(unpacked.workerId),
      sequence: Number(unpacked.sequence)
    };
  }
}
