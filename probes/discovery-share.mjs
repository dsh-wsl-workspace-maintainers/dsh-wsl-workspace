/**
 * Boundary probe: distribution discovery (`wsl.exe -l -q`, `reg.exe query`) and the UNC file share
 * (`\\wsl.localhost\<distro>\…`).
 *
 * B4/B5 and B11 in docs/boundary-surface-block.zh.md. Every reading prints the raw shape (hex of the
 * first bytes, error codes) rather than a decoded guess, because the whole point of these two seams
 * is that the shape is what breaks.
 *
 * Usage: node probes/discovery-share.mjs [distro]
 */
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))
const LXSS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'

function run(file, args, options = {}) {
  return new Promise(resolve => {
    const started = Date.now()
    execFile(file, args, { encoding: 'buffer', windowsHide: true, ...options }, (error, stdout, stderr) => {
      resolve({
        ms: Date.now() - started,
        code: error?.code ?? 0,
        killed: error?.killed ?? false,
        signal: error?.signal ?? null,
        stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout)),
        stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.from(String(stderr)),
      })
    })
  })
}

// --- B5: discovery ---------------------------------------------------------

const list = await run('wsl.exe', ['-l', '-q'])
say('list-distros', {
  code: list.code,
  ms: list.ms,
  bytes: list.stdout.length,
  headHex: list.stdout.subarray(0, 8).toString('hex'),
  utf16: list.stdout.length >= 2 && (list.stdout[0] === 0xff && list.stdout[1] === 0xfe || /^\w\0/.test(list.stdout.subarray(0, 2).toString('latin1'))),
})

const reg = await run('reg.exe', ['query', LXSS, '/v', 'DefaultDistribution'])
say('reg-default', { code: reg.code, ms: reg.ms, bytes: reg.stdout.length, headHex: reg.stdout.subarray(0, 8).toString('hex') })

const missing = await run('wsl.exe', ['-d', 'NoSuchDistro_9c1f', '-e', 'echo', 'hi'])
say('missing-distro', {
  code: missing.code,
  ms: missing.ms,
  bytes: missing.stdout.length + missing.stderr.length,
  onStdout: missing.stdout.length > 0,
  stderrBytes: missing.stderr.length,
  headHex: (missing.stdout.length > 0 ? missing.stdout : missing.stderr).subarray(0, 12).toString('hex'),
})

// --- B4: execFile's own edges ---------------------------------------------

const timeout = await run('wsl.exe', ['-d', DISTRO, '-e', 'sleep', '5'], { timeout: 500 })
say('execfile-timeout', { code: timeout.code, killed: timeout.killed, signal: timeout.signal, ms: timeout.ms })

const enoent = await run('definitely-not-a-real-exe-9c1f.exe', ['--version'])
say('execfile-enoent', { code: enoent.code, ms: enoent.ms })

const overflow = await run('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', 'head -c 400000 /dev/zero | tr "\\0" x'], { maxBuffer: 1024 })
say('execfile-maxbuffer', { code: overflow.code, bytes: overflow.stdout.length, ms: overflow.ms })

// --- B11: the UNC share ----------------------------------------------------

const root = `\\\\wsl.localhost\\${DISTRO}\\tmp\\dsh-boundary-9c1f`
await run('wsl.exe', ['-d', DISTRO, '-e', 'bash', '-c', `mkdir -p /tmp/dsh-boundary-9c1f && printf A > /tmp/dsh-boundary-9c1f/plain.txt && printf B > '/tmp/dsh-boundary-9c1f/back\\\\slash.txt' && printf C > '/tmp/dsh-boundary-9c1f/trail .txt' && printf D > '/tmp/dsh-boundary-9c1f/multi\\nline.txt'`])

const plain = await run(`cmd.exe`, ['/c', 'type', `${root}\\plain.txt`])
say('share-plain', { code: plain.code, out: plain.stdout.toString().trim() })

const backslash = await run(`cmd.exe`, ['/c', 'type', `${root}\\back\\slash.txt`])
say('share-backslash-name', { code: backslash.code, out: backslash.stdout.toString().trim().slice(0, 60) })

const trailing = await run(`cmd.exe`, ['/c', 'type', `${root}\\trail .txt`])
say('share-trailing-space', { code: trailing.code, out: trailing.stdout.toString().trim().slice(0, 60) })

const newline = await run(`cmd.exe`, ['/c', 'type', `${root}\\multi\nline.txt`])
say('share-newline-name', { code: newline.code, out: newline.stdout.toString().trim().slice(0, 60) })

const upper = await run(`cmd.exe`, ['/c', 'type', `${root.toUpperCase()}\\PLAIN.TXT`])
say('share-case-fold', { code: upper.code, out: upper.stdout.toString().trim() })

const absent = await run(`cmd.exe`, ['/c', 'type', `${root}\\nope.txt`])
say('share-absent', { code: absent.code, stderrBytes: absent.stderr.length })

// Node's fs on the same names: NUL must be refused by us, not by the OS.
for (const [label, suffix] of [['nul', 'a\u0000b.txt'], ['backslash', 'back\\slash.txt'], ['trailing', 'trail .txt']]) {
  try {
    const data = await fs.readFile(`${root}\\${suffix}`, 'utf8')
    say('node-fs', { label, ok: true, bytes: data.length })
  } catch (error) {
    say('node-fs', { label, ok: false, code: error.code, message: String(error.message).slice(0, 60) })
  }
}