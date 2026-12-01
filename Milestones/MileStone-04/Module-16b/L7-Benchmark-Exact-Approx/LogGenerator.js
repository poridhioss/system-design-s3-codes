/**
 * LogGenerator.js - Deterministic 500,000-Event Web Access Log Generator
 *
 * Generates realistic newline-delimited JSON (NDJSON) HTTP access logs locally
 * on the VM without bloating Git repositories.
 *
 * Workload characteristics:
 * - Fixed Mulberry32 PRNG seed for identical results across every machine
 * - 15,000 URL paths following a Zipfian power-law distribution (alpha = 0.95)
 * - ~210,000 distinct visitor IPv4 addresses across 500,000 requests
 *   (mixing repeat active clients/crawlers with long-tail unique visitors)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LOG_FILE = path.join(__dirname, "access_logs.ndjson");
export const DEFAULT_EVENT_COUNT = 500_000;

const TOP_URL_ROUTES = [
  "/api/v1/feed",
  "/api/v1/products/trending",
  "/checkout",
  "/login",
  "/search",
  "/api/v1/cart",
  "/pricing",
  "/docs/quickstart",
  "/api/v1/notifications",
  "/profile"
];

const HTTP_METHODS = ["GET", "GET", "GET", "GET", "POST"];
const STATUS_CODES = [200, 200, 200, 200, 200, 201, 304, 404];

export class LogGenerator {
  /**
   * @param {Object} options
   * @param {number} options.seed Deterministic PRNG seed
   * @param {number} options.urlUniverse Distinct URL count
   * @param {number} options.zipfAlpha Power-law skew factor
   * @param {number} options.visitorPool Distinct visitor IP pool size
   */
  constructor(options = {}) {
    this.seed = (options.seed ?? 20261201) >>> 0;
    this.state = this.seed;
    this.urlUniverse = options.urlUniverse ?? 15_000;
    this.zipfAlpha = options.zipfAlpha ?? 0.95;
    this.repeatPoolSize = options.repeatPoolSize ?? 2_000;
    this.visitorPool = options.visitorPool ?? 320_000;
    this.baseTimestampMs = 1764583200000;

    // Precompute normalized Zipfian CDF for fast O(log N) binary search
    this.cdf = new Float64Array(this.urlUniverse);
    let cumulative = 0.0;
    for (let rank = 1; rank <= this.urlUniverse; rank++) {
      cumulative += 1.0 / Math.pow(rank, this.zipfAlpha);
      this.cdf[rank - 1] = cumulative;
    }
    const total = this.cdf[this.urlUniverse - 1];
    for (let i = 0; i < this.urlUniverse; i++) {
      this.cdf[i] /= total;
    }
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
    let high = this.urlUniverse - 1;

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

  _formatUrl(rank) {
    if (rank <= TOP_URL_ROUTES.length) {
      return TOP_URL_ROUTES[rank - 1];
    }
    return `/items/${rank}`;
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
      // 25% of traffic comes from repeat active clients / crawlers
      const idx = Math.floor(this._nextFloat() * this.repeatPoolSize);
      return this._formatIp(idx);
    }
    const idx = this.repeatPoolSize + Math.floor(this._nextFloat() * this.visitorPool);
    return this._formatIp(idx);
  }

  nextEvent(seqIndex = 0) {
    const rank = this._sampleZipfRank();
    const url = this._formatUrl(rank);
    const ip = this._sampleIp();
    const method = HTTP_METHODS[Math.floor(this._nextFloat() * HTTP_METHODS.length)];
    const status = STATUS_CODES[Math.floor(this._nextFloat() * STATUS_CODES.length)];
    const ts = this.baseTimestampMs + seqIndex * 2;
    return { ts, ip, method, url, status };
  }

  reset() {
    this.state = this.seed;
  }
}

/**
 * Generates an NDJSON access log file deterministically using buffered chunks.
 * @param {string} filePath Output file path
 * @param {number} count Number of events to generate (default 500,000)
 * @returns {{ filePath: string, count: number, bytes: number, elapsedMs: number }}
 */
export function generateLogFile(filePath = DEFAULT_LOG_FILE, count = DEFAULT_EVENT_COUNT) {
  const generator = new LogGenerator();
  const startNs = process.hrtime.bigint();
  const fd = fs.openSync(filePath, "w");
  const chunkSize = 5000;
  let buffer = "";

  try {
    for (let i = 0; i < count; i++) {
      buffer += JSON.stringify(generator.nextEvent(i)) + "\n";
      if ((i + 1) % chunkSize === 0) {
        fs.writeSync(fd, buffer);
        buffer = "";
      }
    }
    if (buffer.length > 0) {
      fs.writeSync(fd, buffer);
    }
  } finally {
    fs.closeSync(fd);
  }

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  const stats = fs.statSync(filePath);
  return { filePath, count, bytes: stats.size, elapsedMs };
}

/**
 * Ensures the NDJSON dataset exists before streaming or benchmarking.
 * @param {string} filePath
 * @param {number} count
 */
export function ensureLogFile(filePath = DEFAULT_LOG_FILE, count = DEFAULT_EVENT_COUNT) {
  if (fs.existsSync(filePath)) {
    const stats = fs.statSync(filePath);
    if (stats.size > 0) {
      return { filePath, existed: true, bytes: stats.size };
    }
  }
  const generated = generateLogFile(filePath, count);
  return { ...generated, existed: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const requestedCount = Number(process.argv[2]) || DEFAULT_EVENT_COUNT;
  console.log(`Generating ${requestedCount.toLocaleString()} deterministic web access logs...`);
  const result = generateLogFile(DEFAULT_LOG_FILE, requestedCount);
  const sizeMB = (result.bytes / (1024 * 1024)).toFixed(2);
  console.log(
    `[+] Wrote ${result.count.toLocaleString()} events (${sizeMB} MB) to ${path.basename(result.filePath)} in ${result.elapsedMs.toFixed(2)} ms`
  );
}

export default LogGenerator;
