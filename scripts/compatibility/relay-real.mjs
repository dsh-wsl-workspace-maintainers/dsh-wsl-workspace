// Real-WSL regression for the persistent-shell relay: the process the host PTY
// backend spawns must hand a stateful WSL shell its stdio, start in the
// session's directory, and resolve the distribution from the cwd/env.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { driveRelay } from './drive-relay.mjs'
import { distro } from './share.mjs'

const user = process.env.WSL_COMPAT_USER || 'mille';
const workspace = process.env.WSL_COMPAT_RELAY_CWD || '\\\\wsl.localhost\\Ubuntu\\home\\mille\\symprobe\\ws';
// A bash-driven invocation can supply either UNC separator.
const linuxOf = unc => `/${unc.replace(/^[/\\]+wsl[.]localhost[/\\][^/\\]+[/\\]?/, '').replaceAll('\\', '/')}`;
const reEsc = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The lib pass may start long after setup. Even a running WSL2 distribution
// can lose its /tmp directories or have a share that hasn't mounted yet.
// Check before each spawn to distinguish a stale cwd from a relay failure.
function ensureShare() {
  if (existsSync(workspace)) return 'already-mounted'
  const linux = linuxOf(workspace)
  // The path comes from the workflow's own env, but it is about to be quoted into a `bash -c`, so it
  // is checked rather than trusted: no quotes, no globs, no semicolons.
  if (!/^\/[A-Za-z0-9._/-]+$/.test(linux)) throw new Error(`relay-real: RED — refusing the fixture path ${workspace} (its Linux spelling ${linux} is not a plain absolute path)`)
  const made = spawnSync('wsl.exe', ['-d', distro, '-u', user, '--', 'bash', '-c', `mkdir -p -- '${linux}' && echo DSH_MADE`],
    { encoding: 'utf8', timeout: 30_000 })
  const out = `${made.stdout ?? ''}${made.stderr ?? ''}`
  for (let tryToWait = 0; tryToWait < 10; tryToWait += 1) {
    if (existsSync(workspace)) return made.status === 0 ? `created-on-demand (${out.trim().slice(0, 20)})` : `mounted without the driver's mkdir answering (rc=${made.status})`
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_000)
  }
  throw new Error(`relay-real: RED — the 9P share at ${workspace} is not answering, and asking the distribution to create it `
    + `(rc=${made.status}, out=${JSON.stringify(out.slice(0, 80))}) did not make it visible from Windows within 20 s; `
    + 'this is a fixture premise, not a product failure — re-run the step')
}

function drive(lines, { cwd = workspace, env } = {}) {
  const share = ensureShare()
  if (share !== 'already-mounted') console.log(`relay-real: the fixture share was not mounted; ${share}`)
  const sends = lines.map((line, i) => [(i + 1) * 1_200, line])
  const endAt = sends.at(-1)[0] + 1_500
  return driveRelay({
    cwd, env: { ...process.env, ...env }, sends, endAt, timeout: endAt + 20_000,
    onTimeout: (out, err) => `relay did not exit; output so far: ${out.slice(0, 300)} / ${err.slice(0, 300)}`,
  })
}

// 1. The shell starts in the session workspace, and state survives between
//    sends (each line is one model call).
const session = await drive(['pwd', 'export PERSIST_MARK=ok42; cd /tmp; pwd', 'echo MARK=$PERSIST_MARK; pwd', 'exit'])
assert.equal(session.code, 0, `relay exited ${session.code}; stderr=${session.err.slice(0, 300)}`)
assert.match(session.out, new RegExp(`${reEsc(linuxOf(workspace))}\n`), `pwd should start in the workspace: ${JSON.stringify(session.out.slice(0, 200))}`)
assert.match(session.out, /\/tmp\n/, `cd /tmp should print /tmp: ${JSON.stringify(session.out.slice(0, 200))}`)
assert.match(session.out, /MARK=ok42/, `state lost between sends: ${JSON.stringify(session.out.slice(0, 300))}`)
// A cwd like /tmp/dsh-wsl-relay-ws must not count as one of the two pwd replies.
const replies = session.out.split('\n').slice(1)
assert.equal(replies.filter(line => line === '/tmp').length >= 2, true, `cd /tmp should persist: ${JSON.stringify(session.out.slice(0, 300))}`)

// 2. The distribution resolves from DSH_WSL_DISTRO when the cwd does not name
//    one, and DSH_WSL_USER is honored (here: the same user, to prove the flag
//    reaches wsl.exe without changing the result).
const envSession = await drive(['echo distro=$WSL_DISTRO_NAME; whoami', 'exit'], {
  cwd: process.env.WSL_COMPAT_DRIVE_CWD || 'C:\\',
  env: { DSH_WSL_DISTRO: distro, DSH_WSL_USER: user },
})
assert.equal(envSession.code, 0, `relay exited ${envSession.code}; stderr=${envSession.err.slice(0, 300)}`)
assert.match(envSession.out, new RegExp(`distro=${reEsc(distro)}`), `DSH_WSL_DISTRO not honored: ${envSession.out.slice(0, 300)}`)
assert.match(envSession.out, new RegExp(`\\b${reEsc(user)}\\b`), `DSH_WSL_USER not honored: ${envSession.out.slice(0, 300)}`)

console.log('PASS relay: stateful shell (export + cd persist between sends), starts in the session cwd,');
console.log('PASS relay: distro from the UNC cwd and from DSH_WSL_DISTRO, DSH_WSL_USER honored, clean exit');
