// Isolated real-distribution regression for the WSL search tools: the `grep` and
// `glob` twins run inside the distribution on GNU grep/find, and the whole
// model-facing contract (framing, caps, footers, cards) is exercised here against
// a fixture no user directory is asked to provide.
import assert from 'node:assert/strict';
import { compatRoot, fileAt, uncOf, withRoots, wsl } from './share.mjs';
import { load } from './plane.mjs';

const { apply } = await load('search');
const BASE_CONFIG = {
  grepMaxMatches: 250,
  grepMaxLineBytes: 2000,
  globMaxResults: 100,
  sampleOverCapGlobResults: false,
  searchMetaMaxBytes: 65536,
  rawOutputMaxBytes: 20_000_000,
  timeoutMs: 30_000,
  wslPath: 'wsl.exe',
};

// Register each configuration separately. A rendered card has to use the
// same presentation metadata that would reach the host.
function register(cwd, config = {}, spillStore) {
  const registry = new Map();
  const warnings = [];
  const tools = {register: tool => registry.set(tool.name, tool)};
  apply({
    get: name => name === 'tools' ? tools : name === 'spillStore' ? spillStore : undefined,
    logger: {warn: message => warnings.push(message)},
  }, {...BASE_CONFIG, ...config});
  function driver(name) {
    const tool = registry.get(name);
    const meta = (args, value) => tool.output.presentationMeta(args, value);
    return {
      call: (args, exec) => tool.execute(args, {
        name: tool.name, agent: {session: {header: {cwd, id: 'search-real'}}}, ...exec,
      }),
      text: (args, value) => tool.output.render(args, value).map(part => part.text).join('\n'),
      meta,
      card: (args, value) => tool.presentResult(args, {meta: meta(args, value)}),
    };
  }
  return {grep: driver('grep'), glob: driver('glob'), names: [...registry.keys()], warnings};
}

await withRoots('search-real', compatRoot, ['search', 'search-outside'], async (root, outside) => {
  const cwd = uncOf(root);
  const file = (relative, content) => fileAt(cwd, relative, content);
  const tools = register(cwd);
  const {grep, glob} = tools;
  assert.deepEqual(tools.names, ['grep', 'glob']);

  // Create in order. Some files share an mtime before the explicit touch calls.
  await file('project/.git/config', 'needle in VCS metadata');
  await file('project/src/alpha.txt', 'first line\nneedle with: a colon\nlast line\n');
  await file('project/src/beta.txt', 'NEEDLE upper case\nneedle two\n');
  await file('project/src/spaced name.txt', 'needle in a spaced file\n');
  await file('project/src/unicode.txt', 'needle \u00fcn\u00efcode \u4e2d\u6587\n');
  await file('project/src/.env', 'needle secret\n');
  await file('project/notes.md', 'needle in markdown\n');
  await file('project/src/long.txt', `needle ${'x'.repeat(4000)}\n`);
  await file('project/src/many.txt', `${Array.from({length: 300}, (_, index) => `needle ${index + 1}`).join('\n')}\n`);
  await file('project/node_modules/pkg/ignored.txt', 'needle in a dependency\n');
  await file('project/.hidden/ignored.txt', 'needle in a hidden directory\n');
  await fileAt(uncOf(outside), 'outside-src/linked.txt', 'needle through an explicit link\n');
  await wsl('ln', '-s', `${outside}/outside-src`, `${root}/project/linked-src`);

  // ── grep: what the model sees ──────────────────────────────────────────────
  const found = await grep.call({pattern: 'needle'});
  const paths = result => [...new Set(result.matches.map(match => match.path))].sort();
  const visible = [
    'project/notes.md',
    'project/src/alpha.txt',
    'project/src/beta.txt',
    'project/src/long.txt',
    'project/src/many.txt',
    'project/src/spaced name.txt',
    'project/src/unicode.txt',
  ];
  assert.deepEqual(paths(found), visible, 'grep searches the workspace and skips hidden files/dirs, node_modules, VCS and in-tree symlinks');
  const colon = found.matches.find(match => match.path === 'project/src/alpha.txt');
  assert.equal(colon.lineNumber, 2, 'line numbers are 1-based');
  assert.equal(colon.line, 'needle with: a colon', 'a colon in the line survives the NUL framing');
  assert.equal(found.matches.find(match => match.path === 'project/src/unicode.txt').line, 'needle \u00fcn\u00efcode \u4e2d\u6587');
  assert.equal((await grep.call({pattern: 'needle', path: 'project/src/beta.txt'})).matches.length, 1);
  const includeFiltered = await grep.call({pattern: 'needle', include: 'alpha.*'});
  assert.equal(includeFiltered.matches.length, 1, `include filter kept ${JSON.stringify(includeFiltered.matches.slice(0, 5))}`);
  const braceFiltered = await grep.call({pattern: 'needle', include: '*.{txt,md}'});
  assert.deepEqual(paths(braceFiltered), visible, 'a braced include expands to one --include per alternative');
  for (const [path, include, count] of [
    ['project', 'src/alpha.*', 1], ['project', 'project/src/alpha.*', 0],
    ['project', '{src/alpha.*,notes.md}', 2], ['project/linked-src', '**/linked.txt', 1],
  ]) {
    const result = await grep.call({pattern: 'needle', path, include});
    assert.equal(result.matches.length, count, path + ' ' + include);
  }
  const pathFiltered = await grep.call({pattern: 'needle', include: 'project/src/alpha.*'});
  assert.deepEqual(pathFiltered.matches.map(match => match.path), ['project/src/alpha.txt'],
    'a path-shaped include is matched against the path relative to the search root');
  assert.equal((await grep.call({pattern: 'needle', path: 'project/linked-src'})).matches.length, 1,
    'a link named as the search target is followed, like rg');
  await assert.rejects(grep.call({pattern: 'needle', path: '/nope-missing'}), error => error.code === 'SEARCH_FAILED');

  // A shell-metacharacter pattern is a regex, never a command: the argv vector
  // reaches bash as positional parameters, so nothing is interpolated.
  await grep.call({pattern: '`touch /tmp/dsh-wsl-search-pwned`'});
  await wsl('test', '!', '-e', '/tmp/dsh-wsl-search-pwned');

  // ── grep: caps, footers, cards and errors ──────────────────────────────────
  const narrowArgs = {pattern: 'needle', include: 'alpha.txt'};
  const rendered = grep.text(narrowArgs, await grep.call(narrowArgs));
  assert.equal(rendered.includes('Line 2: needle with: a colon'), true, rendered);
  const longArgs = {pattern: 'needle', include: 'long.txt'};
  const longRendered = grep.text(longArgs, await grep.call(longArgs));
  const longLine = longRendered.split('\n').find(line => line.startsWith('Line 1: needle xxx'));
  assert.equal(longLine.endsWith('(line truncated)'), true, 'an over-long line is previewed with a marker');
  // The marker is additive (the host suite's own `previewLine`), so the preview
  // BODY is what the byte cap bounds.
  const preview = longLine.replace(/^Line \d+: /, '').replace(' (line truncated)', '');
  assert.equal(Buffer.byteLength(preview, 'utf8') <= 2000, true);

  const cappedMeta = grep.meta({pattern: 'needle'}, found);
  assert.equal(cappedMeta.shape, 'matches');
  assert.equal(cappedMeta.truncated, true, '300 matches exceed the 250 inline cap');
  assert.equal(cappedMeta.total, found.matches.length);
  const cappedText = grep.text({pattern: 'needle'}, found);
  assert.equal(cappedText.startsWith(`Found 250 of ${found.matches.length} matches`), true, cappedText.slice(0, 40));
  assert.equal(cappedText.includes('The complete result could not be saved'), true);
  assert.equal(tools.warnings.some(message => /result not saved/.test(message)), true,
    'a capped result reports the missing spill backend instead of failing');
  // With a spill backend the capped result is recoverable, exactly as on the host.
  const spilled = register(cwd, {}, {
    saveText: async save => ({locator: `spill://probe/${save.suggestedName}`, retrievalHint: 'Read it with the read tool.'}),
  });
  const spilledValue = await spilled.grep.call({pattern: 'needle'});
  assert.equal(spilledValue.spill.locator, 'spill://probe/grep-results.txt');
  assert.equal(spilled.grep.text({pattern: 'needle'}, spilledValue)
    .includes('Full grep result stored at: spill://probe/grep-results.txt'), true);
  assert.deepEqual(spilled.warnings, []);
  const narrowCard = grep.card(narrowArgs, await grep.call(narrowArgs));
  assert.deepEqual(narrowCard, {
    card: 'search',
    shape: 'matches',
    files: [{path: 'project/src/alpha.txt', matches: [{lineNumber: 2, line: 'needle with: a colon'}]}],
    truncated: false,
    total: 1,
  }, 'the completed call projects a search card from its metadata');
  assert.equal(grep.card({pattern: 'needle'}, found).truncated, true);
  assert.equal(grep.text({pattern: 'nothing-matches-this'}, await grep.call({pattern: 'nothing-matches-this'})), 'No matches found');

  await assert.rejects(grep.call({pattern: '(unclosed'}), error => error.code === 'SEARCH_INVALID_PATTERN');
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(grep.call({pattern: 'needle'}, {signal: abort.signal}), error => error.code === 'SEARCH_ABORTED');
  await assert.rejects(grep.call({pattern: 'x', include: '*.ts,!*.js'}), /negation|list|include/i);

  // ── glob: listing, order, caps ─────────────────────────────────────────────
  // Distinct modification times: ripgrep's `--sort=modified` is oldest first.
  await wsl('touch', '-d', '4 hours ago', `${root}/project/src/beta.txt`);
  await wsl('touch', '-d', '3 hours ago', `${root}/project/src/alpha.txt`);
  await wsl('touch', '-d', '2 hours ago', `${root}/project/src/spaced name.txt`);
  const listing = await glob.call({pattern: '**/*.txt'});
  assert.equal(listing.root, '.');
  assert.deepEqual(listing.paths, [
    'project/src/beta.txt',
    'project/src/alpha.txt',
    'project/src/spaced name.txt',
    'project/src/unicode.txt',
    'project/src/long.txt',
    'project/src/many.txt',
    'project/node_modules/pkg/ignored.txt',
    'project/.hidden/ignored.txt',
  ], 'hidden and ignored files are listed (like rg --no-ignore --hidden), VCS metadata and in-tree symlinks are not');
  assert.equal(glob.text({pattern: '**/*.txt'}, listing), listing.paths.join('\n'));

  const basename = await glob.call({pattern: '*.txt', path: 'project/src'});
  assert.equal(basename.root, 'project/src');
  assert.equal(basename.paths.length, 6);
  assert.equal(basename.paths.every(value => value.startsWith('project/src/')), true);
  const outsideWorkdir = await glob.call({pattern: '*.txt', path: outside});
  assert.equal(outsideWorkdir.root.startsWith('/'), true, 'a root outside the workdir is absolute');
  assert.deepEqual(outsideWorkdir.paths, [`${outside}/outside-src/linked.txt`]);
  assert.equal(glob.text({pattern: '**/*.txt'}, {root: '.', paths: []}), 'No files found');
  assert.equal(glob.card({pattern: '**/*.txt'}, listing).shape, 'paths');

  const small = register(cwd, {globMaxResults: 3});
  const smallPage = await small.glob.call({pattern: '**/*.txt'});
  const smallText = small.glob.text({pattern: '**/*.txt'}, smallPage);
  assert.equal(smallText.endsWith('(Showing 3 of 8 paths. The complete result could not be saved; narrow pattern or path to see more.)'), true, smallText);
  assert.equal(small.glob.card({pattern: '**/*.txt'}, smallPage).truncated, true);
  assert.equal(small.glob.card({pattern: '**/*.txt'}, smallPage).total, 8);

  // Explicit dot-files override the directory search's hidden-file filter.
  await file('project/src/.env', 'needle in an explicitly named dot-file\n');
  assert.deepEqual(
    (await grep.call({pattern: 'needle', path: 'project/src/.env'})).matches.map(match => match.path),
    ['project/src/.env'],
    'a dot-file named as the target is searched',
  );
  assert.equal(
    (await grep.call({pattern: 'needle'})).matches.some(match => match.path === 'project/src/.env'),
    false,
    'a directory search still skips dot-files',
  );

  // `find` reports a target it cannot read through its exit status; that must not
  // look like an empty directory.
  await assert.rejects(glob.call({pattern: '*', path: '/nope-missing'}), error => error.code === 'SEARCH_FAILED');
  await assert.rejects(glob.call({pattern: '*', path: '/nope-missing'}), /No such file or directory/);
  // A file target is a legitimate one-entry listing.
  assert.deepEqual((await glob.call({pattern: '*.txt', path: 'project/src/beta.txt'})).paths, ['project/src/beta.txt']);

  // A newline splits wsl.exe arguments. Use scripts in the disposable
  // outside root so two runs cannot overwrite one another's scripts.
  const oddDir = `${outside}/odd\nname-dir`;
  const script = `${outside}/make-odd.sh`;
  const quote = path => "'" + path.replaceAll("'", "'\\''") + "'";
  await fileAt(uncOf(outside), 'make-odd.sh', [
    '#!/bin/sh',
    `mkdir -p ${quote(oddDir)}`,
    `printf 'needle inside an odd directory name\\n' > ${quote(oddDir + '/inner.txt')}`,
    '',
  ].join('\n'));
  try {
    await wsl('sh', script);
    const oddGlob = await glob.call({pattern: '**/*.txt', path: oddDir});
    assert.equal(oddGlob.root, oddDir, 'the resolved root survives a newline in its name');
    assert.deepEqual(oddGlob.paths, [`${oddDir}/inner.txt`]);
    assert.deepEqual(
      (await grep.call({pattern: 'needle', path: oddDir})).matches.map(match => match.path),
      [`${oddDir}/inner.txt`],
    );
  } finally {
    await fileAt(uncOf(outside), 'clean-odd.sh', `#!/bin/sh\nrm -rf ${quote(oddDir)} ${quote(script)}\n`);
    await wsl('sh', `${outside}/clean-odd.sh`);
  }

  // A Windows drive path means the same tree the file tools open, via /mnt.
  const drive = process.env.WSL_COMPAT_DRIVE_PATH ?? 'D:\\ProgramData\\dsh-wsl-workspace\\tests';
  const viaDrive = await glob.call({pattern: '*.ts', path: drive});
  assert.equal(viaDrive.paths.some(path => path.endsWith('wsl-search.test.ts')), true,
    `a Windows path searches its /mnt form: ${JSON.stringify(viaDrive.paths.slice(0, 3))}`);

  // A cooperative timeout is an abort, not a provider failure.
  const impatient = register(cwd, {timeoutMs: 1});
  await assert.rejects(impatient.grep.call({pattern: 'needle'}), error => error.code === 'SEARCH_ABORTED');

  // Raw-output overflow: the in-distro cap is honoured and reported as such.
  const tight = register(cwd, {rawOutputMaxBytes: 120});
  await assert.rejects(tight.grep.call({pattern: 'needle'}), error => error.code === 'SEARCH_RAW_OUTPUT_OVERFLOW');

  console.log('PASS real distribution: grep framing/caps/errors, glob listing/order/caps, argv never shell-parsed');
  console.log('PASS real distribution: explicit dot-file targets, unreadable roots, odd root names, /mnt paths, abort + overflow');
});
