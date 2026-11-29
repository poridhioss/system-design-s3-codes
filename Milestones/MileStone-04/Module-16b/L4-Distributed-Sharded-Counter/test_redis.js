/**
 * test_redis.js - Standalone Redis Connectivity & Operations Verification
 *
 * Verifies Redis network connectivity, ACL credentials, and basic atomic operations
 * against your Poridhi Cloud Redis instance.
 */

import { createRedisClient, REDIS_HOST, REDIS_PORT, REDIS_USERNAME } from "./redisClient.js";

async function runRedisVerification() {
  console.log("=".repeat(75));
  console.log("  REDIS CONNECTIVITY & OPERATIONS VERIFICATION");
  console.log("=".repeat(75));
  console.log(`[*] Target Host    : ${REDIS_HOST}:${REDIS_PORT}`);
  console.log(`[*] ACL Username   : ${REDIS_USERNAME}`);

  const redis = createRedisClient();

  try {
    // 1. Test PING
    console.log("\n[1/3] Testing Redis PING...");
    await redis.connect();
    const pong = await redis.ping();
    if (pong !== "PONG") {
      throw new Error(`Expected 'PONG' response from Redis, received: '${pong}'`);
    }
    console.log("      [PASS] Connection established. Redis responded with PONG.");

    // 2. Test Atomic Write & Read (INCRBY / GET)
    console.log("\n[2/3] Testing Atomic Write & Read (INCRBY / GET)...");
    const testKey = "test:connection:counter";
    await redis.del(testKey);

    const val1 = await redis.incrby(testKey, 5);
    const val2 = await redis.incrby(testKey, 3);
    const readBack = await redis.get(testKey);

    console.log(`      Key '${testKey}' -> Incremented by 5 then 3: ${readBack}`);
    if (Number(readBack) !== 8) {
      throw new Error(`Expected count 8, received: ${readBack}`);
    }
    console.log("      [PASS] Atomic operation verified.");

    // 3. Cleanup Test Keys
    console.log("\n[3/3] Cleaning up test keys...");
    await redis.del(testKey);
    console.log("      [PASS] Test key cleaned up.");

    console.log("\n[+] Redis verification successful! Ready for Sharded Counter implementation.\n");
  } catch (err) {
    console.error("\n[FAIL] Redis Connection Failed:");
    console.error(`       Error: ${err.message}`);
    console.error("\n[DIAGNOSTIC GUIDANCE]:");
    console.error("1. In the Poridhi Lab left-hand sidebar, click on \"Database\" and verify your Redis instance is active.");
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
