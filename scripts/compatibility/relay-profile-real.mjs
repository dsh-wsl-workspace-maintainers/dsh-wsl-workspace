// Some systemd profiles append to PROMPT_COMMAND, turning it into a bash
// array that cannot be exported. BASH_ENV via WSLENV reproduces this in
// the login pass only, without changing /etc or the user's profile.
// Exercise the same relay with its recovery key withheld, present, and
// with no host contract. The control must lose the marker but still answer.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { driveRelay } from './drive-relay.mjs'
import { compatRoot as root, distro } from './share.mjs'
import { CONTROLLED_PROMPT, READINESS_COPY_KEY, readinessContract, readinessReassertion } from '../../src/shared/wsl-env.ts'

const user = process.env.WSL_COMPAT_USER || 'root'
const startDir = `${root}/relay-profile-ws-${randomUUID()}`
const profile = `${startDir}/dsh-hostile-profile.sh`
const contract = readinessContract()
const probeLine = 'echo PROFILE_GATE_$(( 6 * 7 ))'

function drive(options) {
  return driveRelay({
    env: bridged(options), sends: [[2_500, probeLine], [4_000, 'exit']], endAt: 4_500, timeout: 40_000,
    onTimeout: (out, err) => `relay did not exit in 40 s; out=${out.slice(0, 240)} err=${err.slice(0, 240)}`,
  })
}

function bridged({ withContract = true, withCopy = true } = {}) {
  const env = { ...process.env, BASH_ENV: profile, WSLENV: 'BASH_ENV', DSH_WSL_DISTRO: distro }
  if (!withContract) return env
  env.PROMPT_COMMAND = contract.PROMPT_COMMAND
  env.PS1 = contract.PS1
  env.WSLENV = 'BASH_ENV:PROMPT_COMMAND:PS1'
  if (withCopy) {
    env[READINESS_COPY_KEY] = contract.PROMPT_COMMAND
    env.WSLENV = `${env.WSLENV}:${READINESS_COPY_KEY}`
  } else {
    // Held back, not merely absent: an empty value is a name `bridgeReadiness` will not mirror or
    // publish, which is exactly the state the relay was in before the fix.
    env[READINESS_COPY_KEY] = ''
  }
  return env
}

// Keep paths out of the script text. Use the same Linux user for setup and cleanup.
function fixture(script) {
  return spawnSync('wsl.exe', ['-d', distro, '-u', user, '-e', 'bash', '-c',
    script, 'relay-profile', startDir, profile], { encoding: 'utf8', timeout: 30_000 })
}

assert.ok(readinessReassertion().includes(READINESS_COPY_KEY),
  'the relay re-asserts from the same key this driver bridges — if that changed, arm 2 proves nothing')
const made = fixture(`mkdir -p -- "$1" && printf '%s\\n' 'PROMPT_COMMAND+=(__dsh_gate_sim)' > "$2"`)
if (made.status !== 0) throw new Error(`cannot lay the fixture: ${String(made.error ?? made.stderr).slice(0, 200)}`)
try {
  const before = await drive({ withCopy: false })
  assert.match(before.out, /PROFILE_GATE_42/, `the control shell must still work: ${JSON.stringify(before.out.slice(0, 240))}`)
  assert.ok(!/133;D;/.test(`${before.out}${before.err}`),
    'RED — the fixture is inert: the contract survived the login pass without the copy key, so this '
    + 'gate cannot see the defect it exists for')

  const after = await drive()
  assert.match(after.out, /PROFILE_GATE_42/, `the relay shell must answer: ${JSON.stringify(after.out.slice(0, 240))}`)
  // A piped interactive bash prints its prompt on stderr. The PTY sees both streams.
  const wire = `${after.out}${after.err}`
  assert.match(wire, /133;D;/,
    `the readiness marker did not survive the login pass: ${JSON.stringify(wire.slice(0, 240))}`)
  assert.ok(wire.includes(CONTROLLED_PROMPT.trim()),
    `the controlled prompt is missing: ${JSON.stringify(wire.slice(-240))}`)

  const bare = await drive({ withContract: false })
  assert.match(bare.out, /PROFILE_GATE_42/, `a contract-free host still needs a working shell: ${JSON.stringify(bare.out.slice(0, 240))}`)
  assert.ok(!/133;D;/.test(`${bare.out}${bare.err}`), 'the relay must not invent a marker the host never injected')

  console.log(`relay-profile-real: GREEN — with a distribution that turns PROMPT_COMMAND into an array, the `
    + `contract is lost without the copy (control: no marker on the wire), carried through by the shipped `
    + `relay (marker + ${JSON.stringify(CONTROLLED_PROMPT)}), and not invented when the host injects none `
    + `(plane=${process.env.DSH_WSL_TEST_PLANE}, distro=${distro}, user=${user})`)
} finally {
  const cleanup = fixture('rm -f -- "$2" && rmdir -- "$1"')
  if (cleanup.status !== 0) console.error('relay-profile-real: cleanup failed', cleanup.error ?? cleanup.stderr)
}
