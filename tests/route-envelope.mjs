/**
 * Drives the SHIPPED dialog data route over a real loopback socket.
 *
 * The seam is exact and already proven reachable: `src/index.ts:864-896` registers
 * `{ kind: 'exact', path, handler(req, res) }` on the host's `webServer` service, and
 * `tests/host-materialize.mjs:223` captures that registration but throws the handler away.
 * This file keeps the handler, mounts it in a real `node:http` server bound to
 * `127.0.0.1:0`, and answers it with `fetch`. Nothing is stubbed between the socket and the
 * dispatch: the loopback fence, the method fence, the body cap, the params guard and every
 * `SEARCH`-free envelope shape are the ones `lib/index.js` actually ships.
 *
 * Plane: `lib/` (the committed build output the harness loads), never `src/`.
 *
 * Two deliberate departures from "just use fetch", both forced by the client, not the subject:
 *  - the `Host` fence is driven with `node:http`'s client, because Node's `fetch` (undici)
 *    silently drops a caller-supplied `Host` header, so a fetch-driven rebinding probe would
 *    test the client rather than the fence. The socket is still a real 127.0.0.1 socket and
 *    the header is still real wire bytes.
 *  - a non-loopback PEER address cannot be produced by a socket that is bound to loopback, and
 *    binding outside 127.0.0.1 is out of bounds for this suite. The peer address is therefore
 *    substituted on the request object the handler receives (everything else — method, headers,
 *    body stream, response — stays real). That is labelled below and it is the weaker of the two
 *    fence halves; the `Host` half is genuine wire data.
 *
 *   node tests/route-envelope.mjs
 *
 * @module dsh-wsl-workspace/tests/route-envelope
 */

import { createServer, request as httpRequest } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const NAME = 'ROUTE ENVELOPE'
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MAX_BODY_BYTES = 1048576
/** TEST-NET-3 documentation prefix: definitively not a loopback address. */
const NON_LOOPBACK_PEER = '203.0.113.9'

let failures = 0
let skips = 0
const assert = (condition, label) => {
  if (condition) {
    console.log(`ok: ${label}`)
    return
  }
  failures += 1
  console.error(`not ok: ${label}`)
}
/** A skip is never a pass: it is printed loudly and reported in the verdict line. */
const skip = (label, reason) => {
  skips += 1
  console.error(`SKIP: ${label} — platform cannot answer it here (${reason})`)
}

const isEnvelope = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && typeof value.ok === 'boolean'

// ── harness: temp DSH_HOME, the captured route, a real server ──────────────
// The registry store lives under DSH_HOME, so assertion 10 needs it pointed at a
// temp directory *before* the plugin's credential module resolves a path.
const home = mkdtempSync(join(tmpdir(), 'dsh-route-envelope-home-'))
const work = mkdtempSync(join(tmpdir(), 'dsh-route-envelope-'))
process.env.DSH_HOME = home

let server
try {
  const { apply } = await import(pathToFileURL(join(repo, 'lib', 'index.js')).href)
  const registrations = []
  // Only `webServer` is answered: with `agentPresets` absent the preset materializer
  // never runs, so this harness spawns nothing and writes nothing but the temp home.
  const fakeCtx = {
    get: (key) =>
      key === 'webServer'
        ? { register: (route) => { registrations.push(route); return () => {} } }
        : undefined,
    effect: (fn) => { fn(); return () => {} },
  }
  apply(fakeCtx, { route: '/dsh-wsl-workspace/api' })

  assert(registrations.length === 1, 'the shipped apply() registers exactly one webServer route')
  assert(registrations[0]?.kind === 'exact' && registrations[0]?.path === '/dsh-wsl-workspace/api',
    'the registration is an exact mount on the configured path')
  assert(typeof registrations[0]?.handler === 'function',
    'the captured registration carries a handler function')
  assert(registrations[0]?.auth === 'anonymous',
    'the route declares anonymous admission — 0.3 webserver defaults missing auth to "required" and would refuse the loopback POST before the handler')

  const handler = registrations[0].handler
  server = createServer((req, res) => {
    // An early response while the client is still uploading can surface an ECONNRESET on the
    // request side; that is the harness's problem, not the subject's.
    req.on('error', () => {})
    if (req.headers['x-test-non-loopback-peer'] === '1') {
      Object.defineProperty(req, 'socket', {
        value: { remoteAddress: NON_LOOPBACK_PEER },
        configurable: true,
      })
    }
    res.on('finish', () => { req.resume() })
    try {
      const answered = handler(req, res)
      if (answered !== undefined && typeof answered?.catch === 'function') {
        answered.catch((error) => {
          console.error(`handler rejected: ${String(error?.message ?? error)}`)
          if (!res.headersSent) res.writeHead(500), res.end('{}')
        })
      }
    } catch (error) {
      failures += 1
      console.error(`not ok: the handler threw synchronously (${String(error?.message ?? error)})`)
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }), res.end('{"ok":false}')
    }
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const port = server.address().port
  const url = `http://127.0.0.1:${port}/dsh-wsl-workspace/api`
  assert(server.address().address === '127.0.0.1', 'the server is bound to 127.0.0.1 only')

  /** One real request; every fetch carries an AbortSignal.timeout. */
  async function post(body, options = {}) {
    const response = await fetch(url, {
      method: options.method ?? 'POST',
      body: options.raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      headers: options.headers,
      signal: AbortSignal.timeout(20_000),
    })
    const text = await response.text()
    let envelope
    try {
      envelope = JSON.parse(text)
    } catch {
      envelope = undefined
    }
    return { status: response.status, text, envelope, headers: response.headers }
  }

  /**
   * The `Host` fence over real wire bytes. Node's fetch drops a caller-set `Host`,
   * so this is `node:http`'s client: the header arrives at the subject as bytes on
   * a genuine 127.0.0.1 socket.
   */
  function postHost(host, body) {
    return new Promise((settle, fail) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/dsh-wsl-workspace/api',
          method: 'POST',
          headers: { host, 'content-type': 'application/json' },
          timeout: 20_000,
        },
        (response) => {
          let text = ''
          response.setEncoding('utf8')
          response.on('data', (chunk) => { text += chunk })
          response.on('end', () => {
            let envelope
            try {
              envelope = JSON.parse(text)
            } catch {
              envelope = undefined
            }
            settle({ status: response.statusCode, text, envelope, headers: response.headers })
          })
        },
      )
      req.on('timeout', () => { req.destroy(new Error('host-probe timed out')) })
      req.on('error', fail)
      req.end(body === undefined ? '{}' : JSON.stringify(body))
    })
  }

  // ── 1. the loopback fence ───────────────────────────────────────────────
  const allowed = await post({ method: 'describe' })
  assert(allowed.status === 200 && allowed.envelope?.ok === true,
    'a real loopback request with a loopback Host is answered (the fence is not blanket-403)')

  // A separate built provider entry must publish to the same store as the
  // built HTTP entry. This catches accidentally duplicated code-split state.
  const { Context } = await import('@deepseek-ai/cordis')
  const { WslFileSystem } = await import(pathToFileURL(join(repo, 'lib', 'fs.js')).href)
  for (const [id, distro] of [['route-ubuntu', 'Ubuntu-20.04'], ['route-debian', 'Debian']]) {
    const context = new Context()
    context.provide('agentPresets', { serviceFor: (_agent, name) => context.get(name) })
    await context.plugin(WslFileSystem, { distro })
    const firstRequest = post({ method: 'referenceSession', params: { sessionId: id, wait: true } })
    await context.serial('agent/created', { agent: { session: { id, header: { cwd: 'D:/projects/demo' } } }, source: 'create' })
    const answer = await firstRequest
    assert(answer.envelope?.ok && answer.envelope.value.status === 'bound' && answer.envelope.value.distro === distro,
      `built fs selection reaches built route under its source session: ${id}`)
  }
  const missingBinding = await post({ method: 'referenceSession', params: { sessionId: 'never-executed' } })
  assert(missingBinding.envelope?.value?.status === 'unknown', 'a missing execution is not mapped to the current default')
  const badBinding = await post({ method: 'referenceSession', params: {} })
  assert(badBinding.envelope?.ok === false, 'referenceSession validates its source identity')

  const foreignPeer = await post({ method: 'describe' }, {
    headers: { 'x-test-non-loopback-peer': '1' },
  })
  assert(foreignPeer.status === 403 && foreignPeer.envelope?.ok === false
    && foreignPeer.envelope?.error === 'loopback-only',
    `a non-loopback socket peer gets 403 loopback-only (peer ${NON_LOOPBACK_PEER}, substituted address)`)

  const rebound = await postHost('evil.example.com', { method: 'describe' })
  assert(rebound.status === 403 && rebound.envelope?.ok === false && rebound.envelope?.error === 'loopback-only',
    'a spoofed non-loopback Host header gets 403 loopback-only (DNS-rebinding class)')
  const spoofedHostSeen = rebound.text
  assert(spoofedHostSeen.includes('loopback-only'), 'the Host-fence answer is the fence envelope, not a dispatch result')

  const bareLoopbackHost = await postHost('127.0.0.1', { method: 'describe' })
  assert(bareLoopbackHost.status === 200 && bareLoopbackHost.envelope?.ok === true,
    'Host "127.0.0.1" without a port is accepted (hostNameOf strips ports, does not reject)')
  const localhostHost = await postHost('localhost', { method: 'describe' })
  assert(localhostHost.status === 200 && localhostHost.envelope?.ok === true,
    'Host "localhost" is accepted')
  const looksLoopbackButIsNot = await postHost('evil.localhost.example.com', { method: 'describe' })
  assert(looksLoopbackButIsNot.status === 403,
    'a Host that merely contains "localhost" is refused (the fence is an exact hostname set, not a substring test)')

  // ── 2. the method fence ─────────────────────────────────────────────────
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const answer = await post(undefined, { method })
    assert(answer.status === 405 && answer.envelope?.ok === false
      && answer.envelope?.error === 'method not allowed',
      `${method} gets 405 method not allowed`)
  }

  // ── 3. the body cap, at the exact boundary ──────────────────────────────
  // readBody() counts bytes of the whole body, so the fixture is padded to an exact
  // length rather than to an approximate one. `describe` ignores params, so the
  // padding is inert and the two halves differ only by one byte.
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
  assert(atCapAnswer.status === 200 && atCapAnswer.envelope?.ok === true,
    'a body of exactly 1 MiB is accepted')
  const overCapAnswer = await post(undefined, { raw: overCap })
  assert(overCapAnswer.status === 400 && overCapAnswer.envelope?.ok === false
    && typeof overCapAnswer.envelope?.error === 'string'
    && /too large/.test(overCapAnswer.envelope.error),
    'a body of 1 MiB + 1 byte is refused with a parseable envelope naming the size limit')

  // ── 4. params that is not an object ─────────────────────────────────────
  // The ticket asks for "a parseable 200 {ok:false} envelope naming the bad field,
  // not a 500 and not an empty body". The shipped route answers 400, not 200
  // (`lib/index.js:1902-1908`): the substance — parseable, ok:false, names `params`,
  // never a 500, never empty — is asserted, and the exact status is pinned as well so
  // a change in either direction is visible. The 200-vs-400 wording gap is reported.
  for (const [label, params] of [['null', null], ['an array', ['a', 'b']], ['a string', 'oops']]) {
    const answer = await post({ method: 'describe', params })
    assert(isEnvelope(answer.envelope) && answer.envelope.ok === false,
      `params as ${label} yields a parseable {ok:false} envelope`)
    assert(answer.status !== 500, `params as ${label} is not a 500`)
    assert(answer.text.length > 0, `params as ${label} is not an empty body`)
    assert(typeof answer.envelope.error === 'string' && /params/.test(answer.envelope.error),
      `params as ${label} names the offending field ("${answer.envelope?.error ?? ''}")`)
    assert(answer.status === 400,
      `params as ${label} answers HTTP 400 (the shipped status; pinned so a drift either way is visible)`)
  }

  // ── 5. unknown method ───────────────────────────────────────────────────
  const unknown = await post({ method: 'noSuchMethod' })
  assert(unknown.status === 200 && isEnvelope(unknown.envelope) && unknown.envelope.ok === false
    && /unknown method/.test(String(unknown.envelope.error)),
    `an unknown method answers 200 {ok:false} naming it ("${unknown.envelope?.error ?? ''}")`)

  // ── 6. describe answers the manifest, live ──────────────────────────────
  const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
  const declared = manifest?.dsh?.compatibility?.dshReleases
  assert(declared !== undefined && typeof declared === 'object' && !Array.isArray(declared)
    && Object.keys(declared).length > 0,
    `package.json declares a non-empty dsh.compatibility.dshReleases (${Object.keys(declared ?? {}).length} entries)`)
  const described = await post({ method: 'describe' })
  assert(described.status === 200 && described.envelope?.ok === true, 'describe answers {ok:true}')
  const runtime = described.envelope?.value
  assert(Array.isArray(runtime?.releases), 'describe reports a releases array')
  const runtimeIds = (runtime?.releases ?? []).map((entry) => entry.id).sort()
  const declaredIds = Object.keys(declared ?? {}).sort()
  assert(JSON.stringify(runtimeIds) === JSON.stringify(declaredIds),
    `describe's release ids equal package.json's (runtime ${runtimeIds.length} vs manifest ${declaredIds.length}; ` +
      `missing ${JSON.stringify(declaredIds.filter((id) => !runtimeIds.includes(id)))} ` +
      `extra ${JSON.stringify(runtimeIds.filter((id) => !declaredIds.includes(id)))})`)
  const runtimeStatuses = (runtime?.releases ?? [])
    .map((entry) => `${entry.id}=${entry.status}`)
    .sort()
    .join(',')
  const declaredStatuses = Object.entries(declared ?? {})
    .map(([id, status]) => `${id}=${status}`)
    .sort()
    .join(',')
  assert(runtimeStatuses === declaredStatuses,
    'describe reports each release with the status the manifest declares')
  assert(runtime?.version === manifest?.version,
    `describe reports package.json's version (runtime ${runtime?.version} vs manifest ${manifest?.version})`)

  const connectionForm = await post({ method: 'wslConnectionCheck', params: { distro: 'Ubuntu' } })
  assert(connectionForm.status === 403,
    'the WSL connection probe rejects form-compatible non-JSON requests')
  const connectionHeaders = { 'content-type': 'application/json' }
  const invalidConnection = await post({ method: 'wslConnectionCheck', params: { distro: '../Ubuntu' } }, { headers: connectionHeaders })
  assert(invalidConnection.envelope?.ok === false && /distro/.test(invalidConnection.envelope.error),
    'the connection probe validates the distribution before running a command')
  const invalidConnectionUser = await post({ method: 'wslConnectionCheck', params: { distro: 'Ubuntu', username: 123 } }, { headers: connectionHeaders })
  assert(invalidConnectionUser.envelope?.ok === false && /username/.test(invalidConnectionUser.envelope.error),
    'the connection probe refuses non-string usernames')

  // ── 7. the headers the code sets ────────────────────────────────────────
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

  // ── 8. check: the path and distro gates ─────────────────────────────────
  const relative = await post({ method: 'check', params: { distro: 'Ubuntu', path: 'relative/dir' } })
  assert(relative.status === 200 && relative.envelope?.ok === false
    && /path/.test(String(relative.envelope.error)) && !/distro/.test(String(relative.envelope.error)),
    `check with a relative path answers {ok:false} naming path ("${relative.envelope?.error ?? ''}")`)

  // The distro gate runs BEFORE the UNC is built (src/index.ts:315-319: requireDistro,
  // then requireLinuxPath, then joinUnc/statSync). That ordering is what makes this
  // discriminating rather than message-matching: both paths below carry a perfectly
  // valid absolute Linux path, so if the bad distro reached joinUnc the 9P read would
  // simply miss and the route would answer the SUCCESS shape
  // {ok:true, value:{exists:false, isDirectory:false}} — never {ok:false} naming distro.
  for (const badDistro of ['..', '../evil', 'a/b', 'C:\\evil', 'Ubuntu/..']) {
    const answer = await post({ method: 'check', params: { distro: badDistro, path: '/home/none/such/dir' } })
    assert(answer.status === 200 && isEnvelope(answer.envelope) && answer.envelope.ok === false
      && /distro/.test(String(answer.envelope.error)),
      `check with distro ${JSON.stringify(badDistro)} answers {ok:false} naming distro`)
    assert(!(answer.envelope?.ok === true && answer.envelope?.value?.exists === false),
      `check with distro ${JSON.stringify(badDistro)} did not fall through to a constructed UNC read`)
  }

  // ── 8b. a non-ENOENT stat failure must not be called absent ───────────────
  // src/index.ts maps only ENOENT to {exists:false}. This seam keeps the distinction visible
  // for an existing Windows path whose stat fails for another OS reason. A junction cycle is the
  // first real fixture, with protected system paths as a fallback because Windows versions and
  // runner images do not all make junction traversal throw the same way. The posix tier is
  // declared, not passed: joinUnc there produces a \\wsl.localhost\... string that is only a
  // filename, so no Windows-drive stat failure is reachable through this route on the Ubuntu
  // runner.
  if (process.platform !== 'win32') {
    skip('a non-ENOENT stat failure is not reported as absent',
      'no Windows-drive stat failure is reachable through this route on posix')
  } else {
    const loopRoot = mkdtempSync(join(tmpdir(), 'dsh-route-envelope-loop-'))
    try {
      const isNonAbsent = (code) => code !== undefined && code !== 'ENOENT' && code !== 'ENOTDIR'
      const dirA = join(loopRoot, 'A')
      mkdirSync(dirA)
      symlinkSync(dirA, join(dirA, 'J'), 'junction')
      const deep = join(dirA, ...Array.from({ length: 40 }, () => 'J'))
      let failingWinPath
      try {
        statSync(deep)
      } catch (error) {
        if (isNonAbsent(error?.code)) failingWinPath = deep
      }
      if (failingWinPath === undefined) {
        const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
        const systemDrive = process.env.SystemDrive ?? 'C:'
        const protectedCandidates = [
          join(systemRoot, 'System32', 'config', 'SAM'),
          join(systemRoot, 'System32', 'config', 'SYSTEM'),
          join(systemDrive + '\\', 'System Volume Information'),
          join(systemDrive + '\\', 'pagefile.sys'),
        ]
        for (const candidate of protectedCandidates) {
          try {
            statSync(candidate)
          } catch (error) {
            if (isNonAbsent(error?.code)) {
              failingWinPath = candidate
              break
            }
          }
        }
      }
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

        const failing = await post({ method: 'check', params: { distro: 'Ubuntu', path: mnt } })
        assert(failing.status === 200 && isEnvelope(failing.envelope),
          'check on the non-ENOENT path still answers an envelope (status ' + failing.status + ')')
        assert(!(failing.envelope?.ok === true && failing.envelope?.value?.exists === false),
          'a non-ENOENT stat failure is NOT answered as {exists:false} (got '
            + JSON.stringify(failing.envelope?.value ?? failing.envelope?.error ?? null) + ')')

        // The half that must stay true after the fix: a genuinely absent path is still "absent",
        // not an error. Without it the red above could be "closed" by making every read fail.
        const absent = await post({ method: 'check',
          params: { distro: 'Ubuntu', path: winToMnt(join(loopRoot, 'no-such-directory-here')) } })
        assert(absent.envelope?.ok === true && absent.envelope?.value?.exists === false,
          'a path that really is missing still answers {exists:false} (got '
            + JSON.stringify(absent.envelope?.value ?? absent.envelope?.error ?? null) + ')')
      }
    } finally {
      rmSync(loopRoot, { recursive: true, force: true })
    }
  }

  // ── 10. setUser: refused before any registry call ──────────────────────
  // The store is DSH_HOME/wsl-workspaces.json. A sentinel is planted, then a non-UNC
  // path is offered WITH a username: had requireWslUnc not thrown first, the registry
  // write would have rewritten the file. Untouched bytes are the observable.
  const store = join(home, 'wsl-workspaces.json')
  const sentinel = { '\\\\wsl.localhost\\SentinelDistro\\home\\kept': { username: 'keptuser' } }
  writeFileSync(store, JSON.stringify(sentinel, null, 2) + '\n', 'utf8')
  const before = readFileSync(store, 'utf8')
  for (const badPath of ['C:\\Users\\me\\project', '/home/me/project', '\\\\otherhost\\share\\x']) {
    const answer = await post({ method: 'setUser', params: { path: badPath, username: 'attacker' } })
    assert(answer.status === 200 && isEnvelope(answer.envelope) && answer.envelope.ok === false
      && /path/.test(String(answer.envelope.error)),
      `setUser with a non-UNC path ${JSON.stringify(badPath)} is refused naming path`)
  }
  const after = readFileSync(store, 'utf8')
  assert(after === before, 'the registry store is byte-for-byte untouched after the refused setUser calls')
  assert(!after.includes('attacker'), 'no refused setUser left a username in the registry store')

  // ── 11. issue #129: a drive-keyed registration has an exit ─────────────
  // Reproduction lock, kept in this file because this is the seam the dialog
  // actually uses — the shipped route over a socket, with `registerWindows` and
  // `listWorkspaceRecords` as the two ends the reporter read. Nothing here starts
  // a distribution: the store is keyed on the path string, and a name that does
  // not resolve only ever surfaces if a removal is followed by a `check`.
  // The key is synthetic on purpose. A drive path only exists on the platform that
  // has drive letters, so a fixture that insisted on a real folder would answer on
  // the Windows runner and refuse on the ubuntu one — which measures the runner, not
  // the route. The cells that genuinely need a folder on disk are tiered in §12.
  const driveKey = 'c:\\users\\me\\documents\\github\\automation'
  const drivePath = 'C:\\Users\\me\\Documents\\GitHub\\automation'
  const sentinelKey = '\\\\wsl.localhost\\SentinelDistro\\home\\kept'
  const mntPath = '/mnt/c/Users/me/Documents/GitHub/automation'
  const plantStore = () => {
    writeFileSync(store, JSON.stringify(
      { [driveKey]: { distro: 'SentinelDistro' }, [sentinelKey]: { username: 'keptuser' } }, null, 2) + '\n', 'utf8')
  }
  const readStoreNow = () => JSON.parse(readFileSync(store, 'utf8'))

  plantStore()
  const alias = '//wsl$/sentineldistro/home/kept/'
  const updated = await post({ method: 'setUser', params: { path: alias, username: 'updated' } })
  const records = await post({ method: 'listWorkspaceRecords', params: {} })
  assert(updated.envelope?.ok && records.envelope?.value?.length === 2
    && records.envelope.value.some(row => row.path === sentinelKey && row.username === 'updated'),
    'a UNC alias updates the original record without creating another workspace')
  const removedAlias = await post({ method: 'removeWorkspace', params: { path: alias } })
  assert(removedAlias.envelope?.value?.removed === sentinelKey && !readStoreNow()[sentinelKey],
    'removal through an alias returns the actual stored spelling')

  plantStore()
  // The defect's own half, still asserted: the store's original delete resolves a
  // UNC key and throws on a drive one, so the dialog's old exit cannot clear a
  // `/mnt/<drive>` record. #129's answer is the method below, not a change here.
  const refusedDrive = await post({ method: 'setUser', params: { path: drivePath, username: '' } })
  assert(refusedDrive.envelope?.ok === false && readStoreNow()[driveKey] !== undefined,
    `setUser still cannot clear a drive key (refused: "${String(refusedDrive.envelope?.error ?? '')}") — by design; the exit is removeWorkspace`)

  // removeWorkspace takes the store key verbatim, the same spelling setUser and
  // listWorkspaceRecords use: the dialog reads it from listWorkspaceRecords rather
  // than canonicalising Windows paths in a browser, so that is the one spelling to serve.
  const removed = await post({ method: 'removeWorkspace', params: { path: drivePath } })
  assert(removed.status === 200 && removed.envelope?.ok === true && removed.envelope?.value?.removed === driveKey,
    `removeWorkspace answers the canonical key it removed (got ${JSON.stringify(removed.envelope)})`)
  const afterRemove = readStoreNow()
  assert(afterRemove[driveKey] === undefined, 'the drive key is gone from the store')
  assert(afterRemove[sentinelKey] !== undefined, 'the UNC record the drive removal was not about stays in the store')

  const listAfter = await post({ method: 'listWorkspaceRecords' })
  assert(!(listAfter.envelope?.value ?? []).some((r) => r.path === driveKey),
    'listWorkspaceRecords no longer reports the removed workspace, so the client stops binding new sessions from it')

  const again = await post({ method: 'removeWorkspace', params: { path: drivePath } })
  assert(again.envelope?.ok === false && /registered/.test(String(again.envelope?.error)),
    `a second removal is a REPORTED miss naming the path, not a silent success ("${String(again.envelope?.error ?? '')}")`)

  // The UNC half, on the same method — and an idempotent clear is NOT enough here:
  // a caller removing a workspace must be told when there was nothing to remove.
  plantStore()
  const uncRemoval = await post({ method: 'removeWorkspace', params: { path: sentinelKey } })
  assert(uncRemoval.envelope?.ok === true && readStoreNow()[driveKey] !== undefined
    && readStoreNow()[sentinelKey] === undefined,
    'removeWorkspace clears a UNC record and leaves the drive record alone')

  // The registration and the removal must be a pair, or the dialog list would show
  // rows its own write never produced.
  plantStore()
  const registered = await post({ method: 'registerWindows', params: { distro: 'SentinelDistro', linuxPath: mntPath, username: '' } })
  assert(registered.envelope?.ok === true && readStoreNow()[driveKey]?.distro === 'SentinelDistro',
    'registerWindows writes the drive key that removeWorkspace clears')
  const removeOwnKey = await post({ method: 'removeWorkspace', params: { path: driveKey } })
  assert(removeOwnKey.envelope?.ok === true && readStoreNow()[driveKey] === undefined,
    'the canonical key read back from listWorkspaceRecords is accepted by removeWorkspace verbatim')

  for (const [label, params] of [['no path', {}], ['an empty path', { path: '   ' }], ['a foreign UNC', { path: '\\\\otherhost\\share\\x' }]]) {
    const answer = await post({ method: 'removeWorkspace', params })
    assert(answer.status === 200 && answer.envelope?.ok === false,
      `removeWorkspace with ${label} answers {ok:false}, never a 500 (got ${answer.status} ${JSON.stringify(answer.envelope?.error)})`)
  }

  plantStore()
  const cleared = await post({ method: 'setUser', params: { path: sentinelKey, username: '' } })
  const storeCleared = readStoreNow()
  assert(cleared.envelope?.ok === true && storeCleared[sentinelKey] === undefined
    && storeCleared[driveKey] !== undefined,
    'the positive control holds: setUser clears a seeded UNC key and no drive key')
  plantStore()

  // ── 12. issue #129 repro step 2: a same-name folder is a different folder ───
  // The store is keyed by a path STRING, so deleting the directory and creating
  // another one with the same name used to hit the old record and hand the new
  // folder the old workspace's WSL mode. A drive registration now carries the
  // creation time of the directory it was made for, and a read that finds a
  // DIFFERENT directory there retires it. The positive control is the live record
  // in the same file: it must survive every one of these reads, or the gate is
  // just deleting things.
  // A POSIX temp path has no drive letter and would make the whole store invalid.
  const ghostKey = process.platform === 'win32'
    ? join(work, 'gone-today').replace(/[\\/]+/g, '\\').toLowerCase()
    : 'c:\\dsh-route-envelope\\gone-today'
  writeFileSync(store, JSON.stringify({ ...readStoreNow(), [ghostKey]: { distro: 'SentinelDistro', born: 1 } }, null, 2) + '\n', 'utf8')
  const ghostList = await post({ method: 'listWorkspaceRecords' })
  const afterGhost = readStoreNow()
  // The other half of the rule, and it is a lock, not a gap: absence is not evidence.
  // A drive that is not mounted this moment, a share that is briefly down, and a folder
  // the user has not recreated yet all read exactly like "deleted", and an earlier cut
  // of this feature answered them by deleting the registration during a plain read.
  // Deleting the workspace in the host is the exit for a genuinely gone folder, and the
  // client reconciles that (see the A1 cells in tests/client-dom.test.mjs).
  assert(afterGhost[ghostKey] !== undefined && afterGhost[ghostKey].born === 1
    && afterGhost[driveKey] !== undefined && afterGhost[sentinelKey] !== undefined,
    'a read never writes: a drive record whose directory does not answer keeps its registration and stamp')
  assert(ghostList.envelope?.ok === true && ghostList.envelope.value.some((r) => r.path === ghostKey),
    'and is still reported, so remounting the drive returns the workspace rather than losing it')

  // The reporter's own step 2: same name, different directory. This one needs a folder
  // that really exists and can be replaced, which is a Windows reading — the store key
  // has to be a drive path — so the tier is declared instead of silently green elsewhere.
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
    writeFileSync(store, JSON.stringify({ ...readStoreNow(), [realKey]: { distro: 'SentinelDistro', born: bornOf() - 5000 } }, null, 2) + '\n', 'utf8')
    const replacedList = await post({ method: 'listWorkspaceRecords' })
    assert(!(replacedList.envelope?.value ?? []).some((r) => r.path === realKey),
      'a folder whose creation time differs from the registration is treated as unregistered')
    assert(readStoreNow()[realKey] === undefined,
      'and the replacement is written away, so the client stops offering the old workspace its WSL mode')

    // And the pair: registering a real directory stamps it, so the next read agrees.
    const stamped = await post({ method: 'registerWindows', params: { distro: 'SentinelDistro', linuxPath: realMnt, username: '' } })
    const born = readStoreNow()[realKey]?.born
    assert(stamped.envelope?.ok === true && typeof born === 'number' && born > 0,
      `registerWindows stamps the directory it registered (got ${JSON.stringify(born)})`)
    const liveList = await post({ method: 'listWorkspaceRecords' })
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
      const inheritedList = await post({ method: 'listWorkspaceRecords' })
      assert(!(inheritedList.envelope?.value ?? []).some((r) => r.path === realKey),
        'a folder recreated under the registered name is a new workspace, not the old one wearing its clothes')
      assert(readStoreNow()[realKey] === undefined, 'and the inherited registration is written away, not just hidden')
    }
  }

  // ── 9. an empty picker is a reported failure (fake spawn, child process) ─
  // `listDistros()` cannot be answered honestly in this process: without the fake it
  // would run the real wsl.exe. So this one assertion runs in a child with
  // tests/support/fake-child-process.mjs installed via --import, scripted so wsl.exe
  // cannot start at all — the visible shape of issues #35/#36.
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
  const probePath = join(work, 'list-distros-probe.mjs')
  writeFileSync(probePath, `
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { fakeArmed, fakeCalls } from ${JSON.stringify(fakeModule)}
const { apply } = await import(${JSON.stringify(pathToFileURL(join(repo, 'lib', 'index.js')).href)})
const registrations = []
const ctx = {
  get: (key) => key === 'webServer'
    ? { register: (route) => { registrations.push(route); return () => {} } }
    : undefined,
  effect: (fn) => { fn(); return () => {} },
}
apply(ctx, { route: '/api' })
const server = createServer((req, res) => { req.on('error', () => {}); registrations[0].handler(req, res) })
await new Promise((settle) => server.listen(0, '127.0.0.1', settle))
const port = server.address().port
let report = {}
try {
  const response = await fetch('http://127.0.0.1:' + port + '/api', {
    method: 'POST',
    body: JSON.stringify({ method: 'listDistros' }),
    signal: AbortSignal.timeout(20000),
  })
  report = {
    status: response.status,
    envelope: await response.json(),
    armed: fakeArmed(),
    calls: fakeCalls().map((call) => ({ file: call.file, args: call.args, matched: call.matched })),
  }
} finally {
  server.close()
}
console.log('PROBE:' + JSON.stringify(report))
`, 'utf8')

  const probe = spawnSync(process.execPath,
    ['--import', fakeModule, probePath],
    {
      encoding: 'utf8',
      timeout: 90_000,
      env: { ...process.env, DSH_FAKE_CHILD_PROCESS: scriptPath },
    })
  const line = (probe.stdout ?? '').split('\n').find((candidate) => candidate.startsWith('PROBE:'))
  if (line === undefined) {
    failures += 1
    console.error(`not ok: the listDistros probe produced no report (exit ${probe.status}): `
      + `${String(probe.stderr ?? '').slice(-400)}`)
  } else {
    const report = JSON.parse(line.slice('PROBE:'.length))
    assert(report.armed === true, 'the listDistros probe reached the faked child_process (positive control)')
    assert((report.calls ?? []).length > 0 && (report.calls ?? []).every((call) => call.matched === true),
      `every spawn the probe made was answered by the script, so nothing reached a real wsl.exe (${JSON.stringify(report.calls)})`)
    assert(report.status === 200 && report.envelope?.ok === false,
      `an unstartable wsl.exe answers 200 {ok:false}, not a 500 (got ${report.status} ${JSON.stringify(report.envelope?.ok)})`)
    assert(report.envelope?.ok === false,
      'a discovery that cannot run is a REPORTED failure, not an empty distribution list')
    assert(!(report.envelope?.ok === true && Array.isArray(report.envelope?.value)
      && report.envelope.value.length === 0),
      `the route never answers {ok:true, value: []} when wsl.exe cannot start (got ${JSON.stringify(report.envelope)})`)
    assert(/wsl\.exe|is WSL installed|cannot list WSL distributions/i.test(String(report.envelope?.error)),
      `the reported failure names wsl.exe / the failure itself ("${String(report.envelope?.error).slice(0, 180)}")`)
  }

  if (process.platform !== 'win32') {
    // The ticket's literal assertion 9: on non-win32 the picker must not answer
    // {ok:true, value: []}. Run the same probe WITHOUT the fake installed — no --import,
    // no script env — so this is the real platform, not a simulation. The forbidden shape
    // is the silent empty list; a machine that genuinely has a wsl.exe on PATH answering a
    // real list is a legitimate success and is allowed.
    const native = spawnSync(process.execPath, [probePath], {
      encoding: 'utf8',
      timeout: 90_000,
      env: (() => {
        const env = { ...process.env }
        delete env.DSH_FAKE_CHILD_PROCESS
        return env
      })(),
    })
    const nativeLine = (native.stdout ?? '').split('\n').find((candidate) => candidate.startsWith('PROBE:'))
    if (nativeLine === undefined) {
      failures += 1
      console.error(`not ok: the native non-win32 listDistros probe produced no report `
        + `(exit ${native.status}): ${String(native.stderr ?? '').slice(-400)}`)
    } else {
      const nativeReport = JSON.parse(nativeLine.slice('PROBE:'.length))
      assert(nativeReport.armed === false,
        'the native probe ran with no fake installed (the platform itself answered)')
      const silentEmpty = nativeReport.envelope?.ok === true && Array.isArray(nativeReport.envelope?.value)
        && nativeReport.envelope.value.length === 0
      assert(silentEmpty === false,
        `on ${process.platform} the route never answers {ok:true, value: []} for an unavailable `
          + `wsl.exe (got ${JSON.stringify(nativeReport.envelope).slice(0, 200)})`)
      if (nativeReport.envelope?.ok === false) {
        assert(/wsl\.exe|is WSL installed|cannot list WSL distributions/i.test(String(nativeReport.envelope.error)),
          `the native non-win32 failure names wsl.exe / the failure itself `
            + `("${String(nativeReport.envelope.error).slice(0, 160)}")`)
      } else {
        console.log(`note: this ${process.platform} host resolved a real distribution list `
          + `(${(nativeReport.envelope?.value ?? []).length} entries), so the reported-failure half of `
          + 'assertion 9 is pinned by the faked scenario above; the silent-empty shape is pinned here.')
      }
    }
  } else {
    skip('the native non-win32 listDistros run', 'this run is win32, so no non-win32 platform is reachable')
    console.log('note: on win32 the literal non-win32 branch above is unreachable, so assertion 9 pins the '
      + 'same contract by making wsl.exe unstartable. That is equivalent, not a stand-in: '
      + 'wslExecutableCandidates() and listDistros() read no platform flag at all, so "not win32" and '
      + '"wsl.exe cannot start" reach the same code path.')
  }
} finally {
  if (server !== undefined) server.close()
  rmSync(home, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
}

console.log(failures === 0
  ? `${NAME} PASSED${skips > 0 ? ` (${skips} skipped — a skip is not a pass)` : ''}`
  : `${NAME} FAILED (${failures} failing)`)
process.exit(failures === 0 ? 0 : 1)
