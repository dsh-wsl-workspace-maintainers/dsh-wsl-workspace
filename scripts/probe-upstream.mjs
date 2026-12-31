// #56, #87, #60: look for host drift before a manual pin update.
//   node scripts/probe-upstream.mjs [--tag latest | --version 0.2.1-rc.3]
// Use the highest published version by default. 0.2.1-rc.3 preceded
// dist-tags.latest by a day. An explicit version can recheck the current pin.
// Only READY rewrites ci/pinned-deps.json. Restore that file after local use.
// The workflow owns the later checks and any issue it files.
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { json, option, root } from './gate-files.mjs'
import { compareVersions as compare } from './host-version.mjs'

const pinPath = join(root, 'ci', 'pinned-deps.json')
const UMBRELLA = '@deepseek-ai/dsh'
const registry = process.env.NPM_REGISTRY ?? 'https://registry.npmjs.org'
const pinned = json(pinPath)
// A manual dispatch with no input still supplies --version "".
const explicit = option('--version') || undefined
const tag = option('--tag') || 'highest'

async function metadataOf(name, accept = 'application/vnd.npm.install-v1+json') {
  const res = await fetch(`${registry}/${encodeURIComponent(name)}`, { headers: { accept } })
  if (!res.ok) throw new Error(`registry answered ${res.status} for ${name}`)
  return res.json()
}

const pinnedHead = pinned.deps[UMBRELLA]
const meta = await metadataOf(UMBRELLA, 'application/json')
const published = Object.keys(meta.versions ?? {})
if (published.length === 0) throw new Error('the registry publishes no version of the umbrella')
const distTags = meta['dist-tags'] ?? {}
const lagVersions = published.filter(v => compare(v, pinnedHead) > 0).length
const pinnedTime = meta.time?.[pinnedHead]
const lagDays = pinnedTime === undefined ? 0 : Math.max(0, Math.floor((Date.now() - Date.parse(pinnedTime)) / 86_400_000))

function report(state, target, note, incomplete = []) {
  console.log(`drift-probe: ${state} — ${note}`)
  if (process.env.GITHUB_OUTPUT !== undefined) {
    const row = { state, target, pinned: pinnedHead, tag, lagVersions, lagDays, incomplete: incomplete.join(',') }
    const lines = Object.entries(row).map(([key, value]) => key + '=' + value + '\n')
    appendFileSync(process.env.GITHUB_OUTPUT, lines.join(''))
  }
  if (state !== 'READY') process.exit(state === 'INVALID' ? 2 : 0)
}

if (explicit && !published.includes(explicit)) report('INVALID', explicit, UMBRELLA + ' has no version ' + explicit)
const target = explicit ?? (tag === 'highest'
  ? published.reduce((best, v) => compare(v, best) > 0 ? v : best)
  : distTags[tag])
if (target === undefined) report('INVALID', '', UMBRELLA + ' has no dist-tag ' + tag)
if (!explicit && compare(target, pinnedHead) <= 0) {
  report('NO-DRIFT', target, `${tag} ${target}, pinned ${pinnedHead} (${lagVersions} newer versions, ${lagDays} days old)`)
}

// Only packages at the umbrella pin move together. cordis, schemastery
// and dsh-client-runtime follow independent versions. A partial publication
// must leave the working tree untouched until every sibling is available.
const lockstep = Object.entries(pinned.deps).filter(([, v]) => v === pinnedHead).map(([name]) => name)
const answers = await Promise.all(lockstep.map(async name => Object.keys((await metadataOf(name)).versions ?? {})))
const missing = lockstep.filter((_, i) => !answers[i].includes(target))
if (missing.length) {
  report('FAMILY-INCOMPLETE', target,
    `${tag} ${target} but ${missing.join(', ')} did not publish it; pinned ${pinnedHead}`, missing)
}
for (const name of lockstep) pinned.deps[name] = target
writeFileSync(pinPath, JSON.stringify(pinned, null, 2) + '\n', 'utf8')
report('READY', target, `${lockstep.length} lockstep pin(s) written at ${target} (${tag}) over ${pinnedHead} — restore with \`git checkout -- ci/pinned-deps.json\``)
