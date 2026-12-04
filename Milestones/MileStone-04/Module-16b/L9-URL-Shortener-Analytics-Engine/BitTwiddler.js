/**
 * BitTwiddler provides deterministic 64-bit binary packing, masking,
 * and serialization utilities for distributed unique identifiers.
 */
export class BitTwiddler {
  static createMask(bits) {
    return (1n << BigInt(bits)) - 1n;
  }

  static pack({ timestamp, workerId, sequence }, layout) {
    const epochTime = BigInt(timestamp) - layout.epoch;
    if (epochTime < 0n) {
      throw new RangeError(`Timestamp ${timestamp} is earlier than epoch ${layout.epoch}`);
    }

    const maxTimestamp = this.createMask(layout.timestampBits);
    const maxWorker = this.createMask(layout.workerBits);
    const maxSequence = this.createMask(layout.sequenceBits);

    const maskedTime = (epochTime / layout.timeUnitMs) & maxTimestamp;
    const maskedWorker = BigInt(workerId) & maxWorker;
    const maskedSeq = BigInt(sequence) & maxSequence;

    let packed = (maskedTime << layout.timestampShift) |
                 (maskedWorker << layout.workerShift) |
                 maskedSeq;

    if (layout.signBits === 1) {
      packed = packed & ~(1n << 63n);
    }

    return packed;
  }

  static unpack(id, layout) {
    const rawId = BigInt(id);
    const maxTimestamp = this.createMask(layout.timestampBits);
    const maxWorker = this.createMask(layout.workerBits);
    const maxSequence = this.createMask(layout.sequenceBits);

    const maskedSeq = rawId & maxSequence;
    const maskedWorker = (rawId >> layout.workerShift) & maxWorker;
    const maskedTime = (rawId >> layout.timestampShift) & maxTimestamp;

    const absoluteTimestamp = (maskedTime * layout.timeUnitMs) + layout.epoch;

    return {
      timestamp: absoluteTimestamp,
      workerId: maskedWorker,
      sequence: maskedSeq
    };
  }

  static idForTimestamp(timestampMs, layout) {
    const epochTime = BigInt(timestampMs) - layout.epoch;
    const maskedTime = (epochTime / layout.timeUnitMs) & this.createMask(layout.timestampBits);
    return maskedTime << layout.timestampShift;
  }

  static serialize(id) {
    return id.toString();
  }

  static deserialize(str) {
    return BigInt(str);
  }
}
