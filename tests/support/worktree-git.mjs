// Only adjacent fixture commands share a WSL launch. The services under test
// retain their own processes, session boundaries and account selection.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'

// Matrix sessions share an event loop. A guest's Git checks must not
// stall subprocess output, timers or the other three checkouts.
const options = { encoding: 'utf8', windowsHide: true, timeout: 30_000 }
function output(file, args, cwd) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { ...options, cwd }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout.trim())
    }).stdin?.end()
  })
}

export function guest(distro, user) {
  const account = user ? ['-u', user] : []
  const prefix = ['-d', distro, ...account, '--cd', '/tmp', '--exec']
  return (...args) => output('wsl.exe', [...prefix, ...args])
}

export function repository(root, run) {
  const git = run ? (...args) => run('/usr/bin/git', '-C', root, ...args)
    : (...args) => output('git', args, root)
  // Only generate positional references. Even a PR ref or path containing
  // spaces stays in argv. Stop on any failed Git and preserve empty answers.
  async function batch(...queries) {
    // A native commit or update-ref depends on the preceding commands.
    if (!run) return Array.fromAsync(queries, args => git(...args))
    let i = 1
    const script = queries.map(args => {
      const words = args.map(() => '"${' + ++i + '}"').join(' ')
      return '/usr/bin/git -C "$1" ' + words + " && printf '\\000' || exit $?"
    })
    const fields = (await run('/bin/sh', '-c', script.join('\n'), 'fixture', root, ...queries.flat())).split('\0')
    assert.equal(fields.pop(), '', 'incomplete Git response')
    assert.equal(fields.length, queries.length, 'wrong number of Git responses')
    return fields.map(value => value.trim())
  }
  // Matrix accounts start with an empty commit. Lifecycle and PR fixtures
  // instead stage example.txt, then add the branch and any stale remote ref.
  async function initialize(writeExample, review) {
    const init = ['init', '-q', '-b', 'main']
    const commit = ['-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit']
    if (!writeExample) return batch(init, [...commit, '--allow-empty', '-q', '-m', 'initial'])
    await git(...init)
    writeExample()
    await batch(['add', 'example.txt'], [...commit, '-q', '-m', 'initial'], ['branch', 'existing'],
      ...(review ? [['remote', 'add', 'origin', review.url], ['update-ref', review.ref, 'HEAD']] : []))
  }

  // Read the linked checkout's coordinates alongside adjacent Git checks.
  async function location(path, ...queries) {
    if (!run || path === undefined) return batch(...queries)
    const rows = await batch(...queries, ['-C', path, 'rev-parse', '--show-toplevel'], ['-C', path, 'rev-parse', '--absolute-git-dir'])
    const [top, dir] = rows.splice(queries.length)
    assert.equal(top, root + '/' + path)
    assert.ok(dir.startsWith(root + '/.git/worktrees/'))
    return rows
  }
  return { git, batch, location, initialize }
}
