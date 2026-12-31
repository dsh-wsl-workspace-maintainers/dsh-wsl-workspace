// Compare both Compatibility sections with the versions the help panel
// serves as chips. Check install links too, including the pre-move owner.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { json, read, root } from '../scripts/gate-files.mjs'

const manifest = json('package.json')
const declared = Object.keys(manifest.dsh.compatibility.dshReleases).sort()
const fromManifest = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(manifest.repository.url)?.[1]
const sections = { 'README.md': '## Compatibility', 'README.zh.md': '## 兼容性' }
// A harness copy may contain only sources. Keep the two skip decisions independent.
const exists = file => existsSync(join(root, file))
const docs = { skip: Object.keys(sections).every(exists) ? false : 'this copy of the plugin carries no READMEs' }

function readmeReleases(text, heading) {
  const marker = '\n' + heading + '\n'
  const start = text.indexOf(marker)
  assert.notEqual(start, -1, `README is missing the "${heading}" section`)
  const section = text.slice(start + marker.length).split('\n## ', 1)[0]
  // A Desktop build can name the same backticked release more than once.
  const tokens = Array.from(section.matchAll(/`([^`]+)`/g), match => match[1])
  return [...new Set(tokens.filter(token => /^0\.\d+\.\d+/.test(token)))].sort()
}

test('every declared DSH release is listed in both full READMEs, and nothing else is', docs, () => {
  assert.ok(declared.length > 0, 'the manifest declares no releases')
  for (const [file, heading] of Object.entries(sections)) {
    const listed = readmeReleases(read(file), heading)
    assert.deepEqual(listed, declared, `${file} does not match dsh.compatibility.dshReleases`)
  }
})

test('the READMEs and the manifest name the same repository', docs, () => {
  assert.ok(fromManifest !== undefined, `unparsable repository.url: ${manifest.repository.url}`)
  for (const file of Object.keys(sections)) {
    const text = read(file)
    assert.ok(text.includes('https://github.com/' + fromManifest), file + ' does not point at ' + fromManifest)
    assert.ok(!/github\.com\/6Mikao9\//.test(text), file + ' still points at the pre-move repository path')
  }
})

test('the shipped help panel points at the same repository', {
  skip: exists('src/client/locales.ts') ? false : 'this copy of the plugin carries no client sources',
}, () => {
  const locales = read('src/client/locales.ts')
  assert.ok(locales.includes(fromManifest), `locales.ts does not name ${fromManifest}`)
  const help = read('src/client/help.tsx')
  assert.ok(help.includes(`https://github.com/${fromManifest}`), 'help.tsx links elsewhere')
})
