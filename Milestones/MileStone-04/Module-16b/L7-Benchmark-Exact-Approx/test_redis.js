/**
 * test_redis.js - Standalone Redis Connectivity and HyperLogLog Verification
 *
 * Verifies Redis network connectivity, ACL credentials, PFADD/PFCOUNT support,
 * and HINCRBY hash commands against your Poridhi Cloud Redis instance.
 */

import { createRedisClient, REDIS_HOST, REDIS_PORT, REDIS_USERNAME } from "./redisClient.js";

async function runRedisVerification() {
  console.log("=".repeat(75));
  console.log("  REDIS CONNECTIVITY AND HYPERLOGLOG CAPABILITY CHECK");
  console.log("=".repeat(75));
  console.log(`[*] Target Host    : ${REDIS_HOST}:${REDIS_PORT}`);
  console.log(`[*] ACL Username   : ${REDIS_USERNAME}`);

  const redis = createRedisClient();
  const hllKey = "test:l7:visitors:hll";
  const hashKey = "test:l7:urls:hash";

  try {
    console.log("\n[1/4] Testing Redis PING...");
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== "PONG") {
      throw new Error(`Expected 'PONG' response from Redis, received: '${pong}'`);
    }
    console.log("      [PASS] Connection established. Redis responded with PONG.");

    console.log("\n[2/4] Testing Native Redis HyperLogLog (PFADD / PFCOUNT)...");
    await redis.del(hllKey, hashKey);
    await redis.pfadd(hllKey, "45.10.20.1", "45.10.20.2", "45.10.20.1");
    const uniqueCount = await redis.pfcount(hllKey);
    console.log(`      Added 3 events (2 unique IPs) -> PFCOUNT = ${uniqueCount}`);
    if (uniqueCount !== 2) {
      throw new Error(`Expected PFCOUNT 2, received: ${uniqueCount}`);
    }
    console.log("      [PASS] Native HyperLogLog verified.");

    console.log("\n[3/4] Testing Exact Hash Counter (HINCRBY / HGET)...");
    await redis.hincrby(hashKey, "/api/v1/feed", 3);
    const urlCount = Number(await redis.hget(hashKey, "/api/v1/feed"));
    console.log(`      Incremented '/api/v1/feed' by 3 -> HGET = ${urlCount}`);
    if (urlCount !== 3) {
      throw new Error(`Expected hash count 3, received: ${urlCount}`);
    }
    console.log("      [PASS] Exact hash operation verified.");

    console.log("\n[4/4] Cleaning up test keys...");
    await redis.del(hllKey, hashKey);
    console.log("      [PASS] Test keys cleaned up.");

    console.log("\n[+] Redis verification successful! Ready for streaming analytics.\n");
  } catch (err) {
    console.error("\n[FAIL] Redis Connection Failed:");
    console.error(`       Error: ${err.message}`);
    console.error("\n[DIAGNOSTIC GUIDANCE]:");
    console.error('1. In the Poridhi Lab left-hand sidebar, click "Database" and verify your Redis instance is active.');
    console.error("2. Copy the Host, Port, Username, and Password from the connection popup tray.");
    console.error("3. Update REDIS_HOST, REDIS_PORT, REDIS_USERNAME, and REDIS_PASSWORD in redisClient.js.");
    process.exitCode = 1;
  } finally {
    try {
      await redis.quit();
    } catch {
      redis.disconnect();
    }
  }
}

runRedisVerification();
