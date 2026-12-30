// Isolated real-9P regression; no pre-existing user fixture is removed.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { compatRoot, fileAt, uncOf, withRoots, wsl } from './share.mjs';
import { load } from './plane.mjs';

// No standalone lib entry. load rejects a request to test the shipped class.
const { WslSkillsProvider, nodeSkillIo } = await load('skills');
const skillAt = (base, relative, name, body) => fileAt(base, relative,
  `\uFEFF---\r\nname: ${name}\r\ndescription: Compatibility fixture\r\n---\r\n${body}`);

await withRoots('skills-real', compatRoot, ['skills', 'outside'], async (scan, linkedRoot) => {
  const root = uncOf(scan);
  const outside = uncOf(linkedRoot);
  const skill = (relative, name, body) => skillAt(root, relative, name, body);
  const control = new AbortController();
  try {
    const provider = new WslSkillsProvider({signal: control.signal, invalidate() {}});
    await skill('.agents/skills/root-check/SKILL.md', 'root-check', 'Root body');
    const nestedFile = await skill('project/.dsh/skills/nested-check/SKILL.md', 'nested-check', 'First character survives');
    await skill('node_modules/trap/.agents/skills/ignored/SKILL.md', 'ignored', 'Never visible');
    await fs.mkdir(path.join(root, 'project/.git'), {recursive: true});
    await fs.mkdir(path.join(root, 'project/src'), {recursive: true});
    // Only the link to the external project can add skills, including its nested project.
    await skillAt(outside, 'linked/.dsh/skills/linked-check/SKILL.md', 'linked-check', 'Reached through a symlink');
    await skillAt(outside, 'linked/nested/.agents/skills/deep-check/SKILL.md', 'deep-check', 'Below a linked project');
    await fs.writeFile(path.join(root, 'notes.md'), 'notes');
    await wsl('ln', '-s', `${linkedRoot}/linked`, `${scan}/linked-project`);
    await wsl('ln', '-s', `${scan}/notes.md`, `${scan}/notes-link`);
    await wsl('ln', '-s', `${compatRoot}/never-created`, `${scan}/broken-link`);
    await wsl('ln', '-s', scan, `${scan}/loop`);

    const all = await provider.list({cwd: root});
    assert.deepEqual(all.map(x => x.name).sort(), ['deep-check', 'linked-check', 'nested-check', 'root-check']);
    const linked = all.find(x => x.name === 'linked-check');
    assert.ok(linked.locator.path.includes('outside-'), `linked skill must be served at its real path: ${linked.locator.path}`);
    assert.equal((await provider.get(linked, {cwd: root})).content, 'Reached through a symlink');
    assert.equal((await provider.get(all.find(x => x.name === 'deep-check'), {cwd: root})).content, 'Below a linked project');
    // Without the distribution fallback the same walk cannot see either link.
    const bare = new WslSkillsProvider({signal: control.signal, invalidate() {}}, {
      readdir: nodeSkillIo.readdir, readFile: nodeSkillIo.readFile, stat: nodeSkillIo.stat,
    });
    assert.deepEqual((await bare.list({cwd: root})).map(x => x.name).sort(), ['nested-check', 'root-check']);
    const nested = await provider.list({cwd: path.join(root, 'project/src')});
    assert.deepEqual(nested.map(x => x.name), ['nested-check']);
    assert.equal((await provider.get(nested[0], {cwd: root})).content, 'First character survives');
    await fs.writeFile(nestedFile, '---\nname: nested-check\ndescription: Changed\n---\nUpdated body');
    assert.equal((await provider.get(nested[0], {cwd: root})).content, 'Updated body');
    assert.deepEqual(await provider.list({cwd: process.cwd()}), []);

    // No directory entry changes. Park discovery so only the 9P mtime poll can notice the edit.
    const watched = new AbortController();
    let invalidations = 0;
    const watcher = new WslSkillsProvider(
      {signal: watched.signal, invalidate() { invalidations += 1; }},
      nodeSkillIo,
      200,
      1_000_000,
    );
    try {
      const published = await watcher.list({cwd: root});
      const target = published.find(x => x.name === 'nested-check');
      assert.ok(target !== undefined, 'the watcher publishes the fixture catalog');
      await fs.writeFile(target.locator.path, '---\nname: nested-check\ndescription: Edited description\n---\nEdited body');
      const deadline = Date.now() + 5_000;
      while (invalidations === 0 && Date.now() < deadline) await delay(100);
      assert.equal(invalidations, 1, 'an edited skill file invalidates exactly once');
      // Unchanged content must not keep invalidating the registry.
      await delay(600);
      assert.equal(invalidations, 1, 'a stable catalog stays quiet');
    } finally {
      watched.abort();
    }
    console.log('PASS real 9P: nested discovery, nearest Git root, pruning, BOM/CRLF/body, live get, Windows exclusion');
    console.log('PASS real 9P: linked-in project + nested project resolved through wsl.exe readlink, file/dangling/loop links ignored');
    console.log('PASS real 9P: an edited skill file invalidates the catalog through the share\u2019s own modification times');
  } finally {
    control.abort();
  }
});
