/**
 * ClickEventGenerator.js - Deterministic Zipfian Click Telemetry Generator
 *
 * Emits reproducible click traffic payloads { snowflakeId, shortCode, ip, timestamp }
 * matching our seeded URL catalog directly in memory (zero disk log files).
 */

export const HOT_SHORT_CODES = [
  "go-k8s",
  "sys-des3",
  "redis-lab",
  "node-perf",
  "cms-docs",
  "hll-paper",
  "kafka-tips",
  "otel-guide",
  "fluent-bit",
  "ring-buf"
];

export function formatShortCodeForRank(rank) {
  if (rank <= HOT_SHORT_CODES.length) {
    return HOT_SHORT_CODES[rank - 1];
  }
  return `ln-${rank.toString(36)}`;
}

export class ClickEventGenerator {
  constructor(options = {}) {
    this.seed = (options.seed ?? 20261202) >>> 0;
    this.state = this.seed;
    this.codeUniverse = options.codeUniverse ?? 1000;
    this.zipfAlpha = options.zipfAlpha ?? 0.95;
    this.repeatPoolSize = options.repeatPoolSize ?? 500;
    this.visitorPool = options.visitorPool ?? 20000;
    this.baseTimestampMs = options.baseTimestampMs ?? 1764660000000;
    this.baseSnowflake = 1860928905016266764n;

    this.cdf = new Float64Array(this.codeUniverse);
    let cumulative = 0.0;
    for (let rank = 1; rank <= this.codeUniverse; rank++) {
      cumulative += 1.0 / Math.pow(rank, this.zipfAlpha);
      this.cdf[rank - 1] = cumulative;
    }
    const total = this.cdf[this.codeUniverse - 1];
    for (let i = 0; i < this.codeUniverse; i++) {
      this.cdf[i] /= total;
    }
  }

  reset(seed = this.seed) {
    this.state = seed >>> 0;
  }

  _nextFloat() {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  _sampleZipfRank() {
    const u = this._nextFloat();
    let low = 0;
    let high = this.codeUniverse - 1;

    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.cdf[mid] >= u) {
        high = mid;
      } else {
        low = mid + 1;
      }
    }
    return low + 1;
  }

  _formatIp(visitorIndex) {
    const o1 = 45 + ((visitorIndex >>> 16) & 0x3f);
    const o2 = (visitorIndex >>> 8) & 0xff;
    const o3 = visitorIndex & 0xff;
    const o4 = ((Math.imul(visitorIndex, 131) + 17) & 0xfe) + 1;
    return `${o1}.${o2}.${o3}.${o4}`;
  }

  _sampleIp() {
    const u = this._nextFloat();
    if (u < 0.25) {
      const idx = Math.floor(this._nextFloat() * this.repeatPoolSize);
      return this._formatIp(idx);
    }
    const idx = this.repeatPoolSize + Math.floor(this._nextFloat() * this.visitorPool);
    return this._formatIp(idx);
  }

  nextEvent(seq = 0) {
    const rank = this._sampleZipfRank();
    return {
      snowflakeId: (this.baseSnowflake + BigInt(seq)).toString(),
      shortCode: formatShortCodeForRank(rank),
      ip: this._sampleIp(),
      timestamp: this.baseTimestampMs + seq
    };
  }

  generateBatch(count) {
    const events = new Array(count);
    for (let i = 0; i < count; i++) {
      events[i] = this.nextEvent(i);
    }
    return events;
  }
}

export default ClickEventGenerator;
