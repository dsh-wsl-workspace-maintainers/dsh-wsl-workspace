/**
 * Preconditions: the assumptions every other probe stands on.
 *
 * A cell measured under one contract is only meaningful while that contract holds. These run first;
 * when one fails, the probes that depend on it are skipped by name instead of failing — "the machine
 * is not in the state this check assumes" is a different answer from "the code is wrong", and the
 * runner's exit code keeps them apart (0 green, 1 red, 2 precondition/contract).
 *
 * Each id starts with `P-` so a `--only=P-` run answers "is this machine still the machine I measured".
 *
 * Usage: node probes/preconditions.mjs [distro]
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { statSync } from 'node:fs'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function wsl(args, timeoutMs = 20_000) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    const err = []
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', code => { clearTimeout(timer); resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }) })
    child.on('error', error => { clearTimeout(timer); resolve({ code: null, out: '', err: String(error) }) })
  })
}

// P-WSL-UP: the distribution can run a command at all.
const up = await wsl(['-e', 'echo', 'ok'])
say('P-WSL-UP', { ok: up.code === 0 && up.out.trim() === 'ok', distro: DISTRO, code: up.code })

// P-UNC: the share a workspace path is read through answers.
let uncOk = false
try {
  uncOk = existsSync(`\\\\wsl.localhost\\${DISTRO}\\tmp`)
} catch {
  uncOk = false
}
say('P-UNC', { ok: uncOk, path: `\\\\wsl.localhost\\${DISTRO}\\tmp` })

// P-GNU-GREP: the search chain's script bails out on anything else.
const grep = await wsl(['-e', 'bash', '-c', 'grep --version 2>/dev/null | head -n 1'])
say('P-GNU-GREP', { ok: /GNU/.test(grep.out), first: grep.out.trim().slice(0, 40) })

// P-HOST-UP: a running DSH host for the L3 probe.
let hostOk = false
let hostPort = null
try {
  const response = await fetch('http://127.0.0.1:3586/dsh-backroom/probe', { signal: AbortSignal.timeout(5_000) })
  const body = await response.json()
  hostOk = response.status === 200 && body?.ok === true
  hostPort = body?.plugin?.appliedAt ?? null
} catch {
  hostOk = false
}
say('P-HOST-UP', { ok: hostOk, port: 3586, appliedAt: hostPort })

// P-ARGV-LIMIT: Windows CreateProcess caps one argv element at ~32767 UTF-16 units. The probes
// below measure *where* that cap is; this fixes the assumption that 32700 bytes still spawn, so a
// runtime that changes the shape lands in exit 2 ("machine moved") instead of a red boundary.
const argvOk = await new Promise(resolve => {
  const child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'true', 'x'.repeat(32_700)], { stdio: 'ignore', windowsHide: true })
  child.on('close', code => resolve(code === 0))
  child.on('error', () => resolve(false))
})
say('P-ARGV-LIMIT', { ok: argvOk, bytes: 32_700 })

// P-DECODE-NOBOM: `wsl -l -q` is UTF-16LE with no BOM; the structural sniff must read it.
const decode = await import('../src/shared/wsl.ts')
const decoded = decode.decodeWslOutput(Buffer.from('5500620075006e0074007500', 'hex'))
say('P-DECODE-NOBOM', { ok: decoded === 'Ubuntu', decoded })