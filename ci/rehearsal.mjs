// Rehearsal-only adapter. All GitHub metadata comes from the live runner
// and API. This branch has no tag and cannot invoke the publication jobs.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { fingerprint, decide } from './preflight.mjs'

const env = process.env
const repo = 'dsh-wsl-workspace-maintainers/dsh-wsl-workspace'
const names = ['rehearsal/fast-0716-0101-1101', 'rehearsal/miss-0716-0101-1101']
const branch = env.GITHUB_REF_NAME
const tag = 'v0.7.16-drill.101.1101'
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const emit = (k, v) => appendFileSync(env.GITHUB_OUTPUT, k + '=' + v + '\n')
const summary = text => appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n')
const action = process.argv[2]
assert.ok(names.includes(branch))
assert.equal(env.GITHUB_EVENT_NAME, 'push')
assert.equal(env.GITHUB_REPOSITORY, repo)
assert.equal(env.GITHUB_REF_TYPE, 'branch')
assert.equal(env.GITHUB_REF, 'refs/heads/' + branch)
assert.equal(env.GITHUB_SHA, sha)
assert.equal(env.GITHUB_WORKFLOW_SHA, sha)
assert.equal(env.GITHUB_WORKFLOW_REF, repo + '/.github/workflows/rehearsal.yml@' + env.GITHUB_REF)
assert.equal('v' + JSON.parse(readFileSync('package.json')).version, tag)
const digest = fingerprint(sha)
if (action === 'bind') {
  assert.equal(branch, names[1])
  assert.equal(env.TARGET_SHA, sha)
  emit('digest', digest)
} else {
  assert.ok(['select', 'confirm'].includes(action))
  assert.equal(env.RELEASE_TAG, tag)
  const ctx = { sha, digest, tag, repo, repoId: Number(env.GITHUB_REPOSITORY_ID) }
  const get = async path => {
    const response = await fetch('https://api.github.com/repos/' + repo + '/' + path, {
      signal: AbortSignal.timeout(20000), redirect: 'error',
      headers: { Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json' },
    })
    console.log(path.split('?')[0], response.status)
    if (!response.ok) throw Error('Actions evidence unavailable')
    return response.json()
  }
  if (action === 'confirm') {
    assert.equal(branch, names[0])
    assert.match(env.EXPECTED_RUN, /^[1-9][0-9]*$/)
    const confirmed = await decide(ctx, get, env.EXPECTED_RUN)
    assert.equal(confirmed, env.EXPECTED_RUN)
    emit('confirmed', confirmed)
    summary('Read-only final confirmation of run ' + confirmed + ' for ' + sha + '.')
  } else {
    const verified = await decide(ctx, get)
    assert.match(verified, /^[1-9][0-9]*$/, 'Positive control must pass against GitHub')
    let receipt = verified
    if (branch === names[1]) {
      // Modify only this disposable planner. The fallback checks out the clean SHA.
      writeFileSync('lib/extra-rehearsal-input.txt', 'mismatch', { flag: 'wx' })
      const changed = fingerprint(sha)
      assert.notEqual(changed, digest)
      receipt = await decide({ ...ctx, digest: changed }, get)
      assert.equal(receipt, '')
      await assert.rejects(decide({ ...ctx, digest: changed }, get, verified), /changed or expired/)
      summary('Changed package fingerprint rejected at selection and confirmation. Full run required.')
    }
    emit('receipt', receipt)
    emit('verified', verified)
    summary('Positive control ' + verified + ' on ' + sha + ', SHA-256 ' + digest + '.')
  }
}
