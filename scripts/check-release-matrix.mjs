// Check the release matrix, print --commands G1,G2 or audit four broken
// copies with --self-test. --root DIR selects another checkout.
import { join, resolve } from 'node:path'
import { fail, flag, option, read, root } from './gate-files.mjs'

const DOC = 'docs/release-behaviour-matrix.zh.md'
const GROUPS = Array.from({ length: 12 }, (_, i) => 'G' + (i + 1))
// §0 includes SKIPPED for missing tools. It does not count as MATCH.
const STANDING = /待跑|未定|SKIPPED|已入|已跑|实测|已定案|规程|必跑|已知敏感|三形之一/

function audit(text) {
  const bad = []
  for (let n = 0; n <= 6; n++) if (!text.includes(`## ${n}. `)) bad.push(`lost section ## ${n}.`)
  for (const group of GROUPS) if (!text.includes(`### ${group} `)) bad.push('lost group ' + group)
  if (!['MATCH', 'PARITY-NOT-DEFECT', 'DEFECT'].every(word => text.includes(word))) {
    bad.push('the three verdicts of section 0 are not all named')
  }
  const listed = []
  const ids = new Set()
  const commands = new Map()
  let section, group = ''
  for (const line of text.split('\n')) {
    const head = /^## (\d+)\./.exec(line)
    if (head) {
      section = head[1]
      group = ''
    }
    const title = /^### (G\d+)\b/.exec(line)
    if (title) group = title[1]
    if (!['2', '3'].includes(section) || !line.trimStart().startsWith('|')) continue
    // An escaped pipe belongs to the command, even at the end of a cell.
    const cells = line.trim().slice(1).replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim())
    const matrix = section === '2'
    if (/^:?-{2,}$/.test(cells[0]) || cells[0] === (matrix ? '#' : '行')) continue
    const width = matrix ? 5 : 3
    if (cells.length !== width) {
      bad.push(`${matrix ? group : 'section 3'}: a row with ${cells.length} columns, not ${width}: ${line.slice(0, 70)}`)
      continue
    }
    if (matrix) {
      const [id, command, , mustSee, standing] = cells
      if (!id.startsWith(group.slice(1) + '.')) bad.push(`row ${id} does not sit under ${group}`)
      if (!command || !mustSee || !standing) bad.push(id + ': an empty cell')
      if (ids.has(id)) bad.push('duplicate row id ' + id)
      if (command && commands.has(command)) bad.push(`the command of ${id} is also row ${commands.get(command)}`)
      if (!STANDING.test(standing)) bad.push(`${id}: standing outside the vocabulary: ${standing}`)
      ids.add(id)
      listed.push({ group, id, command, standing })
      if (command) commands.set(command, id)
    } else {
      const [row, verdict, proof] = cells
      if (!/MATCH|PARITY-NOT-DEFECT|DEFECT|未定/.test(verdict)) bad.push(`section 3: ${row} carries no verdict word`)
      const named = row.match(/\d+\.\d+/g) ?? []
      if (!named.length) bad.push('section 3: a verdict that names no matrix id: ' + row)
      for (const id of named) if (!ids.has(id)) bad.push(`section 3: adjudicates ${id}, which is not in the matrix`)
      if (!proof) bad.push(`section 3: ${row} has no reading behind it`)
      // §6.3 requires an unresolved defect to have a ledger outside this document.
      if (/DEFECT/.test(verdict) && !/PARITY-NOT-DEFECT/.test(verdict) && !/tests\/|台账|账本|census|ledger/.test(proof)) {
        bad.push(`section 3: ${row} is a DEFECT with no ledger line behind it`)
      }
    }
  }
  return { bad, rows: ids.size, listed }
}

// Only a leading code span is pasteable. Keep trailing notes as comments,
// leaving procedures like 6.9 (open, send, read) and 11.4 (rerun on WSL1) manual.
function emitCommands(rows) {
  const pasteable = []
  const hand = []
  for (const { id, command } of rows) {
    const raw = command.replaceAll('\\|', '|')
    const span = /^`([^`]+)`(.*)$/.exec(raw)
    if (!span) hand.push(`${id}: ${raw}`)
    else pasteable.push(span[1] + (span[2].trim() ? `   # ${id} ${span[2].trim()}` : ''))
  }
  return { pasteable, hand }
}

// Match the first actual row regardless of its standing. Row 1.5 stopped
// being a useful fixture once it left 待跑. Require the intended diagnostic.
const mutations = [
  ['an unescaped pipe inside a command', 'columns, not 5', t => t.replace(/\\\|/, '|')],
  ['a row whose standing column was emptied', 'an empty cell',
    t => t.replace(/^\| \d+\.\d+ \|[^\n]*/m, row => row.replace(/\|[^|]+\|\s*$/, '|  |'))],
  ['a verdict naming a row that is not in the matrix', 'not in the matrix',
    t => t.replace('| 4.5 `du -sh /mnt/c/Users` |', '| 99.9 `du -sh /mnt/c/Users` |')],
  ['a DEFECT with no ledger line', 'no ledger line',
    t => t.replace('MATCH（经 #68 修复） | 原生终端会关掉', 'DEFECT | 本轮不修，只在本文记着')],
]

function selfTest(text, bad) {
  const samples = ['`exit 0`', '`exit 0` 单独一行', '两个会话并发各自 `cd`', '`git ls-files -z \\| head -c 40`']
  const classified = emitCommands(samples.map((command, i) => ({ id: 'x.' + (i + 1), command })))
  const { pasteable, hand } = classified
  const ok = pasteable.length === 3 && hand.length === 1 && hand[0].startsWith('x.3')
    && pasteable[0] === 'exit 0' && pasteable[1] === 'exit 0   # x.2 单独一行'
    && pasteable[2] === 'git ls-files -z | head -c 40'
  if (ok) console.log('self-test: classifier sorts the four cell shapes the document uses')
  else console.error(`self-test: CLASSIFIER WRONG — ${JSON.stringify(classified)}`)
  let reddened = 0
  for (const [name, expect, apply] of mutations) {
    const changed = apply(text)
    if (changed === text) {
      console.error(`self-test: the mutation did not apply, so it proves nothing: ${name}`)
      continue
    }
    const failures = audit(changed).bad
    if (!failures.length) console.error(`self-test: STILL GREEN — ${name}`)
    else if (!failures.some(line => line.includes(expect))) {
      console.error(`self-test: RED FOR THE WRONG REASON — ${name}: wanted the message ${JSON.stringify(expect)}, got ${failures[0]}`)
    } else {
      reddened++
      console.log(`self-test: reddened by ${name}: ${failures[0]}`)
    }
  }
  for (const failure of bad) console.error(`  the unmutated document is not clean either: ${failure}`)
  console.log(`release-matrix self-test: ${reddened}/${mutations.length} mutations reddened (${DOC})`)
  process.exit(ok && reddened === mutations.length && !bad.length ? 0 : 1)
}

const docPath = join(resolve(option('--root', root) ?? '.'), DOC)
let text
try { text = read(docPath) }
catch { fail(`release-matrix: cannot read ${docPath}`) }
const { bad, rows, listed } = audit(text)
if (flag('--commands')) {
  const wanted = (option('--commands') ?? '').split(',').filter(Boolean)
  const picked = listed.filter(row => wanted.includes(row.group))
  const { pasteable, hand } = emitCommands(picked)
  for (const line of pasteable) console.log(line)
  for (const line of hand) console.log(`# 手工行 ${line}`)
  console.error(`release-matrix: ${pasteable.length} pasteable commands and ${hand.length} 手工行 `
    + `from ${wanted.join(',')} of ${listed.length} rows`)
  process.exit(picked.length ? 0 : 1)
}
if (flag('--self-test')) selfTest(text, bad)
if (bad.length) {
  for (const failure of bad) console.error(`  release-matrix: ${failure}`)
  fail(`release-matrix: ${bad.length} structural failure(s) in ${DOC}`)
}
const count = word => listed.filter(row => row.standing.includes(word)).length
console.log(`release-matrix: OK — ${rows} rows over ${GROUPS.length} groups, ` +
  `${count('待跑')} 待跑 and ${count('未定')} 未定 still stand between this document and a release (${DOC})`)
