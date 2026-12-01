/**
 * LogStreamer.js - Memory-Bounded Streaming NDJSON Access Log Parser
 *
 * Streams large access log files line by line using a fixed 64 KB I/O buffer
 * instead of loading and JSON.parse()-ing the entire file into V8 heap memory.
 */

import fs from "node:fs";
import readline from "node:readline";

/**
 * Parses a single NDJSON access log line into a normalized event object.
 * Returns null for blank or malformed lines.
 *
 * @param {string} line Raw NDJSON line
 * @returns {{ ts: number, ip: string, method: string, url: string, status: number } | null}
 */
export function parseLogLine(line) {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }

  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed.url !== "string" || typeof parsed.ip !== "string") {
      return null;
    }

    return {
      ts: Number(parsed.ts) || 0,
      ip: parsed.ip,
      method: typeof parsed.method === "string" ? parsed.method : "GET",
      url: parsed.url,
      status: Number(parsed.status) || 200
    };
  } catch {
    return null;
  }
}

/**
 * Streams an NDJSON log file in bounded batches with async backpressure.
 *
 * @param {string} filePath Path to access_logs.ndjson
 * @param {Function} onBatch Async callback invoked with each batch array
 * @param {Object} options Optional batchSize, limit, and highWaterMark
 * @returns {Promise<{ totalLines: number, validEvents: number, malformedLines: number, elapsedMs: number, readBufferBytes: number }>}
 */
export async function streamAccessLogs(filePath, onBatch, options = {}) {
  const batchSize = Math.max(1, Math.floor(options.batchSize || 5000));
  const limit = options.limit ? Math.max(1, Math.floor(options.limit)) : Infinity;
  const highWaterMark = options.highWaterMark || 64 * 1024;

  const startNs = process.hrtime.bigint();
  const fileStream = fs.createReadStream(filePath, {
    encoding: "utf8",
    highWaterMark
  });

  const rl = readline.createInterface({
    input: fileStream,
    crlfDelay: Infinity
  });

  let batch = [];
  let totalLines = 0;
  let validEvents = 0;
  let malformedLines = 0;

  try {
    for await (const line of rl) {
      totalLines++;
      const event = parseLogLine(line);
      if (!event) {
        if (line.trim().length > 0) {
          malformedLines++;
        }
        continue;
      }

      batch.push(event);
      validEvents++;

      if (batch.length >= batchSize) {
        await onBatch(batch);
        batch = [];
      }

      if (validEvents >= limit) {
        break;
      }
    }

    if (batch.length > 0) {
      await onBatch(batch);
      batch = [];
    }
  } finally {
    rl.close();
    fileStream.destroy();
  }

  const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
  return {
    totalLines,
    validEvents,
    malformedLines,
    elapsedMs,
    readBufferBytes: highWaterMark
  };
}

export default { parseLogLine, streamAccessLogs };
