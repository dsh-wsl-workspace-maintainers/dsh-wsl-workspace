#!/usr/bin/env node
// prepublishOnly and CI (--check-only) must inspect lib/ before any pack
// or rebuild could hide a hand-edited bundle (c3be1fd). Git status catches
// staged, unstaged, ignored and untracked paths. Also compare disk names.
// Exit 1 for drift and 2 if we cannot inspect the checkout.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fail, flag, root } from './gate-files.mjs'

if (flag('--help')) {
  console.log('usage: node scripts/verify-lib-sync.mjs [--check-only]')
  process.exit(0)
}

function git(...args) {
  const { error, status, stdout, stderr } = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (error) fail(`verify-lib-sync: cannot run git (${error}) — the check needs a git checkout`, 2)
  if (status !== 0) fail(`verify-lib-sync: git ${args.join(' ')} failed (exit ${status}):\n${stderr ?? ''}`, 2)
  return (stdout ?? '').replace(/\r?\n$/, '')
}

const status = git('status', '--porcelain=v1', '--untracked-files=all', '--ignored=matching', '--', 'lib')
// ls-files includes the lib/ prefix. Compare only bare names with readdir.
const tracked = git('ls-files', '--', 'lib').split('\n').filter(line => line.trim())
  .map(line => line.split('/').at(-1)).sort()
const onDisk = readdirSync(join(root, 'lib')).filter(name => /\.js(?:\.map)?$/.test(name)).sort()
const problems = []
if (status) {
  problems.push('lib/ differs from HEAD in the working tree:')
  for (const line of status.split('\n')) problems.push(`    ${line}`)
}
for (const [names, other, label] of [
  [tracked, onDisk, 'tracked in HEAD but absent from disk'],
  [onDisk, tracked, 'on disk but not tracked in HEAD'],
]) {
  const diff = names.filter(name => !other.includes(name))
  if (diff.length) problems.push(`${label}: ${diff.join(', ')}`)
}

if (problems.length) {
  console.error('verify-lib-sync: RED —')
  for (const line of problems) console.error(`  ${line}`)
  console.error('Commit the rebuilt bundle (`npm run build`, then add the exact lib/ paths), or restore it:')
  fail('  git restore --source=HEAD --staged --worktree -- lib')
}
console.log(`verify-lib-sync: OK — lib/ matches HEAD exactly (${onDisk.length} files, ${tracked.length} tracked).`)
