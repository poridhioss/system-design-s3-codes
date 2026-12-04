/**
 * dbClient.js - Cloud PostgreSQL Pool & Schema Initialization
 *
 * Configures a bounded pg.Pool with inline Cloud Database credentials
 * (plus optional PG_* environment overrides) and initializes short_links
 * with 64-bit Snowflake BIGINT primary keys.
 */

import pg from "pg";

const { Pool } = pg;

// ==============================================================================
// CLOUD POSTGRESQL DATABASE CONFIGURATION
// In the Lab left-hand sidebar, click "Database" -> Launch PostgreSQL.
// Copy the IP Address, Port, Username, and Password from the tray below:
// ==============================================================================
export const PG_HOST = "127.0.0.1";       // Replace with your Cloud PostgreSQL IP Address
export const PG_PORT = 5432;              // Replace with your Cloud PostgreSQL Port
export const PG_DATABASE = "postgres";    // Default Cloud PostgreSQL Database
export const PG_USER = "postgres";        // Replace with your Cloud PostgreSQL Username
export const PG_PASSWORD = "postgres";    // Replace with your Cloud PostgreSQL Password
export const PG_SSL = false;              // Set true if external TLS is enabled
// ==============================================================================

/**
 * Creates a bounded PostgreSQL connection pool.
 * @param {Object} [customOptions]
 * @returns {pg.Pool}
 */
export function createDbPool(customOptions = {}) {
  const host = customOptions.host ?? process.env.PG_HOST ?? PG_HOST;
  const port = Number(customOptions.port ?? process.env.PG_PORT ?? PG_PORT);
  const database = customOptions.database ?? process.env.PG_DATABASE ?? PG_DATABASE;
  const user = customOptions.user ?? process.env.PG_USER ?? PG_USER;
  const password = customOptions.password ?? process.env.PG_PASSWORD ?? PG_PASSWORD;
  const useSsl =
    customOptions.ssl ??
    (process.env.PG_SSL ? process.env.PG_SSL === "true" : PG_SSL);

  const pool = new Pool({
    host,
    port,
    database,
    user,
    password,
    max: Number(customOptions.max ?? 20),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    query_timeout: Number(customOptions.queryTimeoutMs ?? 10000),
    statement_timeout: Number(customOptions.statementTimeoutMs ?? 10000),
    ssl: useSsl ? { rejectUnauthorized: false } : false
  });

  pool.on("error", (err) => {
    diagnosePgError(err, host, port);
  });

  return pool;
}

/**
 * Emits actionable diagnostic hints for common PostgreSQL credential/network issues.
 */
export function diagnosePgError(err, host = PG_HOST, port = PG_PORT) {
  const msg = err?.message || String(err);
  if (msg.includes("password authentication failed") || msg.includes("28P01")) {
    console.error("[ERROR] PostgreSQL Authentication Failed: Verify PG_USER and PG_PASSWORD in dbClient.js.");
  } else if (msg.includes("ECONNREFUSED") || msg.includes("ETIMEDOUT")) {
    console.error(`[ERROR] Cannot reach PostgreSQL at ${host}:${port}. Verify your PostgreSQL instance is active in the Lab Database panel.`);
  } else if (msg.includes("no pg_hba.conf entry") || msg.includes("SSL")) {
    console.error("[ERROR] PostgreSQL TLS policy mismatch. Toggle PG_SSL in dbClient.js if required by the host.");
  } else {
    console.error(`[ERROR] PostgreSQL Error (${host}:${port}): ${msg}`);
  }
}

/**
 * Initializes the canonical short_links table using 64-bit Snowflake BIGINT primary keys.
 * @param {pg.Pool} pool
 */
export async function ensureSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS short_links (
      id BIGINT PRIMARY KEY,
      short_code VARCHAR(64) UNIQUE NOT NULL,
      target_url TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_short_links_created_at
    ON short_links (created_at DESC);
  `);
}

export const defaultDbPool = createDbPool();
