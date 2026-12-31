import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { classify, hostVerdict, parseReading, verdict } from '../acceptance/lib/drill-verdict.mjs'
import { TRIGGER_PATHS, acceptsDesktop, desktopSnapshot } from '../acceptance/lib/desktop-evidence.mjs'
import { replayFingerprint } from './replay-inputs.mjs'
import { baselineLocations } from './mutation-engine.mjs'
import { CATALOG, replayVariants } from '../tests/replay/defects.mjs'

const repo = resolve(import.meta.dirname, '..')
const get = path => readFileSync(path, 'utf8')
function fixture(t, paths) {
  const root = mkdtempSync(join(tmpdir(), 'evidence-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const path of paths) cpSync(join(repo, path), join(root, path), { recursive: true })
  const write = (path, value) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), value)
  }
  const run = (args, status, input) => {
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT // the child owns a separate node:test reporter
    delete env.DSH_DRILL_ROOT
    const result = spawnSync(process.execPath, args, { env, cwd: root, encoding: 'utf8', timeout: 60_000, input })
    assert.equal(result.status, status, args.join(' ') + ': ' + result.stderr.slice(-500))
    return result.stdout + result.stderr
  }
  return { root, write, run, read: path => get(join(root, path)) }
}

test('red baseline diagnostics retain only repository source locations', () => {
  const output = [
    'test at C:\\fixture\\tests\\shell.test.ts:81:4',
    '    at file:///scratch/tests/shell.test.ts:81:17',
    '    at file:///scratch/tests/host-materialize.mjs:269:25',
    'Error: assertion payload at /scratch/tests/unknown.test.ts:1',
    '    at /scratch/scripts/typecheck-gate.mjs:55:1',
  ].join('\n')
  assert.deepEqual(baselineLocations(output), ['tests/shell.test.ts:81', 'tests/host-materialize.mjs:269', 'scripts/typecheck-gate.mjs:55'])
  assert.deepEqual(baselineLocations('no source information'), [])
})

test('only the assigned assertion, observed value, exit and recovery can qualify', () => {
  const reading = { id: 'P3-TRUNCATION', ok: false, assertion: 'spill-label', reading: { truncated: false, spillMatches: true } }
  const target = { code: 1, reading }
  assert.equal(classify('D3', target), 'TARGET')
  assert.equal(verdict('TARGET', 'GREEN'), 'CAUGHT')
  assert.equal(verdict('GREEN', 'GREEN'), 'MISSED')
  assert.equal(verdict('TARGET', 'HARNESS_ERROR'), 'RESTORE_ERROR')
  for (const override of [{ code: 0 }, { code: 2 }, { signal: 'SIGKILL' }, { timedOut: true }, { error: 'ETIMEDOUT' },
    { reading: null }, { reading: { ...reading, assertion: 'other' } }, { reading: { ...reading, id: 'P9-DRIVE-CWD' } },
    { reading: { ...reading, reading: { truncated: false, spillMatches: false } } }]) {
    assert.equal(classify('D3', { ...target, ...override }), 'HARNESS_ERROR')
  }
  assert.equal(classify('146', { code: null, error: 'ETIMEDOUT' }), 'HARNESS_ERROR')
  assert.equal(parseReading('bad JSON'), null)
  assert.equal(parseReading('{}\n{}'), null)
  const baseline = { id: 'P16-CLIENT-E2E', code: 0, ok: true, reading: { healthyErrors: 0, matched: 3, sawMarker: true } }
  const mutated = { ...baseline, ok: false, code: 1, assertion: 'healthy-strip', reading: { healthyErrors: 1, matched: 3, sawMarker: true } }
  const arm = { id: 'D8', verdict: 'CAUGHT', copyRemoved: true, baseline, mutated, restored: baseline }
  assert.equal(hostVerdict(arm, 0), 'CAUGHT')
  assert.equal(hostVerdict({ ...arm, copyRemoved: false }, 0), 'HARNESS_ERROR')
  assert.equal(hostVerdict({ ...arm, copyRemoved: undefined }, 0), 'HARNESS_ERROR')
  assert.equal(hostVerdict(arm, 1), 'HARNESS_ERROR')
  assert.equal(hostVerdict({ ...arm, mutated: { ...mutated, assertion: 'unrelated' } }, 0), 'HARNESS_ERROR')
  for (const stage of ['baseline', 'restored']) {
    assert.equal(hostVerdict({ ...arm, [stage]: { ...baseline, reading: {} } }, 0), 'HARNESS_ERROR')
  }
  for (const [key, id, assertion, observation] of [
    ['D1', 'P2-ENCODING', 'odd-utf8', { hex: '610062', decoded: 'a' }],
    ['D2', 'P6-TERMINATION', 'cancel-kind', { timedOut: true, aborted: false, error: null }],
    ['D4', 'P7-CLEANUP', 'foreground-exit', { count: 1, lines: ['123:sleep 30'] }],
    ['D5', 'P9-DRIVE-CWD', 'drive-refused', { refused: true, expectedLinuxCwd: '/mnt/c/tmp' }],
    ['D7', 'P11B-SEAM', 'execute-present', { execute: 'undefined' }],
    ['146', 'P14-SUBPROCESS', 'realm-argv', { argv: ['wsl.exe', '-d', process.env.DSH_DRILL_DISTRO ?? 'Ubuntu',
      '--cd-BROKEN', '/tmp', '--', 'bash', '-c', 'echo hi'] }],
  ]) {
    const reading = { id, assertion, ok: false, reading: observation }
    assert.equal(classify(key, { code: 1, reading }), 'TARGET', key)
    for (const override of [{ id: 'other' }, { assertion: 'wrong' }, { reading: {} }]) {
      assert.equal(classify(key, { code: 1, reading: { ...reading, ...override } }), 'HARNESS_ERROR', key)
    }
    assert.equal(classify(key, { code: 1, reading, timedOut: true }), 'HARNESS_ERROR', key)
  }
})

test('both drill CLIs restore real mutations and reject unrelated red or green probes', t => {
  const { root, write, run } = fixture(t, ['lib', 'src', 'tests', 'package.json', 'ci/corpus-growth.json',
    'acceptance/lib', 'acceptance/drills.mjs', 'acceptance/corpus-drills.mjs', 'acceptance/probes/p11a-host-absence.mjs'])
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'junction')
  for (const [key, script, file, id] of [
    ['D3', 'drills', 'p3-truncation', 'P3-TRUNCATION'],
    ['146', 'corpus-drills', 'p14-subprocess', 'P14-SUBPROCESS'],
  ]) {
    const green = { id, ok: true, reading: {} }
    for (const [scenario, mutated, expected] of [
      ['missing fixture', { id, ok: false, error: 'missing fixture' }, 'HARNESS_ERROR'],
      ['unrelated assertion', { id, ok: false, assertion: 'unrelated', reading: {} }, 'HARNESS_ERROR'],
      ['still green', green, 'MISSED'],
    ]) {
      // Only the probe is synthetic. The injected copy is distinguishable by its real bytes.
      const input = key === '146' ? 'wsl-subprocess.js' : 'shell.js'
      const needle = key === '146' ? '--cd-BROKEN' : 'truncated: read.lossy,'
      write('acceptance/probes/' + file + '.mjs', [
        "import { readFileSync } from 'node:fs'",
        "const lib = readFileSync(process.env.DSH_DRILL_ROOT + '/lib/" + input + "', 'utf8')",
        'const injected = lib.includes(' + JSON.stringify(needle) + ') === ' + (key === '146'),
        'const result = injected ? ' + JSON.stringify(mutated) + ' : ' + JSON.stringify(green),
        'console.log(JSON.stringify(result)); process.exitCode = result.ok ? 0 : 1',
      ].join('\n'))
      const output = run(['acceptance/' + script + '.mjs', '--only=' + key], 1)
      assert.ok(output.includes(expected + ' |'), scenario)
      const path = readdirSync(join(root, 'acceptance/results')).filter(name => name.startsWith(script + '-')).sort().at(-1)
      const report = JSON.parse(get(join(root, 'acceptance/results', path)))
      assert.equal(report.allCaught, false)
      assert.equal(report.workingTreeUnchanged, true)
      assert.equal(report.results[0].copyRestored, true)
    }
  }
  // These two arms need neither a distro nor a browser.
  assert.match(run(['acceptance/drills.mjs', '--only=D6'], 0), /CAUGHT \| D6/)
  assert.match(run(['acceptance/corpus-drills.mjs', '--only=144'], 0), /CAUGHT \| #144/)
})

test('L4 records launcher multiplicity only for the selected interactive workspace', t => {
  const { root, read, write } = fixture(t, [])
  const file = 'with spaces/observe-bash.cjs'
  write(file, get(join(repo, 'acceptance/lib/observe-bash.cjs')))
  const observer = join(root, file).replaceAll('\\', '/')
  const options = [process.env.NODE_OPTIONS, '--require="' + observer + '"'].filter(Boolean).join(' ')
  const trace = join(root, 'launches.jsonl')
  const workspace = 'dsh-l4-ws-0123456789abcdef'
  // Only node runs. The dummy arguments exercise the real child_process event.
  for (const isolated of [false, true]) {
    const env = { ...process.env, NODE_OPTIONS: options, DSH_DRILL_LAUNCHES: trace, DSH_WSL_SUBPROCESS: isolated ? '1' : '0' }
    execFileSync(process.execPath, ['-e', `
      // The host must observe launches without preloading itself again in the PTY.
      if (process.env.NODE_OPTIONS?.includes('observe-bash.cjs')) throw new Error('observer leaked into child environment')
      const run = (...args) => {
        const child = require('node:child_process').spawn(process.execPath,
          ['-e', '', '--', ...args], { stdio: 'inherit', windowsHide: true })
        child.on('close', code => { if (code !== 0) process.exitCode = 1 })
      }
      run('wsl.exe', '--cd', '/tmp/other', 'bash', '--norc', '-i')
      run('wsl.exe', '--cd', '/tmp/${workspace}', 'bash', '-c', 'true')
      run('wsl.exe', '--cd', '/tmp/${workspace}', 'bash', '--norc', '-i')
      run('wsl.exe', '--', 'wsl.exe', '--cd', '/tmp/${workspace}', 'bash', '--norc', '-i')
    `], { cwd: root, env, stdio: 'pipe' })
  }
  const rows = read('launches.jsonl').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(rows, [false, true].flatMap(isolated => [1, 2].map(count => ({ workspace, count, isolated }))))
})

test('Desktop collector output passes unchanged, then each changed input invalidates it', t => {
  const { root, write, run, read } = fixture(t, [...TRIGGER_PATHS, 'package.json', 'scripts/check-desktop-trigger.mjs'])
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
  function commit() {
    git('add', '.')
    git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'test')
  }
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
  commit()
  git('tag', 'v0.0.1')
  write('lib/wsl-relay.js', 'test fixture\n')
  commit()
  const helper = 'acceptance/lib/desktop-evidence.mjs'
  const check = ['scripts/check-desktop-trigger.mjs']
  const before = JSON.parse(run([helper, 'snapshot'], 0))
  const path = 'ci/desktop-evidence/m-test.json'
  mkdirSync(join(root, 'ci/desktop-evidence'))
  const results = [{ id: 'M-DESKTOP', ok: true, reading: { electronWindow: true, protocol: 'dsh-app:',
    healthyErrors: 0, m2TimeoutClean: true, m3CancelClean: true, reloadPreservedPlugin: true } }]
  run([helper, 'report', path], 0, JSON.stringify({ before, results }))
  const collected = JSON.parse(read(path))
  commit()
  assert.match(run(check, 0), /committed M evidence/)
  for (const delta of [{ head: 'a'.repeat(40) }, { version: 'wrong' }, { at: '2100-01-01' }, { at: '2000-01-01' },
    { results: [{ ...results[0], ok: false }] }, { relayHashes: {} }]) {
    assert.equal(acceptsDesktop({ ...collected, ...delta }, before, root), false)
  }
  const snapshot = desktopSnapshot(root)
  for (const file of TRIGGER_PATHS) {
    const relayHashes = { ...snapshot.relayHashes, [file]: '0'.repeat(64) }
    assert.equal(acceptsDesktop(collected, { ...snapshot, relayHashes }, root), false, file)
  }
  write('src/host/variants.ts', read('src/host/variants.ts') + '\n')
  commit()
  assert.match(run(check, 1), /TRIGGERED/)
  run([helper, 'report', path], 1, JSON.stringify({ before, results }))
})

test('all replay variants still locate their target and #99 cannot apply a partial pair', () => {
  execFileSync(process.execPath, ['tests/replay/run.mjs', '--dry'], { cwd: repo, stdio: 'pipe' })
  const unit = CATALOG.find(entry => entry.id === 'empty-error-strip')
  const plants = replayVariants(unit)
  assert.equal(plants.length, 2)
  const source = get(join(repo, plants[0].file))
  const anchors = ['      setPresetError(presetIssue || null)', '          {presetError || error ? (']
  for (const { patch } of plants) {
    const changed = patch(source)
    for (const anchor of anchors) {
      assert.ok(!changed.includes(anchor))
      for (const invalid of [source.replace(anchor, ''), source + anchor]) assert.equal(patch(invalid), invalid)
    }
  }
  assert.notEqual(plants[0].patch(source), plants[1].patch(source))
})

test('replay inputs track product, assertions, locks and runners, independently of documentation', t => {
  const { root, write, read } = fixture(t, ['src', 'lib', 'tests', 'scripts', 'package.json', 'package-lock.json',
    'tsconfig.json', 'tsdown.config.ts', 'cordis.patch.yml', 'ci/install-pinned.mjs', 'ci/pinned-deps.json', 'ci/host-contract.json',
    'ci/deps/package-lock.json', 'ci/deps-conflict/package-lock.json'])
  const initial = replayFingerprint(root)
  write('tests/README.md', 'pure documentation')
  write('tests/replay/last-run.json', '{}')
  assert.equal(replayFingerprint(root), initial)
  for (const file of ['src/index.ts', 'lib/index.js', 'tests/variants.test.ts', 'ci/deps/package-lock.json', 'ci/host-contract.json', 'scripts/mutation-engine.mjs']) {
    const old = read(file)
    write(file, old + '\n')
    assert.notEqual(replayFingerprint(root), initial, file)
    write(file, old)
  }
})

test('a required service rename fails both gates even at constant count, optional drift stays advisory', t => {
  const { root, write, read, run } = fixture(t, ['src', 'scripts', 'tests', 'lib', 'ci/pinned-deps.json',
    'ci/release-readings.json', 'ci/host-contract.json', 'package.json', 'ci/corpus-growth.json',
    'package-lock.json', 'tsconfig.json', 'tsdown.config.ts', 'cordis.patch.yml', 'ci/install-pinned.mjs',
    'ci/deps/package-lock.json', 'ci/deps-conflict/package-lock.json'])
  for (const dir of ['node_modules', 'ci/deps/node_modules']) {
    mkdirSync(dirname(join(root, dir)), { recursive: true })
    symlinkSync(join(repo, dir), join(root, dir), 'junction')
  }
  const contract = ['scripts/check-host-contract.mjs', '--check']
  const release = ['scripts/release-readings.mjs', '--check']
  const file = 'ci/host-contract.json'
  const original = read(file)
  const archive = 'ci/release-readings.json'
  const record = JSON.parse(read(archive))
  const row = record.versions[JSON.parse(read('package.json')).version]
  row.replay.inputsSha256 = replayFingerprint(root)
  write(archive, JSON.stringify(record))
  assert.match(run(release, 0), /replay inputs match/)
  write('tests/variants.test.ts', read('tests/variants.test.ts') + '\n')
  assert.match(run(release, 0), /current inputs UNVERIFIED/)
  const catalog = 'tests/replay/defects.mjs'
  const before = read(catalog)
  write(catalog, before + '\n')
  assert.match(run(release, 1), /different ruler/)
  write(catalog, before)
  write(file, original.replace('"connection"', '"legacy-alternative"'))
  assert.match(run(contract, 0), /legacy-alternative/)
  write(file, original.replace('"agentPresets"', '"renamed"'))
  for (const args of [contract, release]) assert.match(run(args, 1), /required service missing.*agentPresets/)
  write(file, original)
  const client = 'src/client/index.ts'
  const clientSource = read(client)
  write(client, clientSource.replace("ctx.get('remote.agentPresets') as", "undefined as"))
  assert.match(run(contract, 1), /required service missing.*remote.agentPresets/)
  write(client, clientSource)
  write(client, read(client).replace("ctx.get('remote.agentPresets') as", "ctx.get('remote.missing') as"))
  for (const args of [contract, release]) assert.match(run(args, 1), /required service missing.*remote.agentPresets/)
})
