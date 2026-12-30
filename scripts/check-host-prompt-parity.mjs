// #51: the readiness probe, WSLENV and ConPTY must match the host's exact
// prompt (including case). Read both sources, independently of the build.
import { fail, flag, read } from './gate-files.mjs'
import { hostLib } from './host-lib.mjs'

const local = read('src/shared/wsl-env.ts')
const host = hostLib('dsh-terminal-bash')
if (!host) {
  const message = 'check-host-prompt-parity: NOT VERIFIED — @deepseek-ai/dsh-terminal-bash is not '
    + 'installed in either the repo root or the pinned ci/deps tree, so no comparison ran. '
    + 'Run `node ci/install-pinned.mjs` (or `npm run ci:pinned`) first. '
    + 'This is a failure, not a skip; pass --lenient if you want a warning instead.'
  if (!flag('--lenient')) fail(message)
  console.warn(message)
  process.exit(0)
}

function required(source, pattern, reason) {
  const match = pattern.exec(source)
  if (!match) fail(`check-host-prompt-parity: NOT VERIFIED — ${reason}`)
  return match[1]
}
const ours = (name, pattern) => required(local, pattern, `${name} is no longer declared in the shape expected `
  + `(looked for ${pattern} in src/shared/wsl-env.ts). The comparison did not run.`)
const prompt = required(host.source, /const CONTROLLED_PROMPT = ("(?:[^"\\]|\\.)*")/,
  'the host lib no longer declares `const CONTROLLED_PROMPT = "…"`; '
  + 'the host renamed or reshaped it, and this gate has nothing to compare. Check by hand, then update the pattern.')
const localPrompt = ours('CONTROLLED_PROMPT', /export const CONTROLLED_PROMPT = '([^']*)'/)
const localKeys = ours('READINESS_KEYS', /export const READINESS_KEYS[^=]*= \[([^\]]*)\]/)
  .split(',').map(entry => entry.trim().replace(/^'|'$/g, '')).filter(Boolean)
const body = required(host.source, /(function childEnvironment[\s\S]*?\n\})/,
  '`function childEnvironment` is gone from the host lib; the readiness contract may no longer be injected this way at all.')
const keys = ['PS1', 'PROMPT_COMMAND'].filter(key => new RegExp(`(^|\\s)${key}: `, 'm').test(body))

function compare(label, here, there) {
  if (here === there) console.log(`ok: ${label} matches the host (${JSON.stringify(there)})`)
  else {
    console.error(`check-host-prompt-parity: RED — ${label} is ${JSON.stringify(here)} here but ${JSON.stringify(there)} in ${host.path}`)
    process.exitCode = 1
  }
}

compare('CONTROLLED_PROMPT', localPrompt, JSON.parse(prompt))
compare('READINESS_KEYS', localKeys.join(','), keys.join(','))
// The marker is embedded in PROMPT_COMMAND, not a named constant.
if (!host.source.includes('133;D;')) {
  fail('check-host-prompt-parity: RED — the host no longer emits an OSC `133;D;` marker; '
    + 'the readiness probe looks for exactly that string and must be updated together with it.')
}
console.log('ok: the host still emits the OSC 133;D marker the probe looks for')
if (!process.exitCode) console.log(`check-host-prompt-parity: the plugin's copy of the host readiness contract agrees with ${host.path}`)
