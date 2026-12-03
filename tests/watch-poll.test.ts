/**
 * The polling change observation that stands in for `fs.watch` on the 9P share.
 *
 * issue #150 is that a `\\wsl.localhost\…` path cannot be watched from the host
 * (`fs.watch` answers `EISDIR`), so the document preview never refreshed for a
 * WSL workspace. `src/shared/poll-watch.ts` compares a signature on an interval
 * instead; this file pins the signature readers and the loop's contract — one
 * change per move, one report per failing run, and a close that really stops.
 *
 * @module dsh-wsl-workspace/tests/watch-poll
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { directorySignature, fileSignature, pollWatch } from '../src/shared/poll-watch.ts'

/** Resolve after `ms`, so a poll interval can elapse. */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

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
  const close = await pollWatch({ intervalMs: 5, signature: fileSignature(path), changed: (error) => { seen.push(error) } })
  await wait(30)
  assert.deepEqual(seen, [], 'an unchanged file raises nothing')

  await writeFile(path, 'two, and longer')
  await wait(40)
  assert.equal(seen.length, 1, 'one write is one change')
  assert.equal(seen[0], undefined, 'a change carries no error')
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

test('a later read failure is reported once and polling continues', async () => {
  const dir = await scratch()
  const path = join(dir, 'note.md')
  await writeFile(path, 'one')
  let failing = false
  let reads = 0
  const seen: Array<Error | undefined> = []
  const close = await pollWatch({
    intervalMs: 5,
    signature: async () => {
      reads += 1
      if (failing) throw new Error('9P blip')
      return 'one'
    },
    changed: (error) => { seen.push(error) },
  })
  failing = true
  await wait(40)
  assert.equal(seen.length, 1, 'a run of failing reads reports once, not once per tick')
  assert.match(String(seen[0]?.message), /9P blip/)
  const readsWhileFailing = reads
  await wait(20)
  assert.ok(reads > readsWhileFailing, 'polling continues after a failure')
  await close()
})

test('close stops polling', async () => {
  const dir = await scratch()
  const path = join(dir, 'note.md')
  await writeFile(path, 'one')
  let reads = 0
  const close = await pollWatch({
    intervalMs: 5,
    signature: async () => { reads += 1; return 'same' },
    changed: () => {},
  })
  await close()
  const stopped = reads
  await wait(40)
  assert.equal(reads, stopped, 'no read happens after the close')
})
