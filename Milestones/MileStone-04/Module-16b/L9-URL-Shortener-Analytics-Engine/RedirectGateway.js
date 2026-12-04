/**
 * RedirectGateway.js - Unified URL Shortener & Click Telemetry Gateway Core
 *
 * Bridges Snowflake 64-bit ID generation, Base62 short links, multi-tier
 * PostgreSQL + Redis + L1 RAM caching, and non-blocking ring-buffered analytics.
 */

import { SnowflakeGenerator } from "./SnowflakeGenerator.js";
import { BitTwiddler } from "./BitTwiddler.js";
import { encodeBase62 } from "./UrlStore.js";

export class RedirectGateway {
  /**
   * @param {{ urlStore: import("./UrlStore.js").UrlStore, telemetry: import("./TelemetryPipeline.js").TelemetryPipeline, snowflake?: SnowflakeGenerator }} deps
   */
  constructor({ urlStore, telemetry, snowflake } = {}) {
    if (!urlStore || !telemetry) {
      throw new Error("RedirectGateway requires both urlStore and telemetry instances.");
    }
    this.urlStore = urlStore;
    this.telemetry = telemetry;
    this.snowflake = snowflake || new SnowflakeGenerator({ workerId: 1 });
    this.defaultMode = "production";
  }

  setMode(mode) {
    if (mode !== "production" && mode !== "naive") {
      throw new RangeError(`Unsupported gateway mode '${mode}'. Expected 'production' or 'naive'.`);
    }
    this.defaultMode = mode;
    return this.defaultMode;
  }

  /**
   * Challenge 1A (Category B): Create a Durable Snowflake-Backed Short Link
   *
   * @param {{ targetUrl: string, customCode?: string }} input
   */
  async shortenUrl({ targetUrl, customCode } = {}) {
    const id = this.snowflake.nextId();
    const shortCode =
      customCode && String(customCode).trim()
        ? String(customCode).trim()
        : encodeBase62(id);

    const saved = await this.urlStore.createLink({
      id,
      shortCode,
      targetUrl
    });

    return {
      snowflakeId: saved.id,
      decodedSnowflake: this.snowflake.decode(id),
      shortCode: saved.shortCode,
      targetUrl: saved.targetUrl,
      createdAt: saved.createdAt
    };
  }

  /**
   * Challenge 1B (Category B — Production Path): Cache-Aside Lookup + Buffered Telemetry
   *
   * Resolves targetUrl across L1 RAM -> L2 Redis -> PostgreSQL, drops missing 404s
   * before touching analytics, stamps a 64-bit Snowflake ID, and queues telemetry in < 1 us.
   *
   * @param {string} shortCode
   * @param {string} clientIp
   */
  async handleRedirectProduction(shortCode, clientIp) {
    const startNs = process.hrtime.bigint();
    const lookup = await this.urlStore.lookupCacheAside(shortCode);

    if (!lookup.found) {
      const totalMs = Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(3));
      return {
        found: false,
        shortCode,
        targetUrl: null,
        mode: "production",
        lookupTier: lookup.lookupTier,
        timing: {
          lookupMs: lookup.lookupMs,
          enqueueMs: 0,
          syncWaitMs: 0,
          totalMs
        }
      };
    }

    const snowflakeId = this.snowflake.nextId();
    const idStr = BitTwiddler.serialize(snowflakeId);
    const event = {
      snowflakeId: idStr,
      shortCode,
      ip: clientIp || "0.0.0.0",
      timestamp: Date.now()
    };

    const enq = this.telemetry.recordBuffered(event);
    const totalMs = Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(3));

    return {
      found: true,
      shortCode,
      targetUrl: lookup.targetUrl,
      snowflakeId: idStr,
      decodedSnowflake: this.snowflake.decode(snowflakeId),
      mode: "production",
      lookupTier: lookup.lookupTier,
      bufferedAccepted: enq.accepted,
      queueDepth: this.telemetry.batcher.buffer.size,
      timing: {
        lookupMs: lookup.lookupMs,
        enqueueMs: enq.enqueueMs,
        syncWaitMs: 0,
        totalMs
      }
    };
  }

  /**
   * Challenge 2 (Category B — Naive Path): Direct PostgreSQL + Blocking Sync Redis
   *
   * Queries PostgreSQL on every click with zero caching, then waits synchronously on
   * individual Redis writes before returning the 302 destination.
   *
   * @param {string} shortCode
   * @param {string} clientIp
   */
  async handleRedirectNaive(shortCode, clientIp) {
    const startNs = process.hrtime.bigint();
    const lookup = await this.urlStore.lookupDirectDb(shortCode);

    if (!lookup.found) {
      const totalMs = Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(3));
      return {
        found: false,
        shortCode,
        targetUrl: null,
        mode: "naive",
        lookupTier: lookup.lookupTier,
        timing: {
          lookupMs: lookup.lookupMs,
          enqueueMs: 0,
          syncWaitMs: 0,
          totalMs
        }
      };
    }

    const snowflakeId = this.snowflake.nextId();
    const idStr = BitTwiddler.serialize(snowflakeId);
    const event = {
      snowflakeId: idStr,
      shortCode,
      ip: clientIp || "0.0.0.0",
      timestamp: Date.now()
    };

    const syncRes = await this.telemetry.recordSynchronous(event);
    const totalMs = Number((Number(process.hrtime.bigint() - startNs) / 1_000_000).toFixed(3));

    return {
      found: true,
      shortCode,
      targetUrl: lookup.targetUrl,
      snowflakeId: idStr,
      decodedSnowflake: this.snowflake.decode(snowflakeId),
      mode: "naive",
      lookupTier: lookup.lookupTier,
      bufferedAccepted: false,
      queueDepth: this.telemetry.batcher.buffer.size,
      timing: {
        lookupMs: lookup.lookupMs,
        enqueueMs: 0,
        syncWaitMs: syncRes.syncWaitMs,
        totalMs
      }
    };
  }

  async resolveAndTrack(shortCode, clientIp, options = {}) {
    const mode = options.mode || this.defaultMode;
    if (mode === "naive") {
      return await this.handleRedirectNaive(shortCode, clientIp);
    }
    return await this.handleRedirectProduction(shortCode, clientIp);
  }
}

export default RedirectGateway;
