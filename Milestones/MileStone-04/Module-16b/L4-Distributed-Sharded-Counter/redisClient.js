/**
 * redisClient.js - Production Redis Client with Direct Inline Configuration
 *
 * Provides connection pooling, automated retry strategies, and actionable
 * diagnostic error messages for Poridhi Cloud-Managed Redis.
 */

import Redis from "ioredis";

// ==============================================================================
// PORIDHI REDIS DATABASE CONFIGURATION
// In the Poridhi Lab left-hand sidebar, click "Database" and create your Redis instance.
// Copy the credentials from the connection tray and paste them directly below:
// ==============================================================================
export const REDIS_HOST = "127.0.0.1";     // Replace with your Poridhi Redis Host
export const REDIS_PORT = 6379;            // Replace with your Poridhi Redis Port
export const REDIS_USERNAME = "default";   // Replace with your Poridhi Redis Username
export const REDIS_PASSWORD = "";          // Replace with your Poridhi Redis Password
// ==============================================================================

/**
 * Creates and configures a resilient ioredis client instance.
 *
 * @param {Object} customOptions - Optional overrides for host, port, or auth
 * @returns {Redis} Configured ioredis client
 */
export function createRedisClient(customOptions = {}) {
  const host = customOptions.host || REDIS_HOST;
  const port = Number(customOptions.port) || REDIS_PORT;
  const username = customOptions.username || REDIS_USERNAME;
  const password = customOptions.password || REDIS_PASSWORD;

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
        return null; // Stop retrying after 3 failed attempts
      }
      return Math.min(times * 150, 1000);
    },
    lazyConnect: true
  };

  if (username) {
    clientConfig.username = username;
  }
  // Only attach password if provided to support auth-less local testing
  if (password) {
    clientConfig.password = password;
  }

  const client = new Redis(clientConfig);

  client.on("error", (err) => {
    if (err.message.includes("WRONGPASS") || err.message.includes("NOAUTH")) {
      console.error("[ERROR] Redis Authentication Failed: Verify REDIS_USERNAME and REDIS_PASSWORD in redisClient.js.");
    } else if (err.message.includes("ECONNREFUSED")) {
      console.error(`[ERROR] Connection Refused at ${host}:${port}. Verify your Redis instance is active in the Poridhi Database panel.`);
    } else {
      console.error(`[ERROR] Redis Connection Error (${err.code || err.name || "ERR"}): ${err.message}`);
    }
  });

  return client;
}

// Export a default shared client instance for service components
export const defaultRedisClient = createRedisClient();
