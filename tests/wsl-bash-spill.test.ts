// WSL1 lost 5,659 of 200,000 lines when 9P delivered a chunk during the
// stderr wait. Exercise the real pipe listeners and pin the settle order too.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { RECORD_TAG } from '../src/host/wsl-bash-protocol.ts'
import { splitStderrMarker } from '../src/host/wsl-bash-session.ts'
import { start } from './support/bash-session.ts'

test('a chunk that lands during the stderr wait still reaches the spill file', async t => {
  const maxOutputBytes = 1024
  const body = Array.from({ length: 2000 }, (_, i) => `${i + 1}\n`).join('')
  const cut = Buffer.byteLength(body) - maxOutputBytes * 2
  assert.ok(Buffer.byteLength(body) > maxOutputBytes * 2, 'the fixture must overflow the double window')
  assert.ok(cut > 0, 'overflow must start inside the stream')

  // Only observe the cursors. The real session must open, fill and close both files.
  let buffered = 0, written = 0
  const late = {
    stdout: '9999\n', stderr: 'last error\n',
    before() {
      buffered = session['out'].length
      written = session['outWritten']
    },
  }
  const { session } = await start(t, () => ({ stdout: body, stderr: body, late }), undefined, { maxOutputBytes })
  const run = await session.run('seq 1 2000', 5_000)
  const paths = [run.stdoutSpillPath, run.stderrSpillPath]
  t.after(() => {
    for (const file of paths) {
      if (!file) continue
      const dir = dirname(resolve(file))
      if (dirname(dir) !== resolve(tmpdir()) || !basename(dir).startsWith('dsh-subprocess-')) continue
      unlinkSync(file)
      rmdirSync(dir)
    }
  })
  assert.ok(buffered > 0, 'the window still holds the tail before the late chunk')
  assert.ok(written > 0, 'overflow must already have flushed the head')
  assert.ok(session['outWritten'] > written, 'settlement must advance the file cursor')
  assert.ok(run.stdoutSpillPath && run.stderrSpillPath, 'both streams must spill to real files')
  const text = readFileSync(run.stdoutSpillPath, 'utf8')
  const lines = text.trim().split('\n')
  for (const line of ['1', '2', '9999']) assert.ok(lines.includes(line), `missing ${line} in ${lines.length}/2001 lines`)
  assert.equal(lines.length, 2001, 'every printed line exactly once')
  assert.ok(!text.includes(RECORD_TAG), 'no protocol bytes in the file')
  assert.equal(text, body + late.stdout, 'stdout must include the full tail in order')
  assert.equal(readFileSync(run.stderrSpillPath, 'utf8'), body + late.stderr, 'stderr must keep the tail and drop the echo')
  assert.deepEqual([run.truncated, run.stderrTruncated], [true, true], 'report both overflows before reset')
})

test('the record offset is a byte offset, so slicing to it drops whole lines', () => {
  const window = Buffer.from('1\n2\n3\n4\n')
  const recordStart = 4
  assert.equal(window.subarray(0, recordStart).toString(), '1\n2\n', 'a byte offset cuts off subsequent lines')
  assert.ok(window.subarray(recordStart).length > 0, 'the old bound drops bytes beyond the record')
  assert.equal(window.subarray(0, window.length).toString(), '1\n2\n3\n4\n', 'strip records from the whole window')
})

const source = readFileSync(new URL('../src/host/wsl-bash-session.ts', import.meta.url), 'utf8')
function checkOrder(stream: 'stdout' | 'stderr') {
  const completion = source.indexOf('if (done !== undefined) {')
  if (stream === 'stdout') assert.ok(completion > 0, 'missing completion branch')
  const take = source.indexOf('const stderr = this.takeStderr', completion)
  const branch = source.slice(completion, take)
  const wait = branch.indexOf('await this.settleStderr()')
  const spill = branch.indexOf(`this.spillWindow('${stream}'`)
  assert.ok(wait > 0 && spill > 0, `missing ${stream} settle or spill (wait@${wait}, spill@${spill})`)
  assert.ok(spill > wait, `spill ${stream} AFTER waiting for in-flight bytes`)
  return { branch, completion, spill, take }
}

test('the stdout spill is taken after the stderr wait, and to the whole window', () => {
  const { branch } = checkOrder('stdout')
  assert.match(branch, /this\.spillWindow\('stdout', this\.out, this\.out\.length\)/, 'spill the whole stdout window')
  assert.doesNotMatch(branch, /this\.spillWindow\('stdout', this\.out, done\.recordStart\)/, 'the offset loses late bytes')
})

test('the stderr spill is taken after the same wait, and reports its own truncation', () => {
  const { branch, completion, spill, take } = checkOrder('stderr')
  assert.ok(take > completion && completion + spill < take, 'takeStderr consumes the window, so spill first')
  assert.match(branch, /this\.spillWindow\('stderr', this\.err, this\.err\.length\)/, 'spill the whole stderr window')
  // A 1.29 MB stderr once had a spill file but no note because the flag was reset too soon.
  const settled = source.slice(take, source.indexOf('const caused = armed.signal.aborted', take))
  assert.ok(settled.includes('run: {'), 'missing settled run')
  assert.doesNotMatch(settled, /stderrTruncated: false/, 'hardcoded false hides a real spill')
  assert.match(settled, /truncated, stderrTruncated,/, 'report stderr overflow alongside stdout')
  const capture = source.indexOf('const truncated = this.outTruncated', take)
  const reset = source.indexOf('this.errTruncated = false', capture)
  assert.ok(capture > take && reset > capture, `missing capture or reset (capture@${capture}, reset@${reset})`)
  assert.match(source.slice(capture, reset), /const stderrTruncated = this\.errTruncated/, 'capture before resetting')
})

test('a NUL the command wrote to stderr is data, and only the marker is protocol', () => {
  // The last byte alone can mark completion. A data NUL exactly on the boundary is indistinguishable.
  for (const [bytes, kept, markerSeen] of [
    ['a\0b\n', 'a\0b\n', false], ['\0', '', true], ['', '', false], ['x\0', 'x', true],
  ] as const) {
    assert.deepEqual(splitStderrMarker(Buffer.from(bytes, 'latin1')),
      { kept: Buffer.from(kept, 'latin1'), markerSeen }, `marker boundary for ${JSON.stringify(bytes)}`)
  }
  const shared = splitStderrMarker(Buffer.from('a\0b\n\0', 'latin1'))
  assert.equal(shared.markerSeen, true, 'a trailing NUL is the marker')
  assert.equal(shared.kept.toString('latin1'), 'a\0b\n', 'the command’s own NUL survives')
})

test('the stderr spill file carries the command’s bytes, not our echoed frame', () => {
  assert.match(source, /dropLeadingFrameEcho\(bytes, this\.framePayload, this\.frameStdinPayload\)/,
    'the first stderr window needs the echo filter')
  const helper = source.slice(source.indexOf('function dropLeadingFrameEcho'))
  assert.match(helper.slice(0, helper.indexOf('\n}')), /dropProtocolEcho\(first, payload \?\? '', stdinPayload\) === ''/,
    'the spill and the answer must agree on what counts as a frame')
  assert.ok(source.includes('this.framePayload = frame.payload'), 'the filter needs the payload in flight')
})
