// Only adjacent fixture commands share a WSL launch. The services under test
// retain their own processes, session boundaries and account selection.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const options = { encoding: 'utf8', windowsHide: true, timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }

export function guest(distro, user) {
  const account = user ? ['-u', user] : []
  const prefix = ['-d', distro, ...account, '--cd', '/tmp', '--exec']
  return (...args) => execFileSync('wsl.exe', [...prefix, ...args], options).trim()
}

export function repository(root, run) {
  const git = run ? (...args) => run('/usr/bin/git', '-C', root, ...args)
    : (...args) => execFileSync('git', args, { ...options, cwd: root }).trim()
  // Only generate positional references. Even a PR ref or path containing
  // spaces stays in argv. Stop on any failed Git and preserve empty answers.
  function batch(...queries) {
    if (!run) return queries.map(args => git(...args))
    let i = 1
    const script = queries.map(args => {
      const words = args.map(() => '"${' + ++i + '}"').join(' ')
      return '/usr/bin/git -C "$1" ' + words + " && printf '\\000' || exit $?"
    })
    const fields = run('/bin/sh', '-c', script.join('\n'), 'fixture', root, ...queries.flat()).split('\0')
    assert.equal(fields.pop(), '', 'incomplete Git response')
    assert.equal(fields.length, queries.length, 'wrong number of Git responses')
    return fields.map(value => value.trim())
  }
  // Matrix accounts start with an empty commit. Lifecycle and PR fixtures
  // instead stage example.txt, then add the branch and any stale remote ref.
  function initialize(writeExample, review) {
    const init = ['init', '-q', '-b', 'main']
    const commit = ['-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit']
    if (!writeExample) return batch(init, [...commit, '--allow-empty', '-q', '-m', 'initial'])
    git(...init)
    writeExample()
    batch(['add', 'example.txt'], [...commit, '-q', '-m', 'initial'], ['branch', 'existing'],
      ...(review ? [['remote', 'add', 'origin', review.url], ['update-ref', review.ref, 'HEAD']] : []))
  }

  // Read the linked checkout's coordinates alongside adjacent Git checks.
  function location(path, ...queries) {
    if (!run || path === undefined) return batch(...queries)
    const rows = batch(...queries, ['-C', path, 'rev-parse', '--show-toplevel'], ['-C', path, 'rev-parse', '--absolute-git-dir'])
    const [top, dir] = rows.splice(queries.length)
    assert.equal(top, root + '/' + path)
    assert.ok(dir.startsWith(root + '/.git/worktrees/'))
    return rows
  }
  return { git, batch, location, initialize }
}
