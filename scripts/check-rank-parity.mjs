// Strict by default. --lenient excuses only unresolved or missing host facts.
import { fail, flag, read } from './gate-files.mjs'
import { hostLib } from './host-lib.mjs'

const strict = !flag('--lenient')
const source = read('src/host/wsl-skills.ts')
const ranks = ['project-dsh', 'project-agents'].map(key => {
  const name = key.toUpperCase().replace('-', '_') + '_RANK'
  const pattern = new RegExp(`const ${name} = (\\d+)`)
  const local = pattern.exec(source)
  if (!local) fail(`check-rank-parity: cannot find ${name} in src/host/wsl-skills.ts`)
  return { key, name, pattern, ours: Number(local[1]) }
})

const host = hostLib('dsh-skill-filesystem', true)
if (!host) {
  if (strict) fail('check-rank-parity: NOT VERIFIED — @deepseek-ai/dsh-skill-filesystem is not '
    + 'resolvable, so no comparison ran (run `node ci/install-pinned.mjs` first). '
    + 'This is a failure, not a skip; pass --lenient if you want a warning instead.')
  console.warn('check-rank-parity: @deepseek-ai/dsh-skill-filesystem not found on this machine; skipping comparison.')
  console.warn('  Re-run on a machine with the harness installed (or before release on the maintainer machine).')
  process.exit(0)
}

console.log(`check-rank-parity: comparing against ${host.path}${flag('--host') ? ' (explicit --host)' : ''}`)
for (const { key, name, pattern, ours } of ranks) {
  const match = pattern.exec(host.source)
  if (!match) {
    if (strict) {
      console.error(`check-rank-parity: NOT VERIFIED — host lib no longer declares ${name}; the comparison for ${key} did not run.`)
      process.exitCode = 1
    } else {
      console.warn(`check-rank-parity: host lib no longer declares ${name} — re-check the host provider implementation by hand.`)
    }
  } else if (Number(match[1]) === ours) {
    console.log(`check-rank-parity: ${key} rank ${ours} matches our copy.`)
  } else {
    console.error(`check-rank-parity: ${key} rank drifted — host ${Number(match[1])} vs our ${ours} (${name} in src/host/wsl-skills.ts).`)
    process.exitCode = 1
  }
}
