/** P11 / F4,I7: real host loads the installed artifact and serves real WSL facts. */
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { expect } from '../lib/oracle.mjs'
import { runProbe } from '../lib/probe.mjs'

const BASE = process.env.DSH_DRILL_HOST_URL
const HOME = process.env.DSH_DRILL_HOME
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function rawDistros() {
  return new Promise(resolve => {
    const c = spawn('wsl.exe', ['-l', '-q'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    c.stdout.on('data', d => out.push(d))
    c.on('close', () => {
      const buf = Buffer.concat(out)
      const utf16 = buf.toString('utf16le')
      const text = utf16.includes(DISTRO) ? utf16 : buf.toString('utf8')
      resolve(text.split(/\r?\n/).map(s => s.trim()).filter(Boolean))
    })
  })
}

function loopbackFence(base, path, cookie) {
  return new Promise(resolve => {
    const url = new URL(`${base}${path}`)
    const req = http.request({
      hostname: url.hostname, port: url.port, path: url.pathname, method: 'POST',
      headers: { host: 'evil.example', 'content-type': 'application/json', cookie, 'content-length': 2 },
    }, res => { res.resume(); resolve(res.statusCode) })
    req.on('error', () => resolve(null))
    req.end('{}')
  })
}

await runProbe('P11-HOST-LOAD', async () => {
  expect(Boolean(BASE && HOME), { BASE: Boolean(BASE), HOME: Boolean(HOME) }, 'set DSH_DRILL_HOST_URL and DSH_DRILL_HOME')
  const login = await fetch(`${BASE}`, { redirect: 'manual' })
  expect(login.status === 303, { status: login.status }, 'login token URL did not answer 303')
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? ''
  expect(Boolean(cookie), { cookie: Boolean(cookie) }, 'no auth cookie issued')

  const origin = new URL(BASE).origin
  const call = async (method, params = {}) => {
    const r = await fetch(`${origin}/wsl-workspace/api`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ method, params }),
    })
    return { status: r.status, body: await r.json() }
  }
  const desc = await call('describe')
  expect(desc.status === 200 && desc.body.ok === true, desc, 'describe failed')
  const value = desc.body.value
  const installed = join(HOME, 'profiles', 'web', 'node_modules', 'dsh-wsl-workspace', 'lib', 'index.js')
  const bytes = readFileSync(installed, 'utf8')
  const marker = value.installProof?.grep?.match(/"([^"]+)"/)?.[1] ?? 'wsl-workspace:methods-v1'
  expect(bytes.includes(marker), { installed, marker }, 'installed lib/index.js lacks the advertised installProof marker')

  const fence = await loopbackFence(origin, '/wsl-workspace/api', cookie)
  expect(fence === 403, { fence }, `loopback Host fence did not reject with 403 (got ${fence})`)

  const nativeDistros = await rawDistros()
  const listed = await call('listDistros')
  expect(listed.body.ok && Array.isArray(listed.body.value) && listed.body.value.includes(DISTRO)
    && listed.body.value.length === nativeDistros.length,
  { listed: listed.body.value, native: nativeDistros }, 'listDistros diverged from native wsl.exe -l -q')

  const chk = await call('check', { distro: DISTRO, path: '/tmp' })
  expect(chk.body.ok && chk.body.value.exists === true && chk.body.value.isDirectory === true,
    chk.body, 'check(/tmp) did not report a real directory')

  let variants = await call('variantStatus')
  for (let i = 0; i < 60 && !(variants.body?.value?.produced > 0); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 500))
    variants = await call('variantStatus')
  }
  expect(variants.body.ok && variants.body.value.state === 'ok' && variants.body.value.produced > 0,
    variants.body, 'host did not produce WSL preset variants within 30 s')
  return { version: value.version, installProof: marker, distros: nativeDistros.length, variants: variants.body.value.produced }
})
