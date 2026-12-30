import pg from 'pg'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const connectionString = process.env.LAB_DATABASE_URL || 'PASTE_POSTGRESQL_CONNECTION_STRING_HERE'
if (!/^postgres(ql)?:\/\//.test(connectionString))
  throw new Error('Replace the connection placeholder in db.js with the PostgreSQL URL')

export const createPool = (max = 6) =>
  new pg.Pool({
    connectionString,
    options:
      '-c idle_in_transaction_session_timeout=15000 -c lock_timeout=3000 -c search_path=checkout29_bmt',
    max,
    connectionTimeoutMillis: 5000,
    query_timeout: 12000,
    statement_timeout: 10000
  })
export const pool = createPool()
pool.on('error', (e) => console.error('Idle PostgreSQL connection lost', e.code))

export class Problem extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

// pg reports a client read deadline without a SQLSTATE. A PostgreSQL
// statement timeout (57014) or lock timeout (55P03) still needs ROLLBACK.
export function connectionFailed(error) {
  return (
    error.message === 'Query read timeout' ||
    /^(08|57P0[123]|ECONNRESET|EPIPE|ETIMEDOUT|ECONNREFUSED)/.test(error.code) ||
    /^Connection (terminated|ended)/.test(error.message)
  )
}

export async function transaction(work) {
  const client = await pool.connect()
  let committing = false,
    discard = false,
    disconnected
  const onError = (error) => {
    disconnected = error
  }
  client.on('error', onError)
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const result = await work(client)
    if (disconnected) throw disconnected
    committing = true
    const reply = await client.query('COMMIT')
    if (reply.command !== 'COMMIT') throw new Error('Unexpected commit reply')
    return result
  } catch (error) {
    if (
      committing &&
      (!(error instanceof pg.DatabaseError) || /^(08|57P|40003)/.test(error.code))
    ) {
      discard = true
      throw new Problem('Commit unconfirmed. Check the original payment before acting.', 503)
    }
    // A timed-out query can still be running. Never queue more SQL behind it.
    if (disconnected || connectionFailed(error)) discard = true
    else {
      try {
        await client.query('ROLLBACK')
      } catch {
        discard = true
      }
    }
    throw error
  } finally {
    client.off('error', onError)
    client.release(discard || Boolean(disconnected))
  }
}

export async function setup() {
  const sql = await readFile(new URL('./schema.sql', import.meta.url), 'utf8')
  await transaction(async (client) => {
    for (const statement of sql.split(/^-- next$/m)) {
      if (Buffer.byteLength(statement) + 6 >= 700) throw Error('Oversized SQL statement')
      await client.query(statement)
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'setup') await setup()
    console.log(
      (
        await pool.query(`SELECT current_setting('server_version') AS version, current_user, pg_is_in_recovery() AS standby,
      current_setting('synchronous_commit') AS synchronous_commit,
      current_setting('transaction_isolation') AS isolation, current_setting('lock_timeout') AS lock_timeout, current_setting('full_page_writes') AS full_page_writes, current_setting('fsync') AS fsync, to_regclass('checkout29_bmt.orders') AS orders`)
      ).rows[0]
    )
  } catch (e) {
    console.error('Check PostgreSQL settings, route and schema permissions.', e.message)
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
