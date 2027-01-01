// Opt-in real WSLg test. Start with an unused, stopped WSL2 distribution.
// This measures the providers. The packaged Desktop focus test is separate.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { WslFileSystem } from '../../src/fs.ts'
import { WslSkillsProvider, nodeSkillIo } from '../../src/host/wsl-skills.ts'
import { isDistroRunning } from '../../src/shared/wsl.ts'
import { joinUnc } from '../../src/shared/paths.ts'
import { openObservation, previewSignature } from '../../src/shared/wsl-observe.ts'

const distro = process.env.DSH_TEST_WSL_DISTRO
assert.equal(process.platform, 'win32')
assert.match(distro ?? '', /^[a-zA-Z0-9][a-zA-Z0-9._ -]*$/, 'Specify a dedicated DSH_TEST_WSL_DISTRO')
const running = () => isDistroRunning(distro)
const args = (...cmd) => ['-d', distro, '--cd', '/tmp', '--exec', ...cmd]
const guest = (...cmd) => execFileSync('wsl.exe', args(...cmd), {
  windowsHide: true, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim()
const until = async (test, timeout, message) => {
  const end = Date.now() + timeout
  while (!await test()) {
    assert.ok(Date.now() < end, message)
    await delay(75)
  }
}

assert.equal(await running(), false, 'Refusing to use an active distribution')
// /tmp can be cleared on restart. Keep the original files through the idle interval.
const root = guest('/usr/bin/mktemp', '-d', '/var/tmp/dsh-obs-XXXXXXXXXX')
assert.match(root, /^\/var\/tmp\/dsh-obs-[a-zA-Z0-9]{10}$/)
const cwd = joinUnc(distro, root)
const preview = root + '/preview.txt'
const targetKey = joinUnc(distro, preview)
const controller = new AbortController()
const { signal } = controller
const saved = {}
const changes = []
const invalidations = []
const walks = []
const warnings = []
let foreground = false
let shareAccesses = 0
let close
try {
  guest('/bin/bash', '--noprofile', '--norc', '-ec', [
    'cd "$1"', 'test -n "$WAYLAND_DISPLAY"', 'mkdir d{0000..4094}', 'mkdir -p .dsh/skills',
    'echo before >preview.txt', 'printf "%s\\n" --- "name: first" "description: before" --- body >.dsh/skills/first.md',
  ].join('\n'), 'setup', root)
  for (const key of ['stat', 'lstat', 'readFile', 'readdir', 'realpath', 'access', 'open', 'readlink']) {
    saved[key] = fs[key]
    fs[key] = async (path, ...rest) => {
      if (!foreground && String(path).toLowerCase().startsWith(cwd.toLowerCase())) shareAccesses++
      return saved[key](path, ...rest)
    }
  }
  syncBuiltinESMExports()
  const observe = async (name, scope) => {
    const start = Date.now()
    const reader = await openObservation(name, scope)
    const visited = new Set()
    scope.addEventListener('abort', () => {
      if (visited.size === 4096 && visited.has(root + '/d4094')) walks.push(Date.now() - start)
    }, { once: true })
    return async (operation, path) => {
      const result = await reader(operation, path)
      if (operation === 'list' && !path.endsWith('/skills')) visited.add(path)
      return result
    }
  }
  const ctx = new Context()
  await ctx.plugin(WslFileSystem, { distro, watchPollMs: 5000 })
  const skills = new WslSkillsProvider({
    signal, invalidate: () => invalidations.push(Date.now()), warn: message => warnings.push(message),
  }, { ...nodeSkillIo, observe })
  const list = async () => {
    foreground = true
    try { return (await skills.list({ cwd })).map(skill => skill.name).sort() }
    finally { foreground = false }
  }
  assert.deepEqual(await list(), ['first'])
  assert.match(await previewSignature(distro, preview, signal), /^f:/)
  close = await ctx.fs.watch({ targetKey, displayPath: preview }, () => changes.push(Date.now()), signal)

  // Hold a real foreground command only for the active-use portion.
  const start = Date.now()
  const active = spawn('wsl.exe', args('/bin/sleep', '74'), { windowsHide: true, stdio: 'ignore' })
  await delay(3500)
  assert.equal(invalidations.length, 0)
  guest('/bin/sh', '-ec', [
    'cd "$1"', 'mkdir -p d4094/.agents/skills',
    'printf "%s\\n" --- "name: late" "description: after" --- body >d4094/.agents/skills/late.md',
  ].join('\n'), 'add', root)
  await until(() => invalidations.length === 1, 45000, 'new skill not discovered')
  assert.ok(walks.length)
  assert.deepEqual(await list(), ['first', 'late'])
  const edit = async (label, index) => {
    assert.equal(changes.length, index)
    assert.equal(invalidations.length, index + 1)
    const time = Date.now()
    guest('/bin/sh', '-ec', 'cd "$1"; echo changed >>preview.txt; echo more >>.dsh/skills/first.md', 'edit', root)
    await until(() => invalidations.length === index + 2 && changes.length === index + 1, 6500, 'refresh overdue')
    const skillMs = invalidations[index + 1] - time
    const previewMs = changes[index] - time
    console.log(label, { skillMs, previewMs })
    assert.ok(skillMs < 5000 && previewMs < 6500)
  }
  await delay(Math.max(0, 61000 - (Date.now() - start)))
  await edit('after 61 seconds', 0)
  await until(() => active.exitCode === 0, 18000, 'active command did not finish')

  // Retain a positive status, allow a real natural stop before using it,
  // then exercise both observers. A second status query cannot authorize IO.
  const previouslyRunning = await running()
  assert.ok(previouslyRunning)
  await until(async () => !await running(), 35000, 'observers prevented natural shutdown')
  if (previouslyRunning) {
    assert.equal(await previewSignature(distro, preview, signal), undefined)
    const scan = new AbortController()
    try {
      const read = await openObservation(distro, scan.signal)
      await assert.rejects(read('list', root))
    } finally { scan.abort() }
  }
  for (let i = 0; i < 12; i++) {
    await delay(1200)
    assert.equal(await running(), false, 'background wake')
  }
  assert.equal(shareAccesses, 0)
  await edit('after foreground restart', 1)
  assert.equal(shareAccesses, 0)
  assert.deepEqual(warnings, [])
  console.log('WSLg 4096 directories, natural stop and restart passed', { walks, shareAccesses })
} finally {
  controller.abort()
  await close?.()
  Object.assign(fs, saved)
  syncBuiltinESMExports()
  guest('/bin/rm', '-rf', '--', root)
}
