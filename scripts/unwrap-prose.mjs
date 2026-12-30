// Join soft-wrapped paragraphs before GitHub renders release notes with hard
// breaks (0.7.8 and 0.7.9). Keep this file self-contained. A release repair
// can run it from a single git-show copy when the tag predates the script.
//   node scripts/unwrap-prose.mjs --check --tree
//   node scripts/unwrap-prose.mjs --write CHANGELOG.md README.zh.md
//   node scripts/unwrap-prose.mjs --stdout CHANGELOG.zh.md --section 0.7.9
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Radicals, kana, ideographs and CJK punctuation, Hangul, compatibility and
// fullwidth forms. Only adjacent CJK characters suppress the ordinary space.
// Keep a separator before Latin words and inline code, including 没有 `lib/…`.
const wide = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/
const closing = /[，。、；：？！）】》」』”’…]/
const opening = /[（【《「『“‘]/
function joinLine(line, next) {
  const left = line.replace(/[ \t]+$/, '')
  const right = next.replace(/^[ \t]+/, '')
  if (!left) return right
  const last = left.at(-1), first = right[0]
  // Chinese closing marks attach on both sides (，[#83]). An opener
  // also attaches after a code span, e.g. `cmd`（说明）.
  const tight = (wide.test(last) && wide.test(first)) || closing.test(first) || closing.test(last)
    || opening.test(last) || (opening.test(first) && (wide.test(last) || last === '`'))
  return tight ? left + right : left + ' ' + right
}

const list = /^\s*(?:[-*+]|\d+[.)]) /
const block = /^(?:#{1,6} |[|>]|[-*+]$|<(?:!--|\/?[a-zA-Z])|\[[^\]]+\]:|!\[)/
const fence = /^\s*(```|~~~)/

/** Copy YAML, fenced and indented code, HTML, tables and explicit breaks verbatim. */
export function unwrapProse(text) {
  const out = []
  let closingMarker
  let continuing = false
  for (const [index, line] of text.split('\n').entries()) {
    const marker = fence.exec(line)?.[1]
    const yaml = line.trim() === '---'
    if (closingMarker) {
      out.push(line)
      if (closingMarker === '---' ? yaml : marker === closingMarker) closingMarker = undefined
      continue
    }
    closingMarker = index === 0 && yaml ? '---' : marker
    const trimmed = line.trimStart()
    // A list starts a new paragraph. Its indented continuation can join it.
    const item = list.test(line)
    const indented = item ? /^\s{4,}/.test(line) : /^ {4,}\S/.test(line)
    const literal = closingMarker || !trimmed || block.test(trimmed) || indented
    if (continuing && !item && !literal) out[out.length - 1] = joinLine(out.at(-1), line)
    else out.push(line)
    continuing = !literal && !/(?: {2,}|\\)$/.test(line)
  }
  return out.join('\n')
}

/** The one CHANGELOG section whose notes a release publishes, unwrapped and with the heading dropped. */
export function sectionOf(text, version) {
  const start = text.search(new RegExp(`^## ${version.replaceAll('.', '\\.')} — `, 'm'))
  if (start === -1) return ''
  const rest = text.slice(start)
  const next = rest.slice(1).search(/^## /m)
  const section = next === -1 ? rest : rest.slice(0, next + 1)
  return unwrapProse(section).replace(/^## [^\n]*\n+/, '').replace(/\n+$/, '')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const mode = ['--check', '--write', '--stdout'].find(flag => args.includes(flag))
  const section = args.includes('--section') ? args[args.indexOf('--section') + 1] : undefined
  // Expand the shipped documents here. A shell without globbing could pass
  // a literal README*.md and leave the gate checking nothing.
  const root = resolve(import.meta.dirname, '..')
  const markdown = dir => readdirSync(dir).filter(name => name.endsWith('.md')).map(name => join(dir, name))
  const files = args.includes('--tree')
    ? [root, join(root, 'docs')].flatMap(markdown).sort()
    : args.filter(arg => !arg.startsWith('--') && arg !== section)
  if (!mode || !files.length) {
    console.error('usage: node scripts/unwrap-prose.mjs (--check|--write) <file…> | --stdout <file> [--section <version>]')
    process.exit(2)
  }
  let changed = 0
  for (const file of files) {
    const before = readFileSync(file, 'utf8')
    const after = mode === '--stdout' && section !== undefined ? sectionOf(before, section) : unwrapProse(before)
    if (mode === '--stdout') process.stdout.write(after.endsWith('\n') ? after : after + '\n')
    else if (after !== before) {
      changed++
      if (mode === '--write') writeFileSync(file, after, 'utf8')
      else console.log(`would change ${file}: ${before.split('\n').length} → ${after.split('\n').length} lines`)
    }
  }
  if (mode === '--check') {
    console.log(changed ? `unwrap-prose: ${changed} file(s) still wrapped` : 'unwrap-prose: every file is already unwrapped')
    process.exitCode = changed ? 1 : 0
  }
}
