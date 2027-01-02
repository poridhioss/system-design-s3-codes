import { Problem } from './db.js'
import { observe, one } from './ledger.js'

export function compare(altered) {
  const lines = [
    ['A', 'B', 50000, altered ? 60000 : 50000],
    ['A', 'B', 40000, altered ? 30000 : 40000],
    ['B', 'A', 65000, 65000]
  ].map(([from, to, expected, amount], i) => ({ id: i + 1, from, to, expected, amount }))
  const net = (field) => lines.reduce((sum, l) => sum + (l.from === 'A' ? 1 : -1) * l[field], 0)
  return {
    lines,
    gross: lines.reduce((sum, l) => sum + l.amount, 0),
    expectedNet: net('expected'),
    net: net('amount'),
    differences: lines.filter((l) => l.amount !== l.expected).map((l) => l.id)
  }
}

export async function advanceCycle(c, run, step, altered) {
  const info = compare(altered)
  const result =
    step === 'calculate'
      ? await one(
          c,
          "INSERT INTO cycles VALUES($1,'calculated',$2,$3) ON CONFLICT DO NOTHING RETURNING *",
          [run, altered, info.net]
        )
      : await one(
          c,
          'UPDATE cycles SET state=$3 WHERE run=$1 AND state=$2 AND NOT altered RETURNING *',
          [
            run,
            step === 'submit' ? 'calculated' : 'submitted',
            step === 'submit' ? 'submitted' : 'settled'
          ]
        )
  if (!result) throw new Problem('Cycle out of order or discrepancies unresolved', 409)
  const evidence = { state: result.state, ...compare(result.altered) }
  await observe(c, run, 'settlement', 'cycle', result.state, evidence)
  return evidence
}
