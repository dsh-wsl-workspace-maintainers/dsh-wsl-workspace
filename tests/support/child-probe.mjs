// Each --import fake reads one script at startup. Use a fresh process for
// every scenario, including native controls without an inherited script.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A one-off script needs its own directory. Multi-scenario drivers already
// own one and pass it to childProbe directly.
export function isolatedProbe(entry, label, script, options) {
  if (!script) return childProbe(entry, undefined, label, script, options, 60_000)
  const work = mkdtempSync(join(tmpdir(), 'dsh-' + label + '-'))
  try { return childProbe(entry, work, label, script, options, 60_000) }
  finally { rmSync(work, { recursive: true, force: true }) }
}

const preload = new URL('./fake-child-process.mjs', import.meta.url).href
export function childProbe(entry, work, label, script, options = {}, timeout = 90_000) {
  const env = { ...process.env }
  const args = entry.endsWith('.ts') ? ['--experimental-strip-types'] : []
  delete env.DSH_FAKE_CHILD_PROCESS
  if (script) {
    env.DSH_FAKE_CHILD_PROCESS = join(work, label + '.json')
    writeFileSync(env.DSH_FAKE_CHILD_PROCESS, JSON.stringify(script))
    args.push('--import', preload)
  }
  args.push(fileURLToPath(new URL(entry, import.meta.url)), JSON.stringify(options))
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout, env })
  const line = result.stdout?.split('\n').find(text => text.startsWith('PROBE:'))
  if (!line || result.status !== 0) {
    const detail = String(result.error ?? result.stderr ?? '').slice(-700)
    throw new Error(`${label} probe failed (exit ${result.status}): ${detail}`)
  }
  return JSON.parse(line.slice('PROBE:'.length))
}
