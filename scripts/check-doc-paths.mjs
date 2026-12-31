#!/usr/bin/env node
// Validate the same user-facing documents in a checkout and in --pack DIR.
// Archived docs are historical. For changelogs check the history banner only.
import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { around, flag, numbered, option, read, root } from './gate-files.mjs'

const packMode = flag('--pack')
const directory = option('--pack')
if (packMode && (!directory || !statSync(directory, { throwIfNoEntry: false })?.isDirectory())) {
  console.log('INVALID: --pack needs an existing directory')
  process.exit(3)
}
const ROOT = packMode ? path.resolve(directory) : root
const exists = file => existsSync(path.join(ROOT, file))
const linesOf = file => read(path.join(ROOT, file)).split(/\r?\n/)
const banner = lines => lines.slice(0, 12).join(' ')
const DOCS = ['README.md', 'README.zh.md', 'TESTING.md', 'docs/README.md', 'docs/driving.md', 'docs/driving.zh.md']
const MARK_REPO_ONLY = /repository-only|仓库内|not published|不随包发布/i
const MARK_DEV_ONLY = /dev-only|开发树|不随包发布/i
const MARK_RETIRED = /retired|已退役|已移除|was removed/i
const MARK_MAINTAINER_LOCAL = /maintainer-local|维护者本机/i
const REPO_ONLY_PREFIXES = ['src/', 'tests/', 'scripts/', 'ci/', 'docs/', '.test-runs/']
const HISTORY_DOCS = ['CHANGELOG.md', 'CHANGELOG.zh.md']
const MARK_HISTORY = /append-only history|只追加的历史/i
const linkRe = /\]\(([^)\s]+)\)/g
const pathRe = /(?<![\w./-])((?:lib|docs|scripts|tests|ci|src|\.test-runs)\/[A-Za-z0-9_./-]+)(?::(\d+))?/g

const repoRelOf = (rel, fromFile) => {
  const clean = rel.split('#')[0].split('?')[0]
  const base = fromFile === undefined || path.isAbsolute(clean) || /^[A-Za-z]:[\\/]/.test(clean)
    ? ROOT
    : path.dirname(path.join(ROOT, fromFile))
  return path.relative(ROOT, path.resolve(base, clean)).split(path.sep).join('/')
}

const problems = []
let checked = DOCS.length, declared = 0
function problem(file, line, target, why) {
  problems.push({ file, line, target, why })
}

for (const file of DOCS) {
  if (!exists(file)) problem(file, 1, file,
    (packMode ? 'packed artifact' : 'repository') + ' is missing a document this gate is supposed to scan')
}
for (const file of HISTORY_DOCS.filter(exists)) {
  checked++
  if (!MARK_HISTORY.test(banner(linesOf(file)))) {
    problem(file, 1, file, 'shipped changelog must declare near its top that its path citations are append-only history')
  }
}

for (const file of DOCS.filter(exists)) {
  const lines = linesOf(file)
  const repoOnly = MARK_REPO_ONLY.test(banner(lines))
  for (const { text, line } of numbered(lines)) {
    // A paragraph may qualify the citation up to three lines in either direction.
    const context = around(lines, line, 3, 3)
    const seen = new Set()
    const retired = MARK_RETIRED.test(context)
    const fail = (target, why) => problem(file, line, target, why)
    function first(target) {
      if (seen.has(target)) return false
      seen.add(target)
      checked++
      return true
    }

    // Links are document-relative. Inline paths start at the project root.
    for (const [pattern, from] of [[linkRe, file], [pathRe, undefined]]) {
      for (const [, raw] of text.matchAll(pattern)) {
        if (/^(?:https?:|mailto:|#)/i.test(raw)) continue
        const target = raw.replace(/^<|>$/g, '')
        if (!first(target)) continue
        const rel = repoRelOf(target, from)
        if (!rel.startsWith('..') && !path.isAbsolute(rel) && exists(rel)) continue
        const dev = rel.startsWith('.test-runs/')
        if ((dev && MARK_DEV_ONLY.test(context)) || retired || MARK_REPO_ONLY.test(context)) continue
        if (packMode && repoOnly && REPO_ONLY_PREFIXES.some(prefix => rel.startsWith(prefix))) declared++
        else fail(target, dev ? 'dev-only path without a marker' : 'path not present')
      }
    }
    for (const [target, name, number] of text.matchAll(/\b((?:lib|src)\/[A-Za-z0-9_./-]+):(\d+)\b/g)) {
      if (!exists(name)) continue
      const count = linesOf(name).length
      if (Number(number) > count) fail(target, 'line ' + number + ' > ' + count)
    }
    // Whole tokens keep hyphenated names intact and exclude the tail of a path.
    for (const token of text.split(/[\s\x60'"()\[\]{}<>*,;|=]+/)) {
      const name = /^([A-Za-z0-9][A-Za-z0-9_.-]*\.md)(?:#.*)?$/.exec(token.replace(/[.,;:]+$/, ''))?.[1]
      if (!name || !first(name) || exists(name)) continue
      if (repoOnly || retired) declared++
      else fail(name, 'file is not published and the document has no repository-only banner')
    }
    for (const [match] of text.matchAll(/\b[A-Za-z]:[\\/][^\s\x60'"()\[\]]+/g)) {
      const raw = match.replace(/[.,;:]+$/, '')
      if (/<[^>]*>|…|\.\.\.|(?:^|[\\/])path[\\/](?:to|from)(?:[\\/]|$)/i.test(raw)) continue
      checked++
      if (!MARK_MAINTAINER_LOCAL.test(context)) fail(raw, 'concrete absolute local path (use a placeholder such as <install> or D:\\path\\to\\…, or mark it maintainer-local)')
    }
  }
}

console.log(`scope: ${packMode ? `pack ${ROOT}` : `repo ${root}`} | documents: ${DOCS.length} | targets: ${checked} | declared repo-only: ${declared}`)
if (problems.length === 0) {
  console.log('DOC PATHS OK — every named repository path exists')
  process.exit(0)
}
for (const p of problems) console.log(`FAIL ${p.file}:${p.line} → ${p.target} (${p.why})`)
console.log(`${problems.length} dead path(s)`)
process.exit(1)
