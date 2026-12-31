/**
 * Independent side-channel oracle.
 *
 * Nothing here imports the product under test. Every acceptance reading comes
 * from a separately spawned `wsl.exe` process, the Windows filesystem, or the
 * OS process table. The subject's own return value is never evidence.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

export function nonce() {
  return randomBytes(8).toString('hex')
}

/** Run a script in a fresh WSL bash process via stdin (no `-c`, no extra shell layer). */
export function wsl(script, timeoutMs = 30_000) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-s'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const out = []
    const err = []
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({
        code,
        signal,
        stdout: Buffer.concat(out),
        stderr: Buffer.concat(err),
        text: Buffer.concat(out).toString('utf8'),
      })
    })
    child.on('error', error => {
      clearTimeout(timer)
      resolve({ code: null, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.from(String(error)), text: '' })
    })
    child.stdin.end(script)
  })
}

/** Reference execution: same script, completely outside product code. */
export const reference = wsl

export async function readBytes(linuxPath) {
  const r = await wsl(`exec cat '${linuxPath}'`)
  if (r.code !== 0) throw new Error(`oracle readBytes failed: ${linuxPath}: ${r.stderr.toString('utf8')}`)
  return r.stdout
}

export async function sha256(linuxPath) {
  const r = await wsl(`sha256sum '${linuxPath}'`)
  return r.text.trim().split(/\s+/)[0]
}

export async function procToken(token) {
  const r = await wsl(
    `n=0; for p in /proc/[0-9]*; do ` +
    `if grep -qa 'DSH_DRILL_TOKEN=${token}' "$p/environ" 2>/dev/null; then ` +
    `n=$((n+1)); printf '%s:%s\\n' "\${p#/proc/}" "$(tr '\\0' ' ' < "$p/cmdline")"; fi; done; ` +
    `echo COUNT=$n`,
  )
  const lines = r.text.trim().split('\n').filter(Boolean)
  const count = Number(/COUNT=(\d+)/.exec(r.text)?.[1] ?? '-1')
  return { count, lines: lines.filter(line => !line.startsWith('COUNT=')) }
}

/** Snapshot all spill files the host runtime created in the OS temp tree. */
export function spillSnapshot() {
  const base = tmpdir()
  const found = new Map()
  let roots = []
  try {
    roots = readdirSync(base).filter(name => /^dsh-(?:spill|subprocess)-[A-Za-z0-9]{6}$/.test(name))
  } catch {
    return found
  }
  for (const root of roots) {
    const walk = dir => {
      let entries = []
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile()) {
          try { found.set(full, statSync(full).size) } catch { /* race with cleanup */ }
        }
      }
    }
    walk(join(base, root))
  }
  return found
}

export function readWinFile(path) {
  return readFileSync(path)
}

/** Assert with a structured reading so a drill failure says which oracle diverged. */
export function expect(condition, reading, detail, assertion) {
  if (!condition) {
    const error = new Error(`ORACLE RED: ${detail}`)
    error.reading = reading
    error.assertion = assertion
    throw error
  }
}

export function emit(id, fields = {}) {
  // Pure ASCII keeps PowerShell's native stdout pipeline from mangling UTF-8 Chinese labels.
  const line = JSON.stringify({ id, ...fields }).replace(/[\u0080-\uffff]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  process.stdout.write(`${line}\n`)
}
