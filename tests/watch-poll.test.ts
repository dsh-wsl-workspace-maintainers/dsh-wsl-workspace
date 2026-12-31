// #150 On 9P, fs.watch answers EISDIR. Poll file metadata or direct entry names.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { metadataStream, observerLoader, supportsObserver } from '../src/shared/wsl-observe.ts'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { directorySignature, fileSignature, pollWatch, type Signature } from '../src/shared/poll-watch.ts'
import { scratch } from './support/scratch.ts'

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

const folder = (t: TestContext) => scratch(t, 'dsh-wsl-watch-')
async function note(t: TestContext) {
  const path = join(folder(t), 'note.md')
  await writeFile(path, 'one')
  return path
}

async function observe(t: TestContext, signature: Signature, intervalMs = 5) {
  const seen: Array<Error | undefined> = []
  const close = await pollWatch({ intervalMs, signature, changed: error => seen.push(error) })
  t.after(close)
  return { seen, close }
}

test('fileSignature changes when the file is rewritten and reports its removal', async t => {
  const dir = folder(t)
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

test('directorySignature follows the direct entry names only', async t => {
  const dir = folder(t)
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

test('pollWatch reports a change once the signature moves and not before', async t => {
  const path = await note(t)
  const { seen } = await observe(t, fileSignature(path), 10)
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
})

test('pollWatch resolves only after the first read, and rejects when that read fails', async t => {
  await note(t)
  const reads: number[] = []
  const { close } = await observe(t, async () => {
    reads.push(1)
    return 'signature'
  })
  assert.equal(reads.length, 1, 'observation is ready only once the first signature is in')
  await close()

  await assert.rejects(
    observe(t, async () => { throw new Error('unreadable') }),
    /unreadable/,
    'a target that cannot be read rejects the way a watcher that cannot start does',
  )
})

test('a later read failure is not reported as a change, and polling continues', async t => {
  await note(t)
  let failing = false, reads = 0, signature = 'one'
  const { seen } = await observe(t, async () => {
    reads++
    if (failing) throw new Error('9P blip')
    return signature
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
})

test('a close that lands during a read is final: no change, no next tick', async t => {
  await note(t)
  let reads = 0
  const blocked = Promise.withResolvers<string>()
  const { seen, close } = await observe(t, async () => ++reads === 1 ? 'one' : blocked.promise)
  await wait(20)
  // Prove the close actually races a read even on a busy runner.
  if (reads !== 2) throw new Error('the second poll never entered its read')
  const closePromise = close()
  blocked.resolve('two, but the watch is already closed')
  await closePromise
  const readsAtClose = reads
  await wait(40)
  assert.deepEqual(seen, [], 'a read that settles after the close must not deliver a change')
  assert.equal(reads, readsAtClose, 'and must not schedule another read')
})
