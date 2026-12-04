/**
 * test_connections.js - Standalone Cloud PostgreSQL & Cloud Redis Connectivity Gate
 *
 * Validates both Cloud PostgreSQL (table creation + write/read/delete)
 * and Cloud Redis (PING + INCRBY + PFADD/PFCOUNT) before running the gateway.
 */

import {
  createDbPool,
  ensureSchema,
  diagnosePgError,
  PG_HOST,
  PG_PORT,
  PG_USER
} from "./dbClient.js";
import {
  createRedisClient,
  REDIS_HOST,
  REDIS_PORT,
  REDIS_USERNAME
} from "./redisClient.js";

async function runConnectionChecks() {
  console.log("=".repeat(76));
  console.log("  CLOUD INFRASTRUCTURE CHECK: POSTGRESQL + REDIS");
  console.log("=".repeat(76));

  const effectivePgHost = process.env.PG_HOST || PG_HOST;
  const effectivePgPort = process.env.PG_PORT || PG_PORT;
  const effectivePgUser = process.env.PG_USER || PG_USER;
  const effectiveRedisHost = process.env.REDIS_HOST || REDIS_HOST;
  const effectiveRedisPort = process.env.REDIS_PORT || REDIS_PORT;
  const effectiveRedisUser = process.env.REDIS_USERNAME || REDIS_USERNAME;

  console.log(`[*] PostgreSQL Target : ${effectivePgUser}@${effectivePgHost}:${effectivePgPort}`);
  console.log(`[*] Redis Target      : ${effectiveRedisUser}@${effectiveRedisHost}:${effectiveRedisPort}\n`);

  const pool = createDbPool();
  const redis = createRedisClient();

  let failed = false;

  // 1. Verify PostgreSQL
  try {
    console.log("[1/4] Connecting to Cloud PostgreSQL and verifying SELECT NOW()...");
    const timeRes = await pool.query("SELECT NOW() AS server_time, version() AS pg_version");
    console.log(`      [PASS] PostgreSQL connected (${timeRes.rows[0].pg_version.split(",")[0]}).`);

    console.log("[2/4] Initializing short_links schema and testing BIGINT Snowflake round-trip...");
    await ensureSchema(pool);
    const probeId = "1000000000000000999";
    const probeCode = "__l9_probe__";
    await pool.query("DELETE FROM short_links WHERE id = $1 OR short_code = $2", [probeId, probeCode]);
    await pool.query(
      `INSERT INTO short_links (id, short_code, target_url)
       VALUES ($1, $2, $3)`,
      [probeId, probeCode, "https://poridhi.io/course-details/6a3136136dd1908ae3644bde"]
    );
    const readBack = await pool.query(
      "SELECT id::text, short_code, target_url FROM short_links WHERE short_code = $1",
      [probeCode]
    );
    if (readBack.rows.length !== 1 || readBack.rows[0].id !== probeId) {
      throw new Error("PostgreSQL probe row verification failed.");
    }
    await pool.query("DELETE FROM short_links WHERE short_code = $1", [probeCode]);
    console.log("      [PASS] PostgreSQL short_links schema + BIGINT CRUD verified.\n");
  } catch (err) {
    failed = true;
    console.error("[FAIL] PostgreSQL Verification Failed:");
    diagnosePgError(err, effectivePgHost, effectivePgPort);
    console.error("       Update PG_HOST, PG_PORT, PG_USER, and PG_PASSWORD in dbClient.js.\n");
  } finally {
    await pool.end().catch(() => {});
  }

  // 2. Verify Redis
  try {
    console.log("[3/4] Connecting to Cloud Redis and testing PING...");
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== "PONG") {
      throw new Error(`Expected PONG from Redis, received: ${pong}`);
    }
    console.log("      [PASS] Redis responded with PONG.");

    console.log("[4/4] Testing Sharded INCRBY and HyperLogLog (PFADD / PFCOUNT)...");
    const testCounterKey = "test:l9:counter:probe:shard_0";
    const testHllKey = "test:l9:visitors:hll";
    await redis.del(testCounterKey, testHllKey);

    const pipeline = redis.pipeline();
    pipeline.incrby(testCounterKey, 5);
    pipeline.pfadd(testHllKey, "45.10.20.1", "45.10.20.2", "45.10.20.1");
    await pipeline.exec();

    const [counterVal, uniqueVal] = await Promise.all([
      redis.get(testCounterKey),
      redis.pfcount(testHllKey)
    ]);

    if (Number(counterVal) !== 5 || Number(uniqueVal) !== 2) {
      throw new Error(`Unexpected Redis probe values: counter=${counterVal}, pfcount=${uniqueVal}`);
    }

    await redis.del(testCounterKey, testHllKey);
    console.log("      [PASS] Redis pipelined INCRBY (5) and PFCOUNT (2 uniques) verified.\n");
  } catch (err) {
    failed = true;
    console.error("[FAIL] Redis Verification Failed:");
    console.error(`       ${err.message}`);
    console.error("       Update REDIS_HOST, REDIS_PORT, REDIS_USERNAME, and REDIS_PASSWORD in redisClient.js.\n");
  } finally {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  }

  if (failed) {
    process.exitCode = 1;
    console.error("[!] One or more Cloud database checks failed. Check credentials in dbClient.js / redisClient.js.\n");
  } else {
    console.log("[+] Both Cloud PostgreSQL and Cloud Redis verified! Ready for Lab 9.\n");
  }
}

runConnectionChecks();
