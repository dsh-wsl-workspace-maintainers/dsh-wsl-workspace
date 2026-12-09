/**
 * Boundary probe: awkward Linux names through the UNC share.
 *
 * B11 in docs/boundary-surface-block.zh.md. The names are created from inside Linux (Windows cannot
 * create a backslash name in the first place — that is the point) and then read back through
 * `\\wsl.localhost\<distro>\…`.
 *
 * Usage: node probes/unc-names.mjs [distro]
 */
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const DIR = '/tmp/dsh-boundary-unc'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function run(args) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = []
    const err = []
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    child.on('close', code => resolve({ code, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }))
  })
}

// Created from inside Linux, where every byte except `/` and NUL is legal in a name.
const script = [
  `rm -rf ${DIR}; mkdir -p ${DIR}; cd ${DIR} || exit 1`,
  `printf A > plain.txt`,
  `printf S > 'trail .txt'`,
  `printf B > 'back\\slash.txt'`,
  `printf N > $'multi\\nline.txt'`,
  `printf T > $'tab\\there.txt'`,
  `printf H > 'hash#name.txt'`,
  `ls -1b`,
].join('; ')

const made = await run(['-e', 'bash', '-c', script])
say('created', { code: made.code, listing: made.out.split('\n').filter(Boolean), err: made.err.slice(0, 120) })

const base = `\\\\wsl.localhost\\${DISTRO}${DIR.replace(/\//g, '\\')}`
const cases = [
  ['plain', 'plain.txt'],
  ['trailing-space', 'trail .txt'],
  ['one-backslash', 'back\\slash.txt'],
  ['real-newline', 'multi\nline.txt'],
  ['tab', 'tab\there.txt'],
  ['hash', 'hash#name.txt'],
  ['file-case-flipped', 'PLAIN.TXT'],
]

for (const [label, name] of cases) {
  const path = `${base}\\${name}`
  try {
    const data = await fs.readFile(path, 'utf8')
    say('read', { label, ok: true, data })
  } catch (error) {
    say('read', { label, ok: false, code: error.code })
  }
}

// The distro component itself: is it case-folded?
try {
  const data = await fs.readFile(`\\\\wsl.localhost\\${DISTRO.toUpperCase()}\\tmp\\dsh-boundary-unc\\plain.txt`, 'utf8')
  say('distro-case-upper', { ok: true, data })
} catch (error) {
  say('distro-case-upper', { ok: false, code: error.code })
}