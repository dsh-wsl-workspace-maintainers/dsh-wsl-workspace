// Real-9P regression for the WSL filesystem backend: Linux symlinks resolve
// through the distribution, writes are fenced by the file policy, and the two
// compose (a link out of the workspace is an outside write).
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Context } from '@deepseek-ai/cordis';
import { load } from './plane.mjs';
import { distro, uncOf, withRoots, wsl } from './share.mjs';
// Only fs is under test. joinUnc is fixture glue with no separate lib entry.
import { joinUnc } from '../../src/shared/paths.ts';

const { WslFileSystem } = await load('fs');

/** The backend with an injected policy, so no host service is needed. */
class PolicyFileSystem extends WslFileSystem {
  constructor(ctx, cwd, policy) {
    super(ctx, {cwd, diffBasisMaxBytes: 1024 * 1024});
    this.policy = policy;
  }
  sandboxPolicy() {
    return this.policy;
  }
}

const codeOf = async promise => {
  try { await promise; return 'resolved'; } catch (error) { return String(error?.code ?? error?.message); }
};

// The platform temp allowance would mask an outside write under /tmp.
const home = (await wsl('printenv', 'HOME')).stdout.trim();
await withRoots('fs-real', home, ['.dsh-wsl-fs'], async rootLinux => {
  const wsLinux = `${rootLinux}/ws`;
  const outsideLinux = `${rootLinux}/outside`;
  const ws = uncOf(wsLinux);
  const outside = uncOf(outsideLinux);
  const file = new PolicyFileSystem(new Context(), ws, {mode: 'workspace-write', workspaceRoot: ws});
  await wsl('mkdir', '-p', `${wsLinux}/sub`, `${outsideLinux}/dir`);
  await fs.writeFile(`${outside}\\real.txt`, 'outside body\n');
  await fs.writeFile(`${outside}\\dir\\nested.txt`, 'nested body\n');
  await fs.writeFile(`${ws}\\inside.txt`, 'inside body\n');
  for (const [link, target] of [
    ['link-file', `${outsideLinux}/real.txt`],
    ['link-dir', `${outsideLinux}/dir`],
    ['link-dangling', `${wsLinux}/new-from-link.txt`],
    ['link-out-dangling', `${rootLinux}/never-created.txt`],
    ['link-inside', `${wsLinux}/inside.txt`],
    ['link-chain', `${wsLinux}/link-file`],
  ]) await wsl('ln', '-s', target, `${wsLinux}/${link}`);

  // 1. A link resolves to its real target, so reads work through it.
  const linked = await file.resolve(`${ws}\\link-file`);
  assert.equal(linked.displayPath, `${outsideLinux}/real.txt`, `display path: ${linked.displayPath}`);
  assert.equal(String(linked.targetKey).toLowerCase(), `${outside}\\real.txt`.toLowerCase(), `target key: ${linked.targetKey}`);
  assert.equal(await file.readText(linked), 'outside body\n');
  assert.equal(await file.readText(await file.resolve(`${ws}\\link-chain`)), 'outside body\n');
  assert.equal(await file.readText(await file.resolve(`${ws}\\link-dir\\nested.txt`)), 'nested body\n');
  assert.ok(await file.lstat(`${ws}\\link-file`) !== undefined, 'lstat must describe a link target');

  // 2. Writing through a dangling link creates the target and keeps the link.
  const dangling = await file.resolve(`${ws}\\link-dangling`);
  assert.equal(dangling.displayPath, `${wsLinux}/new-from-link.txt`);
  await file.writeText(dangling, 'created through the link\n');
  assert.equal((await wsl('cat', `${wsLinux}/new-from-link.txt`)).stdout, 'created through the link\n');
  assert.equal((await wsl('readlink', `${wsLinux}/link-dangling`)).stdout.trim(), `${wsLinux}/new-from-link.txt`);
  // ... and a dangling link whose target is OUTSIDE the workspace is denied,
  // because the policy fences the resolved target, not the link.
  assert.equal(
    await codeOf(file.writeText(await file.resolve(`${ws}\\link-out-dangling`), 'escape\n')),
    'FS_SANDBOX_DENIED',
  );

  // 3. A link inside the workspace writes through to its inside target.
  const inside = await file.resolve(`${ws}\\link-inside`);
  await file.writeText(inside, 'rewritten\n');
  assert.equal(await fs.readFile(`${ws}\\inside.txt`, 'utf8'), 'rewritten\n');
  assert.equal((await wsl('readlink', `${wsLinux}/link-inside`)).stdout.trim(), `${wsLinux}/inside.txt`);

  // 4. The policy sees the REAL path: a link out of the workspace is denied.
  assert.equal(await codeOf(file.writeText(linked, 'escape\n')), 'FS_SANDBOX_DENIED');
  assert.equal(await fs.readFile(`${outside}\\real.txt`, 'utf8'), 'outside body\n');

  // 5. The distribution's own /tmp is writable (the WSL analogue of the
  //    platform temp allowance); a drive path outside the workspace is not.
  await withRoots('fs-real', '/tmp', ['dsh-wsl-fs'], async scratch => {
    const temp = `${scratch}/dsh-wsl-fs-real.txt`;
    await file.writeText(await file.resolve(joinUnc(distro, temp)), 'temp\n');
    assert.equal((await wsl('cat', temp)).stdout, 'temp\n');
    assert.equal(await codeOf(file.writeText(await file.resolve(`${outside}\\escape.txt`), 'no\n')), 'FS_SANDBOX_DENIED');
  });

  console.log('PASS real 9P fs: link -> real path, read/write through links, dangling-link create, link preserved,');
  console.log('PASS real 9P fs: policy fences the resolved target (outside link denied), distro /tmp allowed');
});
