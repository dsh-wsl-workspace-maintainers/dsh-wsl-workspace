// Exercise the registered handler from the committed build over loopback.
// Only the non-local peer address is substituted. The Host header, bytes,
// streams and responses all travel through node:http or fetch.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checks } from './support/checks.mjs'
import { dialogRoute, listen } from './support/loopback.mjs'
import { tempHome } from './support/plugin-host.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MAX_BODY_BYTES = 1048576
/** TEST-NET-3 documentation prefix: definitively not a loopback address. */
const NON_LOOPBACK_PEER = '203.0.113.9'
const { check: assert, skip, finish } = checks('ROUTE ENVELOPE')
const isEnvelope = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && typeof value.ok === 'boolean'
const success = ({ status, envelope }) => status === 200 && envelope?.ok === true
const refused = (answer, status, reason) =>
  answer.status === status && answer.envelope?.ok === false && answer.envelope.error === reason
const absent = answer => answer.envelope?.ok === true && answer.envelope?.value?.exists === false
const { home, cleanup } = tempHome('dsh-route-envelope-home-')
const work = mkdtempSync(join(tmpdir(), 'dsh-route-envelope-'))
let server
try {
  const registrations = await dialogRoute('/dsh-wsl-workspace/api')
  assert(registrations.length === 1, 'the shipped apply() registers exactly one webServer route')
  assert(registrations[0]?.kind === 'exact' && registrations[0]?.path === '/dsh-wsl-workspace/api',
    'the registration is an exact mount on the configured path')
  assert(typeof registrations[0]?.handler === 'function',
    'the captured registration carries a handler function')
  assert(registrations[0]?.auth === 'anonymous',
    'the route declares anonymous admission — 0.3 webserver defaults missing auth to "required" and would refuse the loopback POST before the handler')
  server = await listen(registrations[0], {
    inspect(req) {
      if (req.headers['x-test-non-loopback-peer'] === '1') {
        Object.defineProperty(req, 'socket', { value: { remoteAddress: NON_LOOPBACK_PEER }, configurable: true })
      }
    },
    onError: error => assert(false, 'the handler threw or rejected: ' + error.message),
  })
  assert(server.address === '127.0.0.1', 'the server is bound to 127.0.0.1 only')
  const { post, postHost } = server
  const call = (method, params, options) => post({ method, params }, options)
  const describe = { method: 'describe' }

  const allowed = await post(describe)
  assert(success(allowed),
    'a real loopback request with a loopback Host is answered (the fence is not blanket-403)')

  // A separate built provider entry must publish to the same store as the
  // built HTTP entry. This catches accidentally duplicated code-split state.
  const { Context } = await import('@deepseek-ai/cordis')
  const { WslFileSystem } = await import(pathToFileURL(join(repo, 'lib', 'fs.js')).href)
  for (const [id, distro] of [['route-ubuntu', 'Ubuntu-20.04'], ['route-debian', 'Debian']]) {
    const context = new Context()
    context.provide('agentPresets', { serviceFor: (_agent, name) => context.get(name) })
    await context.plugin(WslFileSystem, { distro })
    const firstRequest = call('referenceSession', { sessionId: id, wait: true })
    await context.serial('agent/created', { agent: { session: { id, header: { cwd: 'D:/projects/demo' } } }, source: 'create' })
    const answer = await firstRequest
    assert(answer.envelope?.ok && answer.envelope.value.status === 'bound' && answer.envelope.value.distro === distro,
      `built fs selection reaches built route under its source session: ${id}`)
  }
  const missingBinding = await call('referenceSession', { sessionId: 'never-executed' })
  assert(missingBinding.envelope?.value?.status === 'unknown', 'a missing execution is not mapped to the current default')
  const badBinding = await call('referenceSession', {})
  assert(badBinding.envelope?.ok === false, 'referenceSession validates its source identity')

  const foreignPeer = await post(describe, { headers: { 'x-test-non-loopback-peer': '1' } })
  assert(refused(foreignPeer, 403, 'loopback-only'),
    `a non-loopback socket peer gets 403 loopback-only (peer ${NON_LOOPBACK_PEER}, substituted address)`)
  const rebound = await postHost('evil.example.com', describe)
  assert(refused(rebound, 403, 'loopback-only'),
    'a spoofed non-loopback Host header gets 403 loopback-only (DNS-rebinding class)')
  assert(rebound.text.includes('loopback-only'), 'the Host-fence answer is the fence envelope, not a dispatch result')
  for (const [host, label] of [
    ['127.0.0.1', 'Host "127.0.0.1" without a port is accepted (hostNameOf strips ports, does not reject)'],
    ['localhost', 'Host "localhost" is accepted'],
  ]) {
    assert(success(await postHost(host, describe)), label)
  }
  assert((await postHost('evil.localhost.example.com', describe)).status === 403,
    'a Host that merely contains "localhost" is refused (the fence is an exact hostname set, not a substring test)')
  for (const method of ['GET', 'PUT', 'DELETE']) {
    assert(refused(await post(undefined, { method }), 405, 'method not allowed'), method + ' gets 405 method not allowed')
  }

  // The two requests differ by a single byte of inert padding.
  const padded = (extra) => {
    const overhead = Buffer.byteLength(JSON.stringify({ method: 'describe', params: { pad: '' } }))
    return JSON.stringify({ method: 'describe', params: { pad: 'x'.repeat(MAX_BODY_BYTES - overhead + extra) } })
  }
  const atCap = padded(0)
  const overCap = padded(1)
  assert(Buffer.byteLength(atCap) === MAX_BODY_BYTES,
    `the at-cap fixture is exactly ${MAX_BODY_BYTES} bytes (built ${Buffer.byteLength(atCap)})`)
  assert(Buffer.byteLength(overCap) === MAX_BODY_BYTES + 1,
    `the over-cap fixture is exactly ${MAX_BODY_BYTES + 1} bytes (built ${Buffer.byteLength(overCap)})`)

  const atCapAnswer = await post(undefined, { raw: atCap })
  assert(success(atCapAnswer),
    'a body of exactly 1 MiB is accepted')
  const overCapAnswer = await post(undefined, { raw: overCap })
  assert(overCapAnswer.status === 400 && overCapAnswer.envelope?.ok === false
    && typeof overCapAnswer.envelope?.error === 'string'
    && /too large/.test(overCapAnswer.envelope.error),
    'a body of 1 MiB + 1 byte is refused with a parseable envelope naming the size limit')

  // The shipped route uses 400 for malformed params and 200 for dispatch errors.
  for (const [label, params] of [['null', null], ['an array', ['a', 'b']], ['a string', 'oops']]) {
    const answer = await call('describe', params)
    assert(isEnvelope(answer.envelope) && answer.envelope.ok === false,
      `params as ${label} yields a parseable {ok:false} envelope`)
    assert(answer.status !== 500, `params as ${label} is not a 500`)
    assert(answer.text.length > 0, `params as ${label} is not an empty body`)
    assert(typeof answer.envelope.error === 'string' && /params/.test(answer.envelope.error),
      `params as ${label} names the offending field ("${answer.envelope?.error ?? ''}")`)
    assert(answer.status === 400,
      `params as ${label} answers HTTP 400 (the shipped status; pinned so a drift either way is visible)`)
  }

  const unknown = await call('noSuchMethod')
  assert(unknown.status === 200 && isEnvelope(unknown.envelope) && unknown.envelope.ok === false
    && /unknown method/.test(String(unknown.envelope.error)),
    `an unknown method answers 200 {ok:false} naming it ("${unknown.envelope?.error ?? ''}")`)

  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  const declared = manifest?.dsh?.compatibility?.dshReleases
  assert(declared !== undefined && typeof declared === 'object' && !Array.isArray(declared)
    && Object.keys(declared).length > 0,
    `package.json declares a non-empty dsh.compatibility.dshReleases (${Object.keys(declared ?? {}).length} entries)`)
  const described = await call('describe')
  assert(success(described), 'describe answers {ok:true}')
  const runtime = described.envelope?.value
  assert(Array.isArray(runtime?.releases), 'describe reports a releases array')
  const runtimeIds = (runtime?.releases ?? []).map((entry) => entry.id).sort()
  const declaredIds = Object.keys(declared ?? {}).sort()
  assert(JSON.stringify(runtimeIds) === JSON.stringify(declaredIds),
    `describe's release ids equal package.json's (runtime ${runtimeIds.length} vs manifest ${declaredIds.length}; ` +
      `missing ${JSON.stringify(declaredIds.filter((id) => !runtimeIds.includes(id)))} ` +
      `extra ${JSON.stringify(runtimeIds.filter((id) => !declaredIds.includes(id)))})`)
  const statuses = pairs => pairs.map(([id, status]) => id + '=' + status).sort().join(',')
  const runtimeStatuses = statuses((runtime?.releases ?? []).map(({ id, status }) => [id, status]))
  const declaredStatuses = statuses(Object.entries(declared ?? {}))
  assert(runtimeStatuses === declaredStatuses,
    'describe reports each release with the status the manifest declares')
  assert(runtime?.version === manifest?.version,
    `describe reports package.json's version (runtime ${runtime?.version} vs manifest ${manifest?.version})`)

  const connectionForm = await call('wslConnectionCheck', { distro: 'Ubuntu' })
  assert(connectionForm.status === 403,
    'the WSL connection probe rejects form-compatible non-JSON requests')
  const connection = params => call('wslConnectionCheck', params, { headers: { 'content-type': 'application/json' } })
  const invalidConnection = await connection({ distro: '../Ubuntu' })
  assert(invalidConnection.envelope?.ok === false && /distro/.test(invalidConnection.envelope.error),
    'the connection probe validates the distribution before running a command')
  const invalidConnectionUser = await connection({ distro: 'Ubuntu', username: 123 })
  assert(invalidConnectionUser.envelope?.ok === false && /username/.test(invalidConnectionUser.envelope.error),
    'the connection probe refuses non-string usernames')

  for (const [label, answer] of [
    ['200 ok', allowed],
    ['403 loopback fence', foreignPeer],
    ['405 method fence', await post(undefined, { method: 'GET' })],
    ['200 {ok:false} dispatch error', unknown],
  ]) {
    assert(answer.headers.get('content-type') === 'application/json; charset=utf-8',
      `${label}: content-type is application/json; charset=utf-8`)
    assert(answer.headers.get('cache-control') === 'no-store', `${label}: cache-control is no-store`)
    assert(answer.headers.get('x-content-type-options') === 'nosniff', `${label}: nosniff is set`)
  }

  const relative = await call('check', { distro: 'Ubuntu', path: 'relative/dir' })
  assert(relative.status === 200 && relative.envelope?.ok === false
    && /path/.test(String(relative.envelope.error)) && !/distro/.test(String(relative.envelope.error)),
    `check with a relative path answers {ok:false} naming path ("${relative.envelope?.error ?? ''}")`)
  // A valid absolute path makes this discriminate between rejecting the
  // distro before constructing a UNC and reporting a missing directory.
  for (const badDistro of ['..', '../evil', 'a/b', 'C:\\evil', 'Ubuntu/..']) {
    const answer = await call('check', { distro: badDistro, path: '/home/none/such/dir' })
    assert(answer.status === 200 && isEnvelope(answer.envelope) && answer.envelope.ok === false
      && /distro/.test(String(answer.envelope.error)),
      `check with distro ${JSON.stringify(badDistro)} answers {ok:false} naming distro`)
    assert(!absent(answer),
      `check with distro ${JSON.stringify(badDistro)} did not fall through to a constructed UNC read`)
  }

  // Windows drive stats are unreachable on POSIX. Try a real junction cycle
  // first, then the original protected-path controls on images that need them.
  if (process.platform !== 'win32') {
    skip('a non-ENOENT stat failure is not reported as absent',
      'no Windows-drive stat failure is reachable through this route on posix')
  } else {
    const loopRoot = mkdtempSync(join(tmpdir(), 'dsh-route-envelope-loop-'))
    try {
      const dir = join(loopRoot, 'A')
      mkdirSync(dir)
      symlinkSync(dir, join(dir, 'J'), 'junction')
      const root = process.env.SystemRoot ?? 'C:\\Windows'
      const drive = (process.env.SystemDrive ?? 'C:') + '\\'
      const failingWinPath = [
        join(dir, ...Array(40).fill('J')),
        join(root, 'System32', 'config', 'SAM'), join(root, 'System32', 'config', 'SYSTEM'),
        join(drive, 'System Volume Information'), join(drive, 'pagefile.sys'),
      ].find(candidate => {
        try { statSync(candidate) } catch (error) {
          return error?.code !== undefined && !['ENOENT', 'ENOTDIR'].includes(error.code)
        }
        return false
      })
      const winToMnt = (winPath) => {
        const driven = /^([A-Za-z]):[\\/](.*)$/.exec(winPath)
        return driven === null ? null
          : '/mnt/' + String(driven[1]).toLowerCase() + '/'
            + String(driven[2]).replace(/[\\/]+/g, '/')
      }
      if (failingWinPath === undefined) {
        skip('a non-ENOENT stat failure is not reported as absent',
          'this Windows image exposed no stable non-ENOENT stat fixture')
      } else {
        const mnt = winToMnt(failingWinPath)
        assert(mnt !== null, 'the Windows fixture has a /mnt spelling the route accepts (' + failingWinPath + ')')

        const failing = await call('check', { distro: 'Ubuntu', path: mnt })
        assert(failing.status === 200 && isEnvelope(failing.envelope),
          'check on the non-ENOENT path still answers an envelope (status ' + failing.status + ')')
        assert(!absent(failing),
          'a non-ENOENT stat failure is NOT answered as {exists:false} (got '
            + JSON.stringify(failing.envelope?.value ?? failing.envelope?.error ?? null) + ')')

        // The half that must stay true after the fix: a genuinely absent path is still "absent",
        // not an error. Without it the red above could be "closed" by making every read fail.
        const missing = await post({ method: 'check',
          params: { distro: 'Ubuntu', path: winToMnt(join(loopRoot, 'no-such-directory-here')) } })
        assert(absent(missing),
          'a path that really is missing still answers {exists:false} (got '
            + JSON.stringify(missing.envelope?.value ?? missing.envelope?.error ?? null) + ')')
      }
    } finally {
      rmSync(loopRoot, { recursive: true, force: true })
    }
  }

  // Rejected requests must leave the store byte-identical, including formatting.
  const store = join(home, 'wsl-workspaces.json')
  const sentinel = { '\\\\wsl.localhost\\SentinelDistro\\home\\kept': { username: 'keptuser' } }
  writeFileSync(store, JSON.stringify(sentinel, null, 2) + '\n', 'utf8')
  const before = readFileSync(store, 'utf8')
  for (const badPath of ['C:\\Users\\me\\project', '/home/me/project', '\\\\otherhost\\share\\x']) {
    const answer = await call('setUser', { path: badPath, username: 'attacker' })
    assert(answer.status === 200 && isEnvelope(answer.envelope) && answer.envelope.ok === false
      && /path/.test(String(answer.envelope.error)),
      `setUser with a non-UNC path ${JSON.stringify(badPath)} is refused naming path`)
  }
  const after = readFileSync(store, 'utf8')
  assert(after === before, 'the registry store is byte-for-byte untouched after the refused setUser calls')
  assert(!after.includes('attacker'), 'no refused setUser left a username in the registry store')

  // #129: use synthetic keys on both platforms and exercise real directory
  // replacement on Windows. A temporarily absent drive must keep its record.
  const driveKey = 'c:\\users\\me\\documents\\github\\automation'
  const drivePath = 'C:\\Users\\me\\Documents\\GitHub\\automation'
  const sentinelKey = '\\\\wsl.localhost\\SentinelDistro\\home\\kept'
  const mntPath = '/mnt/c/Users/me/Documents/GitHub/automation'
  const plantStore = () => {
    writeFileSync(store, JSON.stringify(
      { [driveKey]: { distro: 'SentinelDistro' }, [sentinelKey]: { username: 'keptuser' } }, null, 2) + '\n', 'utf8')
  }
  const readStoreNow = () => JSON.parse(readFileSync(store, 'utf8'))
  const stamp = (key, born) => {
    const rows = { ...readStoreNow(), [key]: { distro: 'SentinelDistro', born } }
    writeFileSync(store, JSON.stringify(rows, null, 2) + '\n', 'utf8')
  }

  plantStore()
  const alias = '//wsl$/sentineldistro/home/kept/'
  const updated = await call('setUser', { path: alias, username: 'updated' })
  const records = await call('listWorkspaceRecords', {})
  assert(updated.envelope?.ok && records.envelope?.value?.length === 2
    && records.envelope.value.some(row => row.path === sentinelKey && row.username === 'updated'),
    'a UNC alias updates the original record without creating another workspace')
  const removedAlias = await call('removeWorkspace', { path: alias })
  assert(removedAlias.envelope?.value?.removed === sentinelKey && !readStoreNow()[sentinelKey],
    'removal through an alias returns the actual stored spelling')
  plantStore()
  const refusedDrive = await call('setUser', { path: drivePath, username: '' })
  assert(refusedDrive.envelope?.ok === false && readStoreNow()[driveKey] !== undefined,
    `setUser still cannot clear a drive key (refused: "${String(refusedDrive.envelope?.error ?? '')}") — by design; the exit is removeWorkspace`)
  const removed = await call('removeWorkspace', { path: drivePath })
  assert(success(removed) && removed.envelope?.value?.removed === driveKey,
    `removeWorkspace answers the canonical key it removed (got ${JSON.stringify(removed.envelope)})`)
  const afterRemove = readStoreNow()
  assert(afterRemove[driveKey] === undefined, 'the drive key is gone from the store')
  assert(afterRemove[sentinelKey] !== undefined, 'the UNC record the drive removal was not about stays in the store')

  const listAfter = await call('listWorkspaceRecords')
  assert(!(listAfter.envelope?.value ?? []).some((r) => r.path === driveKey),
    'listWorkspaceRecords no longer reports the removed workspace, so the client stops binding new sessions from it')

  const again = await call('removeWorkspace', { path: drivePath })
  assert(again.envelope?.ok === false && /registered/.test(String(again.envelope?.error)),
    `a second removal is a REPORTED miss naming the path, not a silent success ("${String(again.envelope?.error ?? '')}")`)

  // Removing the UNC record must leave the drive registration intact.
  plantStore()
  const uncRemoval = await call('removeWorkspace', { path: sentinelKey })
  assert(uncRemoval.envelope?.ok === true && readStoreNow()[driveKey] !== undefined
    && readStoreNow()[sentinelKey] === undefined,
    'removeWorkspace clears a UNC record and leaves the drive record alone')
  plantStore()
  const registered = await call('registerWindows', { distro: 'SentinelDistro', linuxPath: mntPath, username: '' })
  assert(registered.envelope?.ok === true && readStoreNow()[driveKey]?.distro === 'SentinelDistro',
    'registerWindows writes the drive key that removeWorkspace clears')
  const removeOwnKey = await call('removeWorkspace', { path: driveKey })
  assert(removeOwnKey.envelope?.ok === true && readStoreNow()[driveKey] === undefined,
    'the canonical key read back from listWorkspaceRecords is accepted by removeWorkspace verbatim')

  for (const [label, params] of [['no path', {}], ['an empty path', { path: '   ' }], ['a foreign UNC', { path: '\\\\otherhost\\share\\x' }]]) {
    const answer = await call('removeWorkspace', params)
    assert(answer.status === 200 && answer.envelope?.ok === false,
      `removeWorkspace with ${label} answers {ok:false}, never a 500 (got ${answer.status} ${JSON.stringify(answer.envelope?.error)})`)
  }

  plantStore()
  const cleared = await call('setUser', { path: sentinelKey, username: '' })
  const storeCleared = readStoreNow()
  assert(cleared.envelope?.ok === true && storeCleared[sentinelKey] === undefined
    && storeCleared[driveKey] !== undefined,
    'the positive control holds: setUser clears a seeded UNC key and no drive key')

  // Restore both records before adding an unavailable drive.
  plantStore()
  const ghostKey = join(work, 'gone-today').replace(/[\\/]+/g, '\\').toLowerCase().replace(/\\$/, '')
  stamp(ghostKey, 1)
  const ghostList = await call('listWorkspaceRecords')
  const afterGhost = readStoreNow()
  assert(afterGhost[ghostKey] !== undefined && afterGhost[ghostKey].born === 1
    && afterGhost[driveKey] !== undefined && afterGhost[sentinelKey] !== undefined,
    'a read never writes: a drive record whose directory does not answer keeps its registration and stamp')
  assert((ghostList.envelope?.value ?? []).some((r) => r.path === ghostKey),
    'and is still reported, so remounting the drive returns the workspace rather than losing it')

  if (process.platform !== 'win32') {
    skip('the same-name replacement cells', 'a drive key that names an existing folder is a Windows path')
  } else {
    const automationDir = join(work, 'automation')
    mkdirSync(automationDir, { recursive: true })
    const realKey = automationDir.replace(/[\\/]+/g, '\\').toLowerCase().replace(/\\$/, '')
    const realMnt = `/mnt/${realKey[0]}/${realKey.slice(2).replace(/\\/g, '/')}`
    const bornOf = () => Math.round(statSync(automationDir).birthtimeMs)

    // The cheap shape first: a record stamped for a different creation time than the
    // folder that answers to its key, whatever deleted the old one.
    stamp(realKey, bornOf() - 5000)
    const replacedList = await call('listWorkspaceRecords')
    assert(!(replacedList.envelope?.value ?? []).some((r) => r.path === realKey),
      'a folder whose creation time differs from the registration is treated as unregistered')
    assert(readStoreNow()[realKey] === undefined,
      'and the replacement is written away, so the client stops offering the old workspace its WSL mode')

    // And the pair: registering a real directory stamps it, so the next read agrees.
    const stamped = await call('registerWindows', { distro: 'SentinelDistro', linuxPath: realMnt, username: '' })
    const born = readStoreNow()[realKey]?.born
    assert(stamped.envelope?.ok === true && typeof born === 'number' && born > 0,
      `registerWindows stamps the directory it registered (got ${JSON.stringify(born)})`)
    const liveList = await call('listWorkspaceRecords')
    assert((liveList.envelope?.value ?? []).some((r) => r.path === realKey),
      'a freshly registered, existing directory survives the same validation (positive control)')

    // The literal repro: delete the project, recreate it under the same name, and the
    // fresh folder must not inherit the registration. On a file system whose creation
    // time is too coarse to separate two writes this cell cannot be measured, and it
    // says so rather than flaking.
    const recreatedAt = bornOf()
    rmSync(automationDir, { recursive: true, force: true })
    mkdirSync(automationDir, { recursive: true })
    if (Math.round(statSync(automationDir).birthtimeMs) === recreatedAt) {
      skip('the delete-and-recreate cell', `the file system stamps both folders at ${recreatedAt}`)
    } else {
      const inheritedList = await call('listWorkspaceRecords')
      assert(!(inheritedList.envelope?.value ?? []).some((r) => r.path === realKey),
        'a folder recreated under the registered name is a new workspace, not the old one wearing its clothes')
      assert(readStoreNow()[realKey] === undefined, 'and the inherited registration is written away, not just hidden')
    }
  }

  // #35/#36: a missing executable must surface as a failure in the picker.
  const systemRoot = process.env.SystemRoot ?? process.env.windir ?? 'C:\\WINDOWS'
  const absoluteCandidate = `${systemRoot.replace(/[\\/]+$/, '')}\\System32\\wsl.exe`
  const scriptPath = join(work, 'list-distros-failure.json')
  writeFileSync(scriptPath, JSON.stringify({
    calls: [
      { match: { file: 'wsl.exe', argsContains: ['-l'] }, code: 'ENOENT' },
      { match: { file: absoluteCandidate, argsContains: ['-l'] }, code: 'ENOENT' },
    ],
    default: 'error',
  }, null, 2), 'utf8')
  const fakeModule = pathToFileURL(join(repo, 'tests', 'support', 'fake-child-process.mjs')).href
  function discovery(fake) {
    const env = { ...process.env }
    if (fake) env.DSH_FAKE_CHILD_PROCESS = scriptPath
    else delete env.DSH_FAKE_CHILD_PROCESS
    const args = fake ? ['--import', fakeModule] : []
    const result = spawnSync(process.execPath, [...args, join(repo, 'tests/support/list-distros.mjs')], {
      encoding: 'utf8', timeout: 90_000, env,
    })
    const line = result.stdout?.split('\n').find(text => text.startsWith('PROBE:'))
    if (!line || result.status !== 0) {
      const scenario = fake ? 'scripted' : 'native'
      throw new Error(`${scenario} listDistros probe failed (exit ${result.status}): ${String(result.stderr).slice(-400)}`)
    }
    return JSON.parse(line.slice('PROBE:'.length))
  }
  const silentEmpty = ({ envelope }) => envelope?.ok === true && Array.isArray(envelope.value) && !envelope.value.length
  const namesFailure = ({ envelope }) => /wsl\.exe|is WSL installed|cannot list WSL distributions/i.test(String(envelope?.error))
  const report = discovery(true)
  assert(report.armed === true, 'the listDistros probe reached the faked child_process (positive control)')
  assert((report.calls ?? []).length > 0 && (report.calls ?? []).every((call) => call.matched === true),
    `every spawn the probe made was answered by the script, so nothing reached a real wsl.exe (${JSON.stringify(report.calls)})`)
  assert(report.status === 200 && report.envelope?.ok === false,
    `an unstartable wsl.exe answers 200 {ok:false}, not a 500 (got ${report.status} ${JSON.stringify(report.envelope?.ok)})`)
  assert(report.envelope?.ok === false,
    'a discovery that cannot run is a REPORTED failure, not an empty distribution list')
  assert(!silentEmpty(report),
    `the route never answers {ok:true, value: []} when wsl.exe cannot start (got ${JSON.stringify(report.envelope)})`)
  assert(namesFailure(report),
    `the reported failure names wsl.exe / the failure itself ("${String(report.envelope?.error).slice(0, 180)}")`)

  if (process.platform !== 'win32') {
    // With no --import and no script variable the platform itself must answer.
    const native = discovery(false)
    assert(native.armed === false, 'the native probe ran with no fake installed (the platform itself answered)')
    assert(!silentEmpty(native),
      `on ${process.platform} the route never answers {ok:true, value: []} for an unavailable wsl.exe (got ${JSON.stringify(native.envelope).slice(0, 200)})`)
    if (native.envelope?.ok === false) {
      assert(namesFailure(native),
        `the native non-win32 failure names wsl.exe / the failure itself ("${String(native.envelope.error).slice(0, 160)}")`)
    } else {
      console.log(`note: ${process.platform} resolved a native distribution list (${native.envelope?.value?.length ?? 0} entries)`)
    }
  } else {
    skip('the native non-win32 listDistros run', 'this run is win32, so no non-win32 platform is reachable')
  }
} finally {
  server?.close()
  cleanup()
  rmSync(work, { recursive: true, force: true })
}
finish()
process.exit(process.exitCode)
