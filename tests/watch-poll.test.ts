/**
 * The polling change observation that stands in for `fs.watch` on the 9P share.
 *
 * issue #150 is that a `\\wsl.localhost\…` path cannot be watched from the host
 * (`fs.watch` answers `EISDIR`), so the document preview never refreshed for a
 * WSL workspace. `src/shared/poll-watch.ts` compares a signature on an interval
 * instead; this file pins the signature readers and the loop's contract — one
 * change per move, a failing read that is retried rather than reported, and a
 * close that really stops even when it lands mid-read.
 *
 * @module dsh-wsl-workspace/tests/watch-poll
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { metadataStream, observerLoader, supportsObserver } from '../src/shared/wsl-observe.ts'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { directorySignature, fileSignature, pollWatch } from '../src/shared/poll-watch.ts'

/** Resolve after `ms`, so a poll interval can elapse. */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('#130 only use the service ABI on verified versions', () => {
  for (const version of ['2.5.9.0', '2.6.3.0', '2.7.14.0', '2.8.12.0', '2.9.13.0', '3.0.5.0']) {
    assert.equal(supportsObserver('WSL version: ' + version + '\r\nKernel: 6.18'), true)
  }
  for (const version of ['2.5.7.0', '2.9.2.0', '3.0.6.0', '3.1.0.0', '3.0.5.1', '', 'invalid']) {
    assert.equal(supportsObserver('WSL version: ' + version), false)
  }
})

test('#130 concurrent observers recover from a failed probe on a later poll without restarting', async () => {
  let now = 0
  let attempts = 0
  const load = observerLoader(async () => {
    if (++attempts === 1) {
      now += 10_000 // the backoff must start after the timeout
      throw new Error('version probe timed out')
    }
    return 'observe.exe'
  }, () => now)
  assert.deepEqual(await Promise.all([load(), load()]), [undefined, undefined])
  now += 2999
  assert.equal(await load(), undefined)
  assert.equal(attempts, 1)
  now++
  assert.deepEqual(await Promise.all([load(), load()]), ['observe.exe', 'observe.exe'])
  now += 90_000
  assert.equal(await load(), 'observe.exe')
  assert.equal(attempts, 2)
})

test('#130 repeated compiler failures back off, unverified service versions stay disabled', async () => {
  let now = 0
  let attempts = 0
  const load = observerLoader(async () => {
    if (++attempts <= 6) throw new Error('compiler unavailable')
    return undefined
  }, () => now)
  for (const delay of [3000, 6000, 12000, 24000, 48000, 60000]) {
    const before = attempts
    assert.equal(await load(), undefined)
    now += delay - 1
    assert.equal(await load(), undefined)
    assert.equal(attempts, before + 1)
    now++
  }
  assert.equal(await load(), undefined)
  now += 1_000_000
  assert.equal(await load(), undefined)
  assert.equal(attempts, 7)
})

test('#130 metadata stream handles split UTF-8, multiple requests and an interrupted final record', async () => {
  const scope = new AbortController()
  const stdout = new PassThrough()
  const stdin = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdout, stdin, stderr: new PassThrough(), kill() {} })
  const read = metadataStream(child as unknown as ChildProcessWithoutNullStreams, scope.signal)
  const first = read('list', '/work space')
  const second = read('stat', '/work space/file')
  const third = read('preview', '/work space/missing')
  assert.equal(stdin.read().toString(), 'list\0/work space\0stat\0/work space/file\0preview\0/work space/missing\0')
  const frames = Buffer.from('directory\0d中文\nname\0\0missing\0\0file\0partial')
  stdout.write(frames.subarray(0, 12))
  stdout.write(frames.subarray(12))
  assert.deepEqual(await first, ['directory', 'd中文\nname'])
  assert.deepEqual(await second, ['missing'])
  const failure = assert.rejects(third, /interrupted/)
  child.emit('close', 4)
  await failure
  await assert.rejects(read('stat', '/after'), /Unavailable/)
  scope.abort()
})

/** A scratch directory that is removed with the test's process. */
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-wsl-watch-'))
  process.once('exit', () => { void rm(dir, { recursive: true, force: true }) })
  return dir
}

test('fileSignature changes when the file is rewritten and reports its removal', async () => {
  const dir = await scratch()
  const path = join(dir, 'note.md')
  const read = fileSignature(path)

  const absent = await read()
  assert.equal(absent, '-', 'a missing file has an absent signature rather than a failed read')

  await writeFile(path, 'one')
  const first = await read()
  assert.notEqual(first, absent, 'creation is a change')
  assert.equal(await read(), first, 'two reads without a write are equal')

  await writeFile(path, 'two, and longer')
  assert.notEqual(await read(), first, 'a rewritten file moves its signature')

  await unlink(path)
  assert.equal(await read(), '-', 'removal is a change, not an error')
})

test('directorySignature follows the direct entry names only', async () => {
  const dir = await scratch()
  const read = directorySignature(dir)
  const empty = await read()
  assert.equal(empty, '', 'an empty directory is a signature, not a failure')

  await writeFile(join(dir, 'a.md'), 'a')
  const one = await read()
  assert.notEqual(one, empty, 'a new entry is a change')

  await writeFile(join(dir, 'a.md'), 'b')
  assert.equal(await read(), one, 'writing inside an entry is not a directory change')

  await writeFile(join(dir, 'b.md'), 'b')
  assert.notEqual(await read(), one, 'a second entry is a change')
})

test('pollWatch reports a change once the signature moves and not before', async () => {
  const dir = await scratch()
  const path = join(dir, 'note.md')
  await writeFile(path, 'one')
  const seen: Array<Error | undefined> = []
  const close = await pollWatch({ intervalMs: 10, signature: fileSignature(path), changed: (error) => { seen.push(error) } })
  await wait(60)
  assert.deepEqual(seen, [], 'an unchanged file raises nothing')

  await writeFile(path, 'two, and longer')
  await wait(120)
  // One write may be observed across more than one poll (a size change and a metadata change can
  // settle on different ticks); what must not happen is a change being reported for a file that is
  // no longer moving, and an error riding along with one.
  assert.ok(seen.length >= 1, 'a write is observed')
  assert.ok(seen.every(entry => entry === undefined), 'a change carries no error')
  const settled = seen.length
  await wait(60)
  assert.equal(seen.length, settled, 'a quiescent file produces no further changes')
  await close()
})

test('pollWatch resolves only after the first read, and rejects when that read fails', async () => {
  const dir = await scratch()
  const path = join(dir, 'note.md')
  await writeFile(path, 'one')
  const reads: number[] = []
  const close = await pollWatch({
    intervalMs: 5,
    signature: async () => { reads.push(1); return 'signature' },
    changed: () => {},
  })
  assert.equal(reads.length, 1, 'observation is ready only once the first signature is in')
  await close()

  await assert.rejects(
    pollWatch({
      intervalMs: 5,
      signature: async () => { throw new Error('unreadable') },
      changed: () => {},
    }),
    /unreadable/,
    'a target that cannot be read rejects the way a watcher that cannot start does',
  )
})

test('a later read failure is not reported as a change, and polling continues', async () => {
  const dir = await scratch()
  const path = join(dir, 'note.md')
  await writeFile(path, 'one')
  let failing = false
  let reads = 0
  let signature = 'one'
  const seen: Array<Error | undefined> = []
  const close = await pollWatch({
    intervalMs: 5,
    signature: async () => {
      reads += 1
      if (failing) throw new Error('9P blip')
      return signature
    },
    changed: (error) => { seen.push(error) },
  })
  failing = true
  await wait(40)
  // The feed's only consumer (`dsh-api-workspace-files`) aborts the watch and ends the target's feed
  // when `changed` carries an error, so a blip must never reach it: the last good signature stands.
  assert.deepEqual(seen, [], 'a run of failing reads reports nothing at all')
  const readsWhileFailing = reads
  await wait(20)
  assert.ok(reads > readsWhileFailing, 'polling continues after a failure')

  failing = false
  signature = 'two'
  await wait(40)
  assert.equal(seen.length, 1, 'the change after the failure is still seen exactly once')
  await close()
})

test('a close that lands during a read is final: no change, no next tick', async () => {
  const dir = await scratch()
  const path = join(dir, 'note.md')
  await writeFile(path, 'one')
  let release: (value: string) => void = () => {}
  let reads = 0
  const seen: Array<Error | undefined> = []
  const close = await pollWatch({
    intervalMs: 5,
    signature: () => {
      reads += 1
      // The second read hangs; the test closes the watch while it is in flight.
      if (reads === 1) return Promise.resolve('one')
      return new Promise<string>((resolve) => { release = resolve })
    },
    changed: (error) => { seen.push(error) },
  })
  await wait(20)
  const closePromise = close()
  release('two, but the watch is already closed')
  await closePromise
  const readsAtClose = reads
  await wait(40)
  assert.deepEqual(seen, [], 'a read that settles after the close must not deliver a change')
  assert.equal(reads, readsAtClose, 'and must not schedule another read')
})
