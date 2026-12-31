import { readFileSync } from 'node:fs'

// Both the surface test and the real two-tool comparison use this ledger.
// Read on demand so a spill self-test needs no checkout documentation.
export function parityRows() {
  const ledger = readFileSync(new URL('../../docs/bash-parity.md', import.meta.url), 'utf8')
  return ledger.split('\n').flatMap(line => {
    const row = /^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|.*\|\s*([^|]+?)\s*\|\s*$/.exec(line)
    return row ? [{ id: row[1]!, kind: row[2]!, verdict: row[3]! }] : []
  })
}
