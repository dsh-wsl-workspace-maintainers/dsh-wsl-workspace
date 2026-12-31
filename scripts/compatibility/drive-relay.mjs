// Pipe-driven relays use the same interpreter, separate processes and
// different feed schedules. ConPTY has its own runtime and readiness checks.
import { spawn } from 'node:child_process'
import { resolvePath } from './plane.mjs'

const relay = resolvePath('relay')

export async function driveRelay({ cwd, env, sends, endAt, timeout, onTimeout }) {
  const node = process.execPath
  const child = spawn(node, ['--experimental-strip-types', relay], { cwd, env, stdio: 'pipe' })
  let out = '', err = ''
  child.stdout.on('data', chunk => { out += chunk.toString() })
  child.stderr.on('data', chunk => { err += chunk.toString() })

  // A missing UNC cwd can make Node report ENOENT for the interpreter.
  // Attach listeners before sending anything and drain both streams on close.
  const done = Promise.withResolvers()
  child.once('error', error => done.reject(new Error(
    `spawn failed (${error.code ?? error.message}: program=${node} cwd=${cwd ?? process.cwd()})`, { cause: error })))
  child.stdin.on('error', done.reject)
  child.once('close', done.resolve)
  const timers = sends.map(([at, line]) => setTimeout(() => child.stdin.write(line + '\n'), at))
  timers.push(setTimeout(() => child.stdin.end(), endAt))
  timers.push(setTimeout(() => done.reject(new Error(onTimeout(out, err))), timeout))
  try {
    const code = await done.promise
    return { out, err, code }
  } catch (error) {
    child.kill()
    throw error
  } finally {
    timers.forEach(clearTimeout)
  }
}
