import { test } from 'node:test'
import assert from 'node:assert/strict'
import { denyRunCodeOn9p, isWsl9pRoot } from '../../src/host/wsl-run-code-guard.ts'

const runCode = { name: 'run_code', arguments: {} }
const policy = (mode, workspaceRoot) => ({ mode, workspaceRoot })

test('only WSL 9P roots are classified as ACL-incompatible', () => {
  assert.equal(isWsl9pRoot('\\\\wsl.localhost\\Ubuntu\\home\\ruler\\project'), true)
  assert.equal(isWsl9pRoot('\\\\wsl$\\Ubuntu\\home\\ruler\\project'), true)
  assert.equal(isWsl9pRoot('\\\\server\\share\\project'), false)
  assert.equal(isWsl9pRoot('D:\\Temp\\project'), false)
})

// @risk S-HOST/run-code-guard rep=mode:workspace-write role=assert
test('the guard refuses only workspace-write on a WSL 9P root', () => {
  const root = '\\\\wsl.localhost\\Ubuntu\\home\\ruler\\project'
  const refusal = denyRunCodeOn9p(runCode, policy('workspace-write', root))
  assert.equal(typeof refusal, 'string')
  assert.match(refusal, /GetNamedSecurityInfoW/)
  assert.match(refusal, /read-only/)
  assert.match(refusal, /danger-full-access/)
})

test('other tools, modes, roots and escalated calls pass through', () => {
  const root = '\\\\wsl.localhost\\Ubuntu\\home\\ruler\\project'
  const cases = [
    [{ name: 'bash', arguments: {} }, policy('workspace-write', root)],
    [runCode, undefined],
    [runCode, policy('read-only', root)],
    [runCode, policy('danger-full-access', root)],
    [runCode, policy('workspace-write', 'D:\\Temp\\project')],
    [runCode, policy('workspace-write', '\\\\server\\share\\project')],
    [{ name: 'run_code', arguments: { sandbox_permissions: 'workspace-write' } }, policy('workspace-write', root)],
  ]
  for (const [exec, resolved] of cases) assert.equal(denyRunCodeOn9p(exec, resolved), undefined)
})
