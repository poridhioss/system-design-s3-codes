/**
 * redisClient.js - Cloud Redis Client with Direct Inline Configuration
 *
 * Configures an ioredis client with TCP keepAlive, noDelay, exponential retry backoff,
 * and actionable diagnostics for Cloud Redis credentials.
 */

import Redis from "ioredis";

// ==============================================================================
// CLOUD REDIS DATABASE CONFIGURATION
// In the Lab left-hand sidebar, click "Database" -> Launch Redis.
// Copy the IP Address, Port, Username, and Password from the tray below:
// ==============================================================================
export const REDIS_HOST = "127.0.0.1";     // Replace with your Cloud Redis IP Address
export const REDIS_PORT = 6379;            // Replace with your Cloud Redis Port
export const REDIS_USERNAME = "default";   // Replace with your Cloud Redis Username (e.g. "redis" or "default")
export const REDIS_PASSWORD = "";          // Replace with your Cloud Redis Password (e.g. "redis")
// ==============================================================================

/**
 * Creates and configures a resilient ioredis client instance.
 *
 * @param {Object} [customOptions] - Optional overrides for host, port, username, password
 * @returns {Redis} Configured ioredis client
 */
export function createRedisClient(customOptions = {}) {
  const host = customOptions.host ?? process.env.REDIS_HOST ?? REDIS_HOST;
  const port = Number(customOptions.port ?? process.env.REDIS_PORT ?? REDIS_PORT);
  const username = customOptions.username ?? process.env.REDIS_USERNAME ?? REDIS_USERNAME;
  const password = customOptions.password ?? process.env.REDIS_PASSWORD ?? REDIS_PASSWORD;

  const clientConfig = {
    host,
    port,
    connectTimeout: 5000,
    commandTimeout: Number(customOptions.commandTimeoutMs ?? 10000),
    keepAlive: 30000,
    noDelay: true,
    enableReadyCheck: false,
    disableClientInfo: true,
    maxRetriesPerRequest: 2,
    retryStrategy: (times) => {
      if (times > 3) {
        return null;
      }
      return Math.min(times * 150, 1000);
    },
    lazyConnect: true
  };

  if (username) {
    clientConfig.username = username;
  }
  if (password) {
    clientConfig.password = password;
  }

  const client = new Redis(clientConfig);

  client.on("error", (err) => {
    if (err.message.includes("WRONGPASS") || err.message.includes("NOAUTH")) {
      console.error("[ERROR] Redis Authentication Failed: Verify REDIS_USERNAME and REDIS_PASSWORD in redisClient.js.");
    } else if (err.message.includes("ECONNREFUSED") || err.message.includes("ETIMEDOUT")) {
      console.error(`[ERROR] Connection Refused at ${host}:${port}. Verify your Redis instance is active in the Lab Database panel.`);
    } else {
      console.error(`[ERROR] Redis Connection Error (${err.code || err.name || "ERR"}): ${err.message}`);
    }
  });

  return client;
}

export const defaultRedisClient = createRedisClient();
