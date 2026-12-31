// Exercise the policy seam with real writes. Keep the workspace and its
// sibling outside tmpdir: the host always allows its temp area. Real 9P
// symlink behavior belongs to scripts/compatibility/fs-real.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { WslFileSystem, type SandboxPolicyLike } from '../src/fs.ts'

class PolicyFileSystem extends WslFileSystem {
  policy?: SandboxPolicyLike
  protected override sandboxPolicy() { return this.policy }
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise
    return 'resolved'
  } catch (error) {
    return String((error as { code?: unknown }).code ?? (error as Error).message)
  }
}

type Area = 'workspace' | 'outside' | 'temp'
type Expectation = { write: string } | { deny: 'edit' | 'write' }
function check(title: string, mode: string | undefined, area: Area, name: string, expected: Expectation) {
  test(title, async t => {
    const base = await mkdtemp(join(process.cwd(), '.fs-policy-'))
    t.after(() => rm(base, { recursive: true, force: true }))
    const dirs = { workspace: join(base, 'workspace'), outside: join(base, 'outside'), temp: tmpdir() }
    await mkdir(dirs.workspace)
    await mkdir(dirs.outside)
    const fs = new PolicyFileSystem(new Context(), { cwd: dirs.workspace, diffBasisMaxBytes: 1024 * 1024 })
    if (mode) fs.policy = { mode, workspaceRoot: dirs.workspace }
    const file = join(dirs[area], name)
    if (area === 'temp') t.after(() => rm(file, { force: true }))

    const target = await fs.resolve(file)
    if ('write' in expected) {
      await fs.writeText(target, expected.write)
      assert.equal(await readFile(file, 'utf8'), expected.write)
    } else {
      const action = expected.deny === 'edit'
        ? fs.editText(target, { oldText: 'a', newText: 'b' } as never)
        : fs.writeText(target, 'nope\n')
      assert.equal(await codeOf(action), 'FS_SANDBOX_DENIED')
    }
  })
}

check('workspace-write allows a write inside the workspace',
  'workspace-write', 'workspace', 'notes.txt', { write: 'inside\n' })
check('workspace-write denies a write outside the workspace',
  'workspace-write', 'outside', 'escape.txt', { deny: 'write' })
check('read-only denies writes inside the workspace too',
  'read-only', 'workspace', 'notes.txt', { deny: 'write' })
check('danger-full-access allows a write outside the workspace',
  'danger-full-access', 'outside', 'allowed.txt', { write: 'outside\n' })
check('a deployment without a policy service fences nothing',
  undefined, 'outside', 'unfenced.txt', { write: 'unfenced\n' })
check('an edit outside the workspace is denied as well',
  'workspace-write', 'outside', 'escape.txt', { deny: 'edit' })
check('the platform temp area stays writable, as the host policy promises',
  'workspace-write', 'temp', `dsh-wsl-temp-${process.pid}.txt`, { write: 'temp\n' })
