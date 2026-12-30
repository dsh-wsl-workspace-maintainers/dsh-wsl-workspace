#!/usr/bin/env node
// Proxy for a cold start using only package.json#files. --keep retains the
// exact tree a reader would get. Evidence order follows the manifest.
import { cpSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import ts from 'typescript'
import { files, flag, json, numbered, read, root } from './gate-files.mjs'
import { inspectSource } from './source-tree.mjs'

const QUESTIONS = [
  ['Q1 start a harness headlessly', [
    ['unset-variable warning', /ELECTRON_RUN_AS_NODE/],
    ['explicit entry + args', /--expose-internals/],
    ['scratch home', /DSH_HOME/],
    ['web profile args', /web\s+--no-open/],
    ['how to unset it', /Remove-Item Env:ELECTRON_RUN_AS_NODE|unset ELECTRON_RUN_AS_NODE/i],
    ['working directory', /working directory|cwd|任意目录|从哪启动/i],
  ]],
  ['Q2 login URL / one-time token', [
    ['stdout line', /dsh web: http/],
    ['token parameter', /token=/],
    ['cookie exchange', /set-cookie|cookie/i],
    ['replay behaviour (measured)', /not consumed|不会用掉|303/],
  ]],
  ['Q3 plugin HTTP surface', [
    ['route path', /\/wsl-workspace\/api/],
    ['method table discoverable', /methods/],
    ['request envelope', /"method"/],
    ['loopback-only auth', /loopback/i],
    ['describe returns the table', /describe/],
    ['install proof marker', /wsl-workspace:methods-v1/],
  ]],
  ['Q4 composer injection', [
    ['editor element', /data-lexical-editor/],
    ['event to dispatch', /beforeinput/],
    ['what not to do', /execCommand/],
    ['send action', /发送消息|send/i],
    ['language-independent control discovery', /aria-label|locale|language/i],
  ]],
  ['Q5 switch provider', [
    ['patch file', /cordis\.patch\.yml/],
    ['provider entry', /agent-default-model/],
    ['key stays off disk', /apiKeyEnv/],
  ]],
]

// Scan each published file once. Keep the first line answering each question.
function evidence(packDir) {
  const pending = new Set(QUESTIONS.flatMap(([, needs]) => needs.map(([, re]) => re)))
  const answers = new Map()
  let count = 0
  for (const entry of json('package.json').files ?? []) {
    const full = join(packDir, entry)
    cpSync(join(root, entry), full, { recursive: true, dereference: true })
    for (const file of statSync(full).isDirectory() ? files(full) : [full]) {
      if (!/\.(?:md|js|json|yml)$/i.test(file)) continue
      count++
      if (!pending.size) continue
      for (const { line, text } of numbered(read(file).split(/\r?\n/))) {
        for (const re of pending) {
          if (!re.test(text)) continue
          // Keep a manifest entry's own separator spelling in diagnostics.
          const name = file === full ? entry : relative(packDir, file)
          answers.set(re, name + ':' + line)
          pending.delete(re)
        }
      }
    }
  }
  console.log('packed artifact: ' + packDir + ' (' + count + ' text files)')
  for (const [id, needs] of QUESTIONS) {
    const ok = needs.every(([, re]) => answers.has(re))
    console.log('\n' + (ok ? 'DOCUMENTED' : 'MISSING').padEnd(12) + ' ' + id)
    for (const [label, re] of needs) {
      const at = answers.get(re)
      console.log('   ' + (at ? 'evidence ' : 'MISSING  ') + label.padEnd(28) + ' ' + (at ?? ''))
    }
  }
  return pending.size === 0
}

// Compare actual declarations and cases. Quotes, nested braces and comments
// inside the shipped bundle cannot add a method to either side.
function dispatch(packDir) {
  const tableNames = [], caseNames = []
  const file = join(packDir, 'lib', 'index.js')
  inspectSource(file, read(file), node => {
    if (ts.isVariableDeclaration(node) && node.name.text === 'METHOD_TABLE' &&
        node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
      for (const item of node.initializer.elements) {
        const name = item.properties?.find(prop => prop.name?.text === 'name')?.initializer
        tableNames.push(name && ts.isStringLiteralLike(name) ? name.text : '<invalid table entry>')
      }
    }
    if (ts.isSwitchStatement(node) && node.expression.text === 'method') {
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) caseNames.push(ts.isStringLiteralLike(clause.expression) ? clause.expression.text : '<invalid case>')
      }
    }
  })
  const onlyInTable = tableNames.filter((n) => !caseNames.includes(n))
  const onlyInSwitch = caseNames.filter((n) => !tableNames.includes(n))
  const tableOk = tableNames.length > 0 && onlyInTable.length === 0 && onlyInSwitch.length === 0
    && new Set(tableNames).size === tableNames.length && new Set(caseNames).size === caseNames.length
  console.log(`\n${tableOk ? 'TABLE OK    ' : 'TABLE DRIFT'} methods=${tableNames.length} cases=${caseNames.length}${onlyInTable.length ? ` only-in-table=${onlyInTable.join(',')}` : ''}${onlyInSwitch.length ? ` only-in-switch=${onlyInSwitch.join(',')}` : ''}`)
  return tableOk
}

const packDir = mkdtempSync(join(tmpdir(), 'wsl-ws-pack-'))
try {
  const documented = evidence(packDir)
  const matches = dispatch(packDir)
  console.log('\nnote: this is a PROXY gate over the packed artifact; the verdict that counts is a cold-start agent run with only this artifact.')
  if (!documented || !matches) process.exitCode = 1
} finally {
  if (flag('--keep')) console.log('kept: ' + packDir)
  else rmSync(packDir, { recursive: true, force: true })
}
