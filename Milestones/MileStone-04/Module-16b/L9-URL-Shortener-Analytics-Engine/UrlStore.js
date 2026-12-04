/**
 * UrlStore.js - Durable PostgreSQL Persistence + L1/L2 Cache-Aside Link Store
 *
 * Implements:
 *   - Base62 encoding/decoding for 64-bit Snowflake primary keys
 *   - Safe HTTP/HTTPS target validation and reserved slug protection
 *   - Naive direct PostgreSQL lookup (lookupDirectDb)
 *   - Production multi-tier cache-aside lookup (L1 LRU/TTL -> L2 Redis -> PostgreSQL)
 *     plus bounded 404 negative-miss caching to prevent DB penetration floods
 */

import { formatShortCodeForRank } from "./ClickEventGenerator.js";

const BASE62_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
const BASE62_RADIX = 62n;

export const RESERVED_SLUGS = new Set([
  "health",
  "metrics",
  "links",
  "analytics",
  "admin",
  "static",
  "favicon.ico",
  "robots.txt"
]);

/**
 * Encodes a non-negative BigInt or numeric string into Base62.
 * @param {bigint|number|string} value
 * @returns {string}
 */
export function encodeBase62(value) {
  let num = BigInt(value);
  if (num < 0n) {
    throw new RangeError("Base62 encoding requires a non-negative integer.");
  }
  if (num === 0n) {
    return BASE62_ALPHABET[0];
  }

  let chars = [];
  while (num > 0n) {
    const rem = Number(num % BASE62_RADIX);
    chars.push(BASE62_ALPHABET[rem]);
    num /= BASE62_RADIX;
  }
  return chars.reverse().join("");
}

/**
 * Decodes a Base62 string back into its original BigInt identifier.
 * @param {string} slug
 * @returns {bigint}
 */
export function decodeBase62(slug) {
  const str = String(slug || "").trim();
  if (!str) {
    throw new TypeError("Base62 slug cannot be empty.");
  }

  let acc = 0n;
  for (let i = 0; i < str.length; i++) {
    const idx = BASE62_ALPHABET.indexOf(str[i]);
    if (idx === -1) {
      throw new RangeError(`Invalid Base62 character '${str[i]}' in slug '${str}'.`);
    }
    acc = acc * BASE62_RADIX + BigInt(idx);
  }
  return acc;
}

/**
 * Validates HTTP(S) target URLs to block unsafe schemes (e.g. javascript:).
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeTargetUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    const err = new Error("Provide a valid http:// or https:// targetUrl.");
    err.statusCode = 400;
    throw err;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    const err = new Error("Only http:// and https:// destination URLs are permitted.");
    err.statusCode = 400;
    throw err;
  }

  return parsed.toString();
}

/**
 * Validates custom or generated short codes against route collisions.
 * @param {string} code
 * @returns {string}
 */
export function validateShortCode(code) {
  const trimmed = String(code || "").trim();
  if (!/^[a-zA-Z0-9_-]{3,32}$/.test(trimmed)) {
    const err = new Error("shortCode must be 3 to 32 characters using letters, numbers, '-', or '_'.");
    err.statusCode = 400;
    throw err;
  }
  if (RESERVED_SLUGS.has(trimmed.toLowerCase())) {
    const err = new Error(`shortCode '${trimmed}' is reserved by the gateway API.`);
    err.statusCode = 400;
    throw err;
  }
  return trimmed;
}

export class UrlStore {
  /**
   * @param {import("pg").Pool} dbPool
   * @param {import("ioredis").default} redisClient
   * @param {Object} [options]
   */
  constructor(dbPool, redisClient, options = {}) {
    if (!dbPool || !redisClient) {
      throw new Error("UrlStore requires both a PostgreSQL pool and a Redis client.");
    }
    this.db = dbPool;
    this.redis = redisClient;
    this.redisPrefix = options.redisPrefix || "l9:url";

    // Bounded L1 RAM cache with TTL and LRU eviction
    this.l1MaxEntries = options.l1MaxEntries ?? 5000;
    this.l1TtlMs = options.l1TtlMs ?? 30000;
    this.l1Cache = new Map();

    // Bounded negative-miss cache preventing 404 probes from hammering PostgreSQL
    this.negativeMaxEntries = options.negativeMaxEntries ?? 2000;
    this.negativeTtlMs = options.negativeTtlMs ?? 5000;
    this.negativeCache = new Map();

    this.l2TtlSeconds = options.l2TtlSeconds ?? 3600;

    this.stats = {
      l1Hits: 0,
      l1NegativeHits: 0,
      l2Hits: 0,
      postgresMissFills: 0,
      postgres404s: 0,
      directDbReads: 0,
      l2Errors: 0
    };
  }

  getRedisKey(shortCode) {
    return `${this.redisPrefix}:${shortCode}`;
  }

  _l1Get(shortCode) {
    const entry = this.l1Cache.get(shortCode);
    if (!entry) {
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.l1Cache.delete(shortCode);
      return null;
    }
    // Refresh insertion order for O(1) LRU behavior
    this.l1Cache.delete(shortCode);
    this.l1Cache.set(shortCode, entry);
    return entry.targetUrl;
  }

  _l1Set(shortCode, targetUrl) {
    if (this.l1Cache.has(shortCode)) {
      this.l1Cache.delete(shortCode);
    } else if (this.l1Cache.size >= this.l1MaxEntries) {
      const oldestKey = this.l1Cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.l1Cache.delete(oldestKey);
      }
    }
    this.l1Cache.set(shortCode, {
      targetUrl,
      expiresAt: Date.now() + this.l1TtlMs
    });
  }

  _negativeHas(shortCode) {
    const expiresAt = this.negativeCache.get(shortCode);
    if (expiresAt === undefined) {
      return false;
    }
    if (Date.now() > expiresAt) {
      this.negativeCache.delete(shortCode);
      return false;
    }
    return true;
  }

  _negativeSet(shortCode) {
    if (this.negativeCache.has(shortCode)) {
      this.negativeCache.delete(shortCode);
    } else if (this.negativeCache.size >= this.negativeMaxEntries) {
      const oldestKey = this.negativeCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.negativeCache.delete(oldestKey);
      }
    }
    this.negativeCache.set(shortCode, Date.now() + this.negativeTtlMs);
  }

  /**
   * Seeds the canonical 1,000 Zipfian short links into PostgreSQL idempotently.
   * Uses MTU-safe 5-row INSERT chunks (< 700 B per SQL wire packet) so cloud
   * overlay tunnels never drop multi-KB inserts, plus an instant PK range pre-check.
   *
   * @param {number} [count=1000]
   * @returns {Promise<{ seeded: number, totalRows: number }>}
   */
  async ensureSeeded(count = 1000) {
    const baseSnowflake = 1860928905016266000n;
    const minSeedId = (baseSnowflake + 1n).toString();
    const maxSeedId = (baseSnowflake + BigInt(count)).toString();

    await this.db.query(
      "DELETE FROM short_links WHERE id = $1 AND short_code <> $2",
      ["1860928905016266002", "sys-des3"]
    );

    const existingSeedRes = await this.db.query(
      "SELECT COUNT(*)::int AS seeded_count FROM short_links WHERE id BETWEEN $1 AND $2",
      [minSeedId, maxSeedId]
    );
    if (existingSeedRes.rows[0].seeded_count >= count) {
      const totalRes = await this.db.query("SELECT COUNT(*)::int AS total FROM short_links");
      return {
        seeded: 0,
        totalRows: totalRes.rows[0].total
      };
    }

    const chunkSize = 5;
    const maxConcurrency = 4;
    const chunks = [];

    for (let start = 1; start <= count; start += chunkSize) {
      const end = Math.min(count, start + chunkSize - 1);
      const values = [];
      const placeholders = [];

      for (let rank = start; rank <= end; rank++) {
        const shortCode = formatShortCodeForRank(rank);
        const id = (baseSnowflake + BigInt(rank)).toString();
        const targetUrl =
          shortCode === "sys-des3"
            ? "https://poridhi.io/course-details/6a3136136dd1908ae3644bde"
            : `https://poridhi.io/labs/m16b/${shortCode}`;
        const baseIdx = (rank - start) * 3;
        placeholders.push(`($${baseIdx + 1},$${baseIdx + 2},$${baseIdx + 3})`);
        values.push(id, shortCode, targetUrl);
      }

      chunks.push({ placeholders, values });
    }

    let totalSeeded = 0;
    for (let i = 0; i < chunks.length; i += maxConcurrency) {
      const wave = chunks.slice(i, i + maxConcurrency);
      const results = await Promise.all(
        wave.map(({ placeholders, values }) =>
          this.db.query(
            `INSERT INTO short_links (id,short_code,target_url)
             VALUES ${placeholders.join(",")}
             ON CONFLICT DO NOTHING`,
            values
          )
        )
      );
      for (const r of results) {
        totalSeeded += r.rowCount || 0;
      }
    }

    const countRes = await this.db.query("SELECT COUNT(*)::int AS total FROM short_links");
    return {
      seeded: totalSeeded,
      totalRows: countRes.rows[0].total
    };
  }

  /**
   * Persists a newly created short link in PostgreSQL and warms L2 Redis + L1 RAM.
   *
   * @param {{ id: bigint|string, shortCode: string, targetUrl: string }} params
   */
  async createLink({ id, shortCode, targetUrl }) {
    const validCode = validateShortCode(shortCode);
    const validUrl = normalizeTargetUrl(targetUrl);
    const idStr = BigInt(id).toString();

    let row;
    try {
      const res = await this.db.query(
        `INSERT INTO short_links (id, short_code, target_url)
         VALUES ($1, $2, $3)
         RETURNING id::text AS id, short_code, target_url, created_at`,
        [idStr, validCode, validUrl]
      );
      row = res.rows[0];
    } catch (err) {
      if (err.code === "23505") {
        const conflictErr = new Error(`Short code '${validCode}' already exists.`);
        conflictErr.statusCode = 409;
        throw conflictErr;
      }
      throw err;
    }

    this.negativeCache.delete(validCode);
    this._l1Set(validCode, validUrl);

    try {
      await this.redis.setex(this.getRedisKey(validCode), this.l2TtlSeconds, validUrl);
    } catch {
      this.stats.l2Errors++;
    }

    return {
      id: row.id,
      shortCode: row.short_code,
      targetUrl: row.target_url,
      createdAt: row.created_at
    };
  }

  /**
   * NAIVE LOOKUP: Queries PostgreSQL directly on every click with zero L1/L2 caching.
   *
   * @param {string} shortCode
   */
  async lookupDirectDb(shortCode) {
    const startNs = process.hrtime.bigint();
    this.stats.directDbReads++;

    const res = await this.db.query(
      "SELECT target_url FROM short_links WHERE short_code = $1",
      [shortCode]
    );
    const lookupMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;

    if (res.rows.length === 0) {
      return {
        found: false,
        shortCode,
        targetUrl: null,
        lookupTier: "POSTGRES_404",
        lookupMs: Number(lookupMs.toFixed(3))
      };
    }

    return {
      found: true,
      shortCode,
      targetUrl: res.rows[0].target_url,
      lookupTier: "POSTGRES_DIRECT",
      lookupMs: Number(lookupMs.toFixed(3))
    };
  }

  /**
   * PRODUCTION CACHE-ASIDE LOOKUP: L1 RAM LRU -> L2 Cloud Redis -> PostgreSQL backfill.
   * Negative-caches 404 misses for 5 seconds so bot probes never penetrate to SQL.
   *
   * @param {string} shortCode
   */
  async lookupCacheAside(shortCode) {
    const startNs = process.hrtime.bigint();

    // 1. L1 Bounded RAM Cache
    const l1Hit = this._l1Get(shortCode);
    if (l1Hit !== null) {
      this.stats.l1Hits++;
      const lookupMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      return {
        found: true,
        shortCode,
        targetUrl: l1Hit,
        lookupTier: "L1_RAM",
        lookupMs: Number(lookupMs.toFixed(3))
      };
    }

    // 2. Bounded Negative-Miss Cache
    if (this._negativeHas(shortCode)) {
      this.stats.l1NegativeHits++;
      const lookupMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      return {
        found: false,
        shortCode,
        targetUrl: null,
        lookupTier: "L1_NEGATIVE",
        lookupMs: Number(lookupMs.toFixed(3))
      };
    }

    // 3. L2 Cloud Redis Lookaside (resilient fallback to Postgres on Redis blip)
    const redisKey = this.getRedisKey(shortCode);
    try {
      const l2Hit = await this.redis.get(redisKey);
      if (l2Hit !== null) {
        this.stats.l2Hits++;
        this._l1Set(shortCode, l2Hit);
        const lookupMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
        return {
          found: true,
          shortCode,
          targetUrl: l2Hit,
          lookupTier: "L2_REDIS",
          lookupMs: Number(lookupMs.toFixed(3))
        };
      }
    } catch {
      this.stats.l2Errors++;
    }

    // 4. Durable PostgreSQL Source-of-Truth Fallback + Backfill
    const res = await this.db.query(
      "SELECT target_url FROM short_links WHERE short_code = $1",
      [shortCode]
    );

    if (res.rows.length === 0) {
      this.stats.postgres404s++;
      this._negativeSet(shortCode);
      const lookupMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      return {
        found: false,
        shortCode,
        targetUrl: null,
        lookupTier: "POSTGRES_404",
        lookupMs: Number(lookupMs.toFixed(3))
      };
    }

    const targetUrl = res.rows[0].target_url;
    this.stats.postgresMissFills++;
    this._l1Set(shortCode, targetUrl);

    try {
      await this.redis.setex(redisKey, this.l2TtlSeconds, targetUrl);
    } catch {
      this.stats.l2Errors++;
    }

    const lookupMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    return {
      found: true,
      shortCode,
      targetUrl,
      lookupTier: "POSTGRES_MISS",
      lookupMs: Number(lookupMs.toFixed(3))
    };
  }

  /**
   * Lists seeded and newly created short links from PostgreSQL.
   * @param {number} [limit=20]
   */
  async listLinks(limit = 20) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
    const res = await this.db.query(
      `SELECT id::text AS id, short_code, target_url, created_at
       FROM short_links
       ORDER BY id DESC
       LIMIT $1`,
      [safeLimit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      shortCode: r.short_code,
      targetUrl: r.target_url,
      createdAt: r.created_at
    }));
  }

  /**
   * Evicts L1 RAM entries and L2 Redis URL cache keys using non-blocking SCAN.
   */
  async evictCaches({ clearL1 = true, clearL2 = true } = {}) {
    const l1Cleared = clearL1 ? this.l1Cache.size + this.negativeCache.size : 0;
    if (clearL1) {
      this.l1Cache.clear();
      this.negativeCache.clear();
    }

    let l2Cleared = 0;
    if (clearL2) {
      let cursor = "0";
      const pattern = `${this.redisPrefix}:*`;
      do {
        const [nextCursor, keys] = await this.redis.scan(cursor, "MATCH", pattern, "COUNT", 250);
        cursor = nextCursor;
        if (keys.length > 0) {
          l2Cleared += await this.redis.del(...keys);
        }
      } while (cursor !== "0");
    }

    return { l1Cleared, l2Cleared };
  }

  getCacheStats() {
    return {
      l1Entries: this.l1Cache.size,
      l1Capacity: this.l1MaxEntries,
      l1TtlMs: this.l1TtlMs,
      negativeEntries: this.negativeCache.size,
      ...this.stats
    };
  }
}

export default UrlStore;
