// A fake wsl.exe at the subprocess boundary. Real frames in, raw records out.
// Keep the payload anchored on eval because stdin uses an earlier base64 printf.
import { EventEmitter } from 'node:events'
import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { TestContext } from 'node:test'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { BOOTSTRAP_COMMAND, RECORD_TAG, STATE_TAG } from '../../src/host/wsl-bash-protocol.ts'
import { WslBashSession, type WslBashSessionSpec } from '../../src/host/wsl-bash-session.ts'

interface Answer {
  stdout?: string
  stderr?: string
  status?: number
  silent?: boolean
  exit?: number
  gate?: Promise<void>
  late?: { stdout: string, stderr: string, before: () => void }
}
export type Script = (command: string) => Answer
type Helper = (body: string, env: Record<string, string>, events: string[]) => { done: Promise<unknown>, stdout?: EventEmitter }
const state = Buffer.from('#dsh-section pwd\nPWD=/tmp/ws\n#dsh-section pid\nPID=4242\n#dsh-section functions-count\n0\n').toString('base64')

export function fakeHost(script: Script, helper?: Helper) {
  const events: string[] = []
  const shells: ReturnType<typeof launch>[] = []
  function launch() {
    const stdout = new EventEmitter(), stderr = new EventEmitter()
    const frames: string[] = [], commands: string[] = []
    const exit = Promise.withResolvers<{ exitCode: number | null }>()
    const send = (text: string) => stdout.emit('data', Buffer.from(text))
    const warn = (text: string) => stderr.emit('data', Buffer.from(text))
    async function answer(frame: string) {
      frames.push(frame)
      const payload = /eval "\$\(printf %s '([A-Za-z0-9+/=]+)' \| base64 -d\)"/.exec(frame)?.[1]
      const nonce = /'([^']+)' "\$__dsh_status"/.exec(frame)?.[1] ?? ''
      const command = Buffer.from(payload ?? '', 'base64').toString()
      commands.push(command)
      const reply = script(command)
      await reply.gate
      await delay(1)
      if (reply.silent) return
      if (reply.exit !== undefined) {
        send(reply.stdout ?? '')
        return exit.resolve({ exitCode: reply.exit })
      }
      warn(`\r${frame.slice(-70).trimEnd()}\n`)
      if (reply.stderr !== undefined) warn(reply.stderr)
      if (!reply.late) warn('\0')
      if (reply.stdout !== undefined) send(reply.stdout)
      send(`\0${RECORD_TAG}\0${nonce}\0${reply.status ?? 0}\0`)
      // Give the reader a turn to enter settleStderr with the completion already visible.
      if (reply.late) {
        await setImmediate()
        reply.late.before()
        send(reply.late.stdout)
        warn(reply.late.stderr + '\0')
      }
      await delay(3)
      send(`\0${STATE_TAG}\0${nonce}\0${state}\0`)
    }
    events.push('spawn-launcher')
    return {
      stdout, stderr, frames, commands, terminated: false, done: exit.promise,
      stdin: { write: (frame: string) => { void answer(frame) } },
      terminate() {
        events.push('terminate-launcher')
        this.terminated = true
        exit.resolve({ exitCode: null })
      },
    }
  }
  function spawn(request: unknown): SubprocessHandle {
    const { argv, env } = request as { argv: string[], env: Record<string, string> }
    if (helper && (argv[0] === 'reaper' || argv[0] === 'watchdog')) {
      return helper(argv.at(-1) ?? '', env, events) as SubprocessHandle
    }
    const shell = launch()
    shells.push(shell)
    return shell as unknown as SubprocessHandle
  }
  return { host: { subprocess: { spawn } }, shells, events }
}

// Disable helpers unless the test supplies one. Dispose on assertion failure too.
export async function start(t: TestContext, script: Script = () => ({}), helper?: Helper,
  overrides: Partial<WslBashSessionSpec> = {}) {
  const fixture = fakeHost(command => command === BOOTSTRAP_COMMAND ? {} : script(command), helper)
  const session = new WslBashSession(fixture.host, {
    argv: ['wsl.exe', '-d', 'Ubuntu'], cwd: 'C:\\tmp', env: {}, graceMs: 50, bootTimeoutMs: 2_000,
    maxOutputBytes: 1024 * 1024, sessionToken: 'offline-test', reaperArgv: helper ? ['reaper'] : [],
    witnessArgv: [], ...overrides,
  })
  t.after(() => session.dispose())
  await session.start()
  return { ...fixture, session }
}
