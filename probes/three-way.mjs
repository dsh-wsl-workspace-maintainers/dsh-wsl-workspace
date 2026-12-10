/**
 * The six high-risk 3-way combinations, once each.
 *
 * Pairwise (§pairwise) covers two dimensions; these are the triples where the failure needs all
 * three at once: timeout×cancel×reuse, stdin×encoding×chunking, concurrency×permission×cleanup,
 * pty×stdin×cancel, path×env×child-lookup, encoding×output-chunking.
 *
 * Usage: node probes/three-way.mjs [distro]
 */
import { spawn } from 'node:child_process'

const DISTRO = process.argv[2] ?? 'Ubuntu'
const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function runWsl(args, { input, env, timeoutMs = 20_000 } = {}) {
  return new Promise(resolve => {
    const child = spawn('wsl.exe', ['-d', DISTRO, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
      windowsHide: true,
    })
    const out = []
    const err = []
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch { /* gone */ } }, timeoutMs)
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, timedOut, out: Buffer.concat(out), err: Buffer.concat(err).toString() })
    })
    child.on('error', error => { clearTimeout(timer); resolve({ code: null, signal: null, timedOut, out: Buffer.alloc(0), err: String(error) }) })
    if (input !== undefined) {
      const chunks = Array.isArray(input) ? input : [input]
      void (async () => {
        for (const chunk of chunks) { child.stdin.write(chunk); await sleep(30) }
        child.stdin.end()
      })()
    } else child.stdin.end()
  })
}

const wsl = args => runWsl(['-e', 'bash', '-c', ...args])

// ---- 1. timeout × cancel × reuse: the deadline fires first, a late abort must not relabel it.
{
  const { WslBashSession } = await import('../src/host/wsl-bash-session.ts')
  const host = {
    subprocess: {
      spawn({ argv, cwd, env, stdio }) {
        const modeOf = entry => (typeof entry === 'object' && entry !== null ? 'pipe' : (entry ?? 'ignore'))
        const modes = [modeOf(stdio?.stdin), modeOf(stdio?.stdout), modeOf(stdio?.stderr)]
        const child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true, stdio: modes })
        return {
          stdin: modes[0] === 'pipe' ? { write: text => child.stdin.write(text), end: () => child.stdin.end() } : undefined,
          stdout: modes[1] === 'pipe' ? child.stdout : undefined,
          stderr: modes[2] === 'pipe' ? child.stderr : undefined,
          done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
          terminate: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
          kill: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
        }
      },
    },
  }
  const spec = {
    argv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '--norc', '-i'],
    cwd: process.env.SystemRoot ?? process.cwd(),
    env: { ...process.env },
    graceMs: 2_000,
    bootTimeoutMs: 30_000,
    maxOutputBytes: 64_000,
    sessionToken: 'probe-3way-timeout',
    reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
    witnessArgv: [],
  }
  const session = new WslBashSession(host, spec)
  await session.start()
  const controller = new AbortController()
  const pending = session.run('sleep 5; echo late', 300, controller.signal).catch(error => ({ error: String(error.message).slice(0, 60) }))
  await sleep(500)
  controller.abort(new Error('late cancel after timeout'))
  const first = await pending
  const after = await session.run('echo after-3way', 15_000)
  await session.dispose()
  say('timeout-cancel-reuse', {
    timedOut: first.timedOut ?? null,
    aborted: first.aborted ?? null,
    both: first.timedOut === true && first.aborted === true,
    after: String(after.stdout ?? '').trim(),
    afterCode: after.exitCode ?? null,
  })
}

// ---- 2. stdin × encoding × chunking: a UTF-8 CJK char split across two writes, plus NUL.
{
  const payload = Buffer.from('开头\u0000中\n', 'utf8')
  const split = payload.indexOf(Buffer.from('中', 'utf8')) + 1 // inside the 3-byte character
  const chunks = [payload.subarray(0, split), payload.subarray(split)]
  const result = await runWsl(['-e', 'bash', '-c', 'cat > /tmp/dsh3w-stdin.bin; wc -c < /tmp/dsh3w-stdin.bin; od -An -tx1 /tmp/dsh3w-stdin.bin | tr -d " \\n" | head -c 60; rm -f /tmp/dsh3w-stdin.bin'], { input: chunks })
  const output = result.out.toString().trim().split('\n')
  say('stdin-encoding-chunk', {
    code: result.code,
    bytes: output[0] ?? null,
    expectedBytes: payload.length,
    hex: output[1] ?? null,
    nulPresent: (output[1] ?? '').includes('00'),
    complete: (output[0] ?? '') === String(payload.length),
  })
}

// ---- 3. concurrency × permission × cleanup: root can read, default user cannot, concurrently.
{
  await runWsl(['-u', 'root', '-e', 'bash', '-c', 'printf secret > /tmp/dsh3w-perm; chmod 600 /tmp/dsh3w-perm'])
  const stagedBefore = (await wsl(["ls -1 /tmp | grep -c '^dsh-stdin-' || true"])).out.toString().trim()
  const [asRoot, asUser] = await Promise.all([
    runWsl(['-u', 'root', '-e', 'bash', '-c', 'cat /tmp/dsh3w-perm']),
    runWsl(['-e', 'bash', '-c', 'cat /tmp/dsh3w-perm']),
  ])
  await runWsl(['-u', 'root', '-e', 'bash', '-c', 'rm -f /tmp/dsh3w-perm'])
  const stagedAfter = (await wsl(["ls -1 /tmp | grep -c '^dsh-stdin-' || true"])).out.toString().trim()
  say('concurrency-permission-cleanup', {
    rootCode: asRoot.code,
    rootOut: asRoot.out.toString().trim(),
    userCode: asUser.code,
    userDenied: /Permission denied/i.test(asUser.err),
    stagedBefore,
    stagedAfter,
    noNewStaged: stagedBefore === stagedAfter,
  })
}

// ---- 4. pty × stdin × cancel: the product's own `script` wrapper, cancelled through the session.
{
  const { WslBashSession } = await import('../src/host/wsl-bash-session.ts')
  const host = {
    subprocess: {
      spawn({ argv, cwd, env, stdio }) {
        const modeOf = entry => (typeof entry === 'object' && entry !== null ? 'pipe' : (entry ?? 'ignore'))
        const modes = [modeOf(stdio?.stdin), modeOf(stdio?.stdout), modeOf(stdio?.stderr)]
        const child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true, stdio: modes })
        return {
          stdin: modes[0] === 'pipe' ? { write: text => child.stdin.write(text), end: () => child.stdin.end() } : undefined,
          stdout: modes[1] === 'pipe' ? child.stdout : undefined,
          stderr: modes[2] === 'pipe' ? child.stderr : undefined,
          done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
          terminate: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
          kill: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
        }
      },
    },
  }
  const spec = {
    argv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '--norc', '-i'],
    cwd: process.env.SystemRoot ?? process.cwd(),
    // The production `bash` tool puts this token in the shell's env; the reaper matches it. Without
    // it the session cannot see its own `script` child at cleanup time.
    env: { ...process.env, DSH_WSL_SESSION: 'probe-3way-pty', WSLENV: 'DSH_WSL_SESSION' },
    graceMs: 2_000,
    bootTimeoutMs: 30_000,
    maxOutputBytes: 64_000,
    sessionToken: 'probe-3way-pty',
    reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
    witnessArgv: [],
  }
  const session = new WslBashSession(host, spec)
  await session.start()
  const controller = new AbortController()
  const pending = session
    .run(`script -qec 'sleep 20 # dsh3w-pty-token' /dev/null`, 30_000, controller.signal, false, 'x')
    .catch(error => ({ error: String(error.message).slice(0, 60) }))
  await sleep(500)
  controller.abort(new Error('cancel pty frame'))
  const cancelled = await pending
  await session.dispose()
  await sleep(800)
  // `[d]` keeps pgrep's own command line (which contains the token) out of the count.
  const survivors = (await wsl([`pgrep -f '[d]sh3w-pty-token' | wc -l`])).out.toString().trim()
  say('pty-stdin-cancel', {
    cancelled: cancelled.aborted === true,
    survivors,
    cleaned: survivors === '0',
  })
}

// ---- 4b. dispose × detached child: a `setsid` command outlives the shell, so dispose must reap it.
{
  const { WslBashSession } = await import('../src/host/wsl-bash-session.ts')
  const token = 'probe-3way-dispose'
  const host = {
    subprocess: {
      spawn({ argv, cwd, env, stdio }) {
        const modeOf = entry => (typeof entry === 'object' && entry !== null ? 'pipe' : (entry ?? 'ignore'))
        const modes = [modeOf(stdio?.stdin), modeOf(stdio?.stdout), modeOf(stdio?.stderr)]
        const child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true, stdio: modes })
        return {
          stdin: modes[0] === 'pipe' ? { write: text => child.stdin.write(text), end: () => child.stdin.end() } : undefined,
          stdout: modes[1] === 'pipe' ? child.stdout : undefined,
          stderr: modes[2] === 'pipe' ? child.stderr : undefined,
          done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
          terminate: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
          kill: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
        }
      },
    },
  }
  const spec = {
    argv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '--norc', '-i'],
    cwd: process.env.SystemRoot ?? process.cwd(),
    env: { ...process.env, DSH_WSL_SESSION: token, WSLENV: 'DSH_WSL_SESSION' },
    graceMs: 2_000,
    bootTimeoutMs: 30_000,
    maxOutputBytes: 64_000,
    sessionToken: token,
    reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
    witnessArgv: [],
  }
  const session = new WslBashSession(host, spec)
  await session.start()
  const spawned = await session.run("setsid bash -c 'sleep 20 # dsh3w-dispose-token' >/dev/null 2>&1 & echo spawned", 15_000)
  await session.dispose()
  await sleep(800)
  const survivors = (await wsl(["pgrep -f '[d]sh3w-dispose-token' | wc -l"])).out.toString().trim()
  say('dispose-detached-child', {
    spawned: String(spawned.stdout ?? '').trim() === 'spawned',
    survivors,
    cleaned: survivors === '0',
  })
}

// ---- 5. path × env × child lookup: cwd in the distro, one named env var, empty PATH.
{
  // Keep the Windows PATH so `spawn('wsl.exe')` can resolve; clear PATH *inside* the distribution.
  const result = await runWsl(['--cd', '/tmp', '-e', '/bin/bash', '-c', 'export PATH=""; printf "%s|" "$FOO"; pwd; command -v bash || echo no-bash-on-path'], {
    env: { FOO: 'bar', WSLENV: 'FOO' },
  })
  const text = result.out.toString().trim().split('\n')
  say('path-env-child', {
    code: result.code,
    line: text[0] ?? null,
    envVisible: (text[0] ?? '').startsWith('bar|'),
    cwd: text[0]?.includes('/tmp') === true,
    lookupEmpty: /no-bash-on-path/.test(result.out.toString()),
  })
}

// ---- 6. encoding × output chunking: one CJK character split across two writes on stdout.
{
  const { WslBashSession } = await import('../src/host/wsl-bash-session.ts')
  const host = {
    subprocess: {
      spawn({ argv, cwd, env, stdio }) {
        const modeOf = entry => (typeof entry === 'object' && entry !== null ? 'pipe' : (entry ?? 'ignore'))
        const modes = [modeOf(stdio?.stdin), modeOf(stdio?.stdout), modeOf(stdio?.stderr)]
        const child = spawn(argv[0], argv.slice(1), { cwd, env, windowsHide: true, stdio: modes })
        return {
          stdin: modes[0] === 'pipe' ? { write: text => child.stdin.write(text), end: () => child.stdin.end() } : undefined,
          stdout: modes[1] === 'pipe' ? child.stdout : undefined,
          stderr: modes[2] === 'pipe' ? child.stderr : undefined,
          done: new Promise(resolve => child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))),
          terminate: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
          kill: () => { try { child.kill('SIGKILL') } catch { /* gone */ } },
        }
      },
    },
  }
  const spec = {
    argv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '--norc', '-i'],
    cwd: process.env.SystemRoot ?? process.cwd(),
    env: { ...process.env },
    graceMs: 2_000,
    bootTimeoutMs: 30_000,
    maxOutputBytes: 64_000,
    sessionToken: 'probe-3way-chunk',
    reaperArgv: ['wsl.exe', '-d', DISTRO, '-e', 'bash', '-c'],
    witnessArgv: [],
  }
  const session = new WslBashSession(host, spec)
  await session.start()
  // Bytes for "中好" split after the first byte of "中": one character spans two writes.
  const result = await session.run("printf '\\344\\270'; sleep 0.05; printf '\\255\\345\\245\\275'", 15_000)
  await session.dispose()
  say('encoding-output-chunk', { stdout: String(result.stdout ?? ''), matches: String(result.stdout ?? '').trim() === '中好', status: result.exitCode ?? null })
}