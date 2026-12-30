// The compatibility driver records every subject import and spawn.
// Require positive evidence for the requested plane and for each named
// module. Exit 1 for a failed reading and 2 for an unusable invocation.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { libEntryNames } from '../tests/support/lib-entries.mjs'
import { fail } from './gate-files.mjs'

const [logPath, plane, ...required] = process.argv.slice(2)
if (plane === undefined) fail('usage: node scripts/verify-plane-log.mjs <logfile> <src|lib> [module ...]', 2)
if (!['src', 'lib'].includes(plane)) {
  fail(`verify-plane-log: expected plane must be src or lib, got ${JSON.stringify(plane)}`, 2)
}

let log
try { log = readFileSync(resolve(logPath), 'utf8') }
catch (error) { fail(`verify-plane-log: cannot read ${logPath} (${error})`, 2) }

const found = [...log.matchAll(/^plane-module: (\S+) -> (\S+)$/gm)]
if (!found.length) {
  fail(`verify-plane-log: RED — no "plane-module:" line in ${logPath}; the driver did not `
    + 'report which plane it loaded, so this run proves nothing about the plane')
}

// Compare the entire lib-relative path, not just its basename. Only an
// actual entry in tsdown.config.ts qualifies, irrespective of its spelling.
const entries = await libEntryNames()
const problems = []
const seen = new Set()
for (const [, key, specifier] of found) {
  seen.add(key)
  const prefix = specifier.split('/')[0]
  if (prefix !== plane) problems.push(`${key} loaded from ${specifier}, expected a ${plane}/ module`)
  if (prefix === 'lib' && !entries.includes(specifier.slice(4))) {
    problems.push(`${key} loaded from ${specifier}, which tsdown.config.ts does not declare as an `
      + 'entry — it is a content-hashed chunk or a transitive file; add a real entry instead')
  }
  if (prefix === 'src' && !/^src\/(?:[\w-]+\/)*[\w.-]+\.ts$/.test(specifier)) {
    problems.push(`${key} loaded from an invalid source path: ${specifier}`)
  }
}
for (const key of required) {
  if (!seen.has(key)) problems.push(`no plane line for required module "${key}"`)
}
if (problems.length) fail([`verify-plane-log: RED — ${logPath}`, ...problems].join('\n  '))
console.log(`verify-plane-log: OK — ${found.length} plane line(s) in ${logPath}, all ${plane}`
  + (required.length ? `, covering ${required.join(', ')}` : ''))
