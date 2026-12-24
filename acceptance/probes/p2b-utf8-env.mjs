/** P2B / F2, I7: WSL_UTF8=1 must not corrupt the shipped distribution listing. */
import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, DISTRO } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'

/** Independent raw read of `wsl.exe -l -q` under an explicit environment. */
function rawList(env) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-l', '-q'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env,
    })
    const out = []
    let error = null
    child.stdout.on('data', chunk => out.push(chunk))
    child.on('error', spawnError => { error = String(spawnError) })
    child.on('close', () => resolve({ stdout: Buffer.concat(out), error }))
  })
}

/** Independent encoding judgment on the raw bytes: UTF-16LE ASCII puts NUL on odd bytes. */
function looksUtf16(buffer) {
  if (buffer.length < 2) return false
  let nul = 0
  let pairs = 0
  for (let i = 1; i < buffer.length; i += 2) {
    pairs += 1
    if (buffer[i] === 0) nul += 1
  }
  return nul / pairs > 0.3
}

function parseList(buffer) {
  return buffer.toString(looksUtf16(buffer) ? 'utf16le' : 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
}

async function loadListDistros(root) {
  const files = readdirSync(join(root, 'lib')).filter(name => /^wsl-.*\.js$/.test(name))
  for (const name of files) {
    const mod = await import(pathToFileURL(join(root, 'lib', name)).href)
    const fn = Object.values(mod).find(value => typeof value === 'function' && value.name === 'listDistros')
    if (fn !== undefined) return { listDistros: fn, file: name }
  }
  throw new Error('no listDistros found in lib/')
}

await runProbe('P2B-UTF8-ENV', async () => {
  const { listDistros, file } = await loadListDistros(ROOT)
  const hadEnv = Object.prototype.hasOwnProperty.call(process.env, 'WSL_UTF8')
  const previous = process.env.WSL_UTF8

  try {
    // Arm 1: WSL_UTF8=1. The reference bytes come from an independently spawned wsl.exe
    // with the same environment; the product's own return value is never the oracle.
    process.env.WSL_UTF8 = '1'
    const refUtf8 = await rawList({ ...process.env })
    expect(refUtf8.error === null, { error: refUtf8.error },
      `independent WSL_UTF8=1 reference could not spawn wsl.exe: ${refUtf8.error}`)
    const envEffective = !looksUtf16(refUtf8.stdout)
    const expectedUtf8 = parseList(refUtf8.stdout)
    expect(expectedUtf8.includes(DISTRO),
      { envEffective, expectedUtf8, hexHead: refUtf8.stdout.subarray(0, 24).toString('hex') },
      'independent WSL_UTF8=1 reference did not list the target distribution')
    const listedUtf8 = await listDistros()
    expect(JSON.stringify(listedUtf8) === JSON.stringify(expectedUtf8),
      { envEffective, listedUtf8, expectedUtf8, hexHead: refUtf8.stdout.subarray(0, 24).toString('hex'), file },
      `listDistros diverged from the independent WSL_UTF8=1 reference: ${JSON.stringify(listedUtf8)} vs ${JSON.stringify(expectedUtf8)}`)

    // Arm 2: variable absent. Catches the mirror failure where a decoder hardcodes UTF-8
    // and breaks on machines still emitting UTF-16LE.
    delete process.env.WSL_UTF8
    const refLegacy = await rawList({ ...process.env })
    expect(refLegacy.error === null, { error: refLegacy.error },
      `independent default-env reference could not spawn wsl.exe: ${refLegacy.error}`)
    const expectedLegacy = parseList(refLegacy.stdout)
    expect(expectedLegacy.includes(DISTRO),
      { expectedLegacy, hexHead: refLegacy.stdout.subarray(0, 24).toString('hex') },
      'independent default-env reference did not list the target distribution')
    const listedLegacy = await listDistros()
    expect(JSON.stringify(listedLegacy) === JSON.stringify(expectedLegacy),
      { listedLegacy, expectedLegacy, hexHead: refLegacy.stdout.subarray(0, 24).toString('hex'), file },
      `listDistros diverged from the independent default-env reference: ${JSON.stringify(listedLegacy)} vs ${JSON.stringify(expectedLegacy)}`)

    return {
      envEffective,
      utf8BranchExercised: envEffective,
      listedWithUtf8Env: listedUtf8.length,
      listedWithDefaultEnv: listedLegacy.length,
      module: file,
    }
  } finally {
    if (hadEnv) process.env.WSL_UTF8 = previous
    else delete process.env.WSL_UTF8
  }
})
