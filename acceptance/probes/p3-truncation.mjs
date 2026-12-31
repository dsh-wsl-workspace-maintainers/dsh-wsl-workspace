/** D3 / P3: truncated output must be labelled and its full bytes observable in spill. */
import { expect, reference, spillSnapshot } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { mountShell } from '../lib/subject.mjs'
import { readFileSync } from 'node:fs'

await runProbe('P3-TRUNCATION', async () => {
  const command = "head -c 8192 /dev/zero | tr '\\0' 'A'"
  const ref = await reference(command)
  expect(ref.code === 0 && ref.stdout.length === 8192, { code: ref.code, bytes: ref.stdout.length }, 'reference output unexpected')

  const before = spillSnapshot()
  const { shell } = await mountShell(ROOT, { maxOutputBytes: 256 })
  const result = await shell.run(shell.resolve({ command, workdir: '/tmp', stdoutMaxBytes: 256 }))
  const after = spillSnapshot()
  const created = [...after.keys()].filter(path => !before.has(path))
  const spillBytes = created.map(path => readFileSync(path))

  const spillMatches = spillBytes.some(buf => buf.equals(ref.stdout))
  expect(result.stdout.truncated === true, { spillMatches, truncated: result.stdout.truncated, reportedSpill: result.stdout.spillPath ?? null }, 'truncation not labelled', 'spill-label')
  expect(
    spillMatches,
    { created: created.length, sizes: spillBytes.map(b => b.length), expected: ref.stdout.length, reportedSpill: result.stdout.spillPath ?? null, tmpdir: (await import('node:os')).tmpdir() },
    'no spill file holds the full output bytes',
  )
  for (const path of created) {
    try { readFileSync(path) } catch { /* host may clean up */ }
  }
  return { truncated: true, expectedBytes: ref.stdout.length, spillCandidates: created.length }
})
