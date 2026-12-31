// Exercise the packaged Bash registration and wire protocol. The observable
// effect is independent of the session's own exit status and retry notes.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/wsl-bash-tool.js'
import { RECORD_TAG, STATE_TAG } from '../src/host/wsl-bash-protocol.ts'

for (const phase of ['bootstrap', 'after effect', 'after completion']) {
  test('one Bash request, disconnect at phase ' + phase + ', then a fresh command', async t => {
    const home = mkdtempSync(join(tmpdir(), 'bash-delivery-'))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const ledger = join(home, 'effects')
    writeFileSync(ledger, '')
    let launches = 0
    function spawn({ stdio }) {
      if (stdio.stdin !== 'pipe') return { done: Promise.resolve({ exitCode: 0 }), terminate() {} }
      const first = ++launches === 1
      const stdout = new EventEmitter()
      const stderr = new EventEmitter()
      const { promise: done, resolve } = Promise.withResolvers()
      let closed = false
      const exit = exitCode => { closed = true; resolve({ exitCode }) }
      function write(frame) {
        if (closed) throw new Error('write to a dead shell')
        const nonce = /'([^']+)' "\$__dsh_status"/.exec(frame)[1]
        const payload = /eval "\$\(printf %s '([^']+)' \| base64 -d\)"/.exec(frame)[1]
        const command = Buffer.from(payload, 'base64').toString()
        setImmediate(() => {
          if (first && phase === 'bootstrap') return exit(17)
          if (command === 'append' || command === 'next') {
            appendFileSync(ledger, command + '\n')
            stdout.emit('data', Buffer.from(command + ' written\n'))
          }
          if (first && command === 'append' && phase === 'after effect') return exit(17)
          const status = command === 'append' ? 4 : 0
          const state = Buffer.from('#dsh-section pwd\nPWD=/tmp\n#dsh-section functions-count\n0\n').toString('base64')
          stderr.emit('data', Buffer.from([0]))
          stdout.emit('data', Buffer.from(['', RECORD_TAG, nonce, status, '', STATE_TAG, nonce, state, ''].join('\0')))
          if (first && command === 'append') setImmediate(() => exit(17))
        })
      }
      return { stdout, stderr, stdin: { write }, done, terminate: () => exit(null) }
    }
    let bash
    const services = { subprocess: { spawn }, tools: { register(tool) { bash = tool } } }
    apply({ get: key => services[key] })
    const agent = { id: 'ledger', session: { header: { cwd: '//wsl.localhost/Fixture/tmp' } },
      ctx: { effect: setup => t.after(setup()) } }
    const run = command => bash.execute({ command, description: 'delivery', tty: false, timeoutMs: 1500 }, { agent })
    if (phase === 'bootstrap') {
      await assert.rejects(run('append'), /bootstrap/)
      assert.equal(readFileSync(ledger, 'utf8'), '')
    } else {
      const result = await run('append')
      assert.equal(readFileSync(ledger, 'utf8'), 'append\n')
      assert.match(result.stdout.text, /append written/)
      assert.equal(result.exitCode, phase === 'after effect' ? 17 : 4)
      assert.doesNotMatch(result.notes.join(' '), /run once more|done twice/)
      if (phase === 'after effect') assert.match(result.notes.join(' '), /not retried|not replayed|not re-run|unknown|uncertain/i)
    }
    await new Promise(resolve => setImmediate(resolve))
    const next = await run('next')
    assert.equal(next.exitCode, 0)
    assert.match(next.stdout.text, /next written/)
    assert.equal(readFileSync(ledger, 'utf8'), phase === 'bootstrap' ? 'next\n' : 'append\nnext\n')
    assert.equal(launches, 2)
  })
}
