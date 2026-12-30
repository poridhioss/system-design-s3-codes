import { Problem } from './db.js'

// The caller already checked authorization and owns the exchange row.
// Reserve in the same transaction as the exchange state change.
export async function reserve(client, run, id, amount) {
  const result = await client.query(
    `UPDATE drawers SET held=held+$3
     WHERE run=$1 AND id=$2 AND NOT frozen AND cash-held >= $3
     RETURNING cash-held AS available`,
    [run, id, amount]
  )
  if (result.rowCount) return Number(result.rows[0].available)
  const {
    rows: [drawer]
  } = await client.query('SELECT frozen FROM drawers WHERE run=$1 AND id=$2', [run, id])
  if (!drawer) throw new Problem('Unknown drawer', 404)
  throw new Problem(drawer.frozen ? 'Count needs review' : 'Insufficient notes', 409)
}
