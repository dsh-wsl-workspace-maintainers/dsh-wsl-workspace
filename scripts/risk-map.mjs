/**
 * Thin CLI for the seam-map gate. The implementation lives in `ci/risk-map.mjs` beside the plan and
 * the model, so the apparatus-size gate measures checks rather than the plan's own machinery.
 *
 *   node scripts/risk-map.mjs --report|--check|--write-docs
 */
import { main } from '../ci/risk-map.mjs'

main(process.argv.slice(2)).then(code => {
  process.exitCode = code
}).catch(error => {
  console.error(`risk-map: ${error?.stack ?? error}`)
  process.exitCode = 2
})