import { dispatch } from './relay.js'
import { processOne } from './merchant.js'
import { pool } from './db.js'

// The parent terminates this worker while the designated operation is paused.
function barrier() {
  return new Promise(() => {
    process.send('barrier')
  })
}
process.once('message', async ({ run, address, lease, side }) => {
  try {
    if (side === 'provider') await dispatch(run, address, { lease, afterAck: barrier })
    else await processOne(run, { lease, hooks: { afterEffect: barrier } })
  } catch {
    process.exitCode = 1
  } finally {
    await pool.end()
    process.disconnect()
  }
})
