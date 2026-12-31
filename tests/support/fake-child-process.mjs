// --import this file with DSH_FAKE_CHILD_PROCESS pointing at a JSON script.
// A plain import only observes calls. The unarmed run must stay a real control.
// Example: { "calls": [{ "match": { "file": "wsl.exe", "argsContains": ["-l"] },
//   "code": 0, "stdout": { "utf16le": "Ubuntu\n" } }], "default": "error" }
import childProcess from 'node:child_process'
import { readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const scriptPath = process.env.DSH_FAKE_CHILD_PROCESS
const script = scriptPath ? JSON.parse(readFileSync(scriptPath, 'utf8')) : {}
const originalExecFile = childProcess.execFile
const calls = []
export const fakeCalls = () => calls
export const fakeArmed = () => calls.length > 0

// Exact bytes for registry data or arbitrary binary output. A text caller
// sees the UTF-8 interpretation of those bytes, even if that is mojibake.
function encode(payload, options) {
  const buffer = options?.encoding === 'buffer'
  for (const format of ['utf16le', 'base64']) {
    if (payload?.[format] === undefined) continue
    const bytes = Buffer.from(payload[format], format)
    return buffer ? bytes : bytes.toString('utf8')
  }
  const text = typeof payload === 'string' ? payload : payload?.text ?? ''
  return buffer ? Buffer.from(text, options?.encodingOf ?? 'utf8') : text
}

function record(file, args, options, sync = false) {
  const entry = script.calls?.find(({ match }) =>
    (match?.file === undefined || match.file === file) && (match?.argsContains ?? []).every(arg => args.includes(arg)))
  calls.push({ file, args, options, ...(sync && { sync }), matched: entry !== undefined })
  return entry
}

function unmatched(command) {
  const error = new Error('fake-child-process: no scripted answer for ' + command)
  error.code = 'FAKE_UNMATCHED'
  return error
}

// A signal death (code null) has no exit code. Search distinguishes it
// from both failure to start and a completed grep with no matches.
function failure(entry, file) {
  const error = new Error(entry.message ?? 'spawn ' + file + ' ENOENT')
  if (entry.code !== undefined && entry.code !== null) error.code = entry.code
  if (entry.killed === true || entry.signal !== undefined) {
    error.killed = entry.killed ?? true
    error.signal = entry.signal ?? 'SIGKILL'
  }
  return error
}

function fakeExecFile(file, args, options, callback) {
  if (typeof args === 'function') return fakeExecFile(file, [], undefined, args)
  if (typeof options === 'function') return fakeExecFile(file, args, undefined, options)
  const argv = Array.isArray(args) ? args : args === undefined ? [] : [args]
  const entry = record(file, argv, options)
  if (entry ? entry.passthrough === true : script.default === 'passthrough') {
    return originalExecFile.call(childProcess, file, argv, options ?? {}, callback)
  }
  if (!entry) {
    callback(unmatched(file + ' ' + argv.join(' ')), '', '')
    return
  }
  const stdout = encode(entry.stdout, options)
  const stderr = encode(entry.stderr, options)
  let error = null
  if (entry.abortIfSignalled && options?.signal?.aborted) {
    // Node 24 reports a pre-aborted call without killed or signal flags.
    error = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
  } else if (entry.error === true || entry.error === undefined && entry.code !== 0
    || typeof entry.error === 'number' && entry.error !== 0) {
    error = failure(entry, file)
    if (typeof entry.error === 'number') error.code = entry.error
  }
  callback(error, stdout, stderr)
}

function fakeExecFileSync(file, args, options) {
  const entry = record(file, args ?? [], options, true)
  // The registry reader must never fall through to a live sync spawn.
  if (!entry) throw unmatched('execFileSync(' + file + ')')
  const stdout = encode(entry.stdout, options)
  if (entry.code === undefined || entry.code === 0) return stdout
  throw Object.assign(failure(entry, file), { stdout, stderr: encode(entry.stderr, options) })
}

export function installFakeChildProcess() {
  childProcess.execFile = fakeExecFile
  childProcess.execFileSync = fakeExecFileSync
  syncBuiltinESMExports()
  return true
}

if (scriptPath) installFakeChildProcess()

if (process.env.DSH_FAKE_CHILD_PROCESS_REPORT === '1') {
  process.on('exit', () => process._rawDebug('fake-child-process calls: ' + JSON.stringify(calls)))
}
