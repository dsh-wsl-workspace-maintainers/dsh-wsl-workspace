import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { test } from 'node:test'
import yaml from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import { transformPresetForWsl } from '../src/host/variants.ts'

for (const isolated of [false, true]) {
  test('generated Bash row reaches one launcher with subprocess isolation ' + isolated, async t => {
    const rendered = transformPresetForWsl('- id: tool-bash\n  name: "@deepseek-ai/dsh-tool-bash"\n',
      '../lib/shell.js', '../lib/fs.js', {
        mode: 'session', relayPath: '../lib/wsl-relay.js', nodePath: 'node', sandboxPath: '../lib/wsl-sandbox.js',
        bashPath: '../lib/wsl-bash-tool.js', terminalTool: '../lib/wsl-terminal-tool.js',
      }, undefined, undefined, undefined, isolated ? { subprocessPath: '../lib/wsl-subprocess.js' } : {})
    const world = yaml.load(rendered).find(row => row.id === 'wsl-world')
    const provider = world.config.find(row => row.id === 'subprocess-wsl')
    const bash = world.config.find(row => row.id === 'bash-wsl')
    assert.equal(Boolean(world.isolate.subprocess), isolated)
    assert.equal(Boolean(provider), isolated)
    const launches = []
    const terminals = []
    const stop = argv => { launches.push(argv); throw new Error('intercepted before launch') }
    const host = {
      spawn: spec => stop(spec.argv),
      spawnTerminal: spec => { terminals.push(spec); return { id: 'host-terminal' } },
    }
    const tools = new Map()
    const root = new Context()
    root.provide('subprocess', host)
    root.provide('tools', { register: tool => { tools.set(tool.name, tool) } })
    const scope = isolated ? root.isolate('subprocess') : root
    if (provider) {
      const { default: Runtime } = await import(provider.name)
      const runtime = new Runtime(scope, { ...provider.config, distro: 'WrongDefault' })
      assert.equal(scope.get('subprocess').wslSubprocess, true)
      const terminal = { argv: ['bash'], cwd: '/tmp' }
      assert.equal((await runtime.spawnTerminal(terminal)).id, 'host-terminal')
      assert.deepEqual(terminals, [terminal])
      await assert.rejects(new Runtime(new Context()).spawnTerminal(terminal), /no host/)
    }
    const { apply } = await import(bash.name)
    apply(scope, bash.config)
    assert.ok(tools.has('bash'))
    const stub = t.mock.method(cp, 'spawn', (file, args) => stop([file, ...args]))
    syncBuiltinESMExports()
    t.after(() => { stub.mock.restore(); syncBuiltinESMExports() })
    const agent = { id: 'composition', session: { header: { cwd: '//wsl.localhost/Requested/tmp/fixture' } } }
    await assert.rejects(tools.get('bash').execute({ command: 'pwd', description: 'check', tty: false }, { agent }),
      /intercepted before launch/)
    assert.equal(launches.length, 1)
    const [argv] = launches
    assert.equal(argv.filter(value => value === 'wsl.exe').length, 1)
    assert.deepEqual(argv.slice(0, 3), ['wsl.exe', '-d', 'Requested'])
    assert.equal(argv[argv.indexOf('--cd') + 1], '/tmp/fixture')
    assert.deepEqual(argv.slice(-3), ['bash', '--norc', '-i'])
  })
}
