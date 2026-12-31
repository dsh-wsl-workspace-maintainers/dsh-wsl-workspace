// Each --import fake reads one script at startup. Use a fresh process for
// every scenario, including native controls without an inherited script.
import { temporaryDirectory } from '../../scripts/gate-files.mjs'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const preload = new URL('./fake-child-process.mjs', import.meta.url).href
export function isolatedProbe(entry, label, script, options = {}, timeout = 60_000) {
  using cleanup = new DisposableStack()
  const env = { ...process.env }
  const args = entry.endsWith('.ts') ? ['--experimental-strip-types'] : []
  delete env.DSH_FAKE_CHILD_PROCESS
  if (script) {
    const { path: dir } = cleanup.use(temporaryDirectory('dsh-' + label + '-'))
    env.DSH_FAKE_CHILD_PROCESS = join(dir, label + '.json')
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
