// #150 On 9P, fs.watch answers EISDIR. Poll file metadata or direct entry names.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { directorySignature, fileSignature, pollWatch, type Signature } from '../src/shared/poll-watch.ts'
import { scratch } from './support/scratch.ts'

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
