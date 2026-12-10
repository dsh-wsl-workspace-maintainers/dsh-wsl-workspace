/**
 * The regression locks: what each probe's readings are supposed to say.
 *
 * Every entry names the probe, the JSON line id it checks, and the fields that must hold. A field can
 * be an exact value, a `{ match }` regular expression, a `{ oneOf }` set, or `'truthy'`. The runner
 * turns a mismatch into a failure, so this file is what makes the measurements below into locks
 * rather than a report.
 *
 * Timing fields are deliberately ranges: a measurement that must be "under a second" is a contract;
 * "564 ms" is a reading on one machine.
 */
export const CHECKS = {
  'exec-boundary.mjs': [
    { id: 'argv', expect: { code: 0 }, contains: ['[a b]', '[$HOME]', '[]', '[trail ]'] },
    { id: 'newline', expect: { code: 7, lines: 2 } },
    { id: 'stdin', expect: { code: 0 } },
    { id: 'exit', expect: { signal: null }, where: { script: 'kill -9 $$' }, fields: { code: 9 } },
    { id: 'exit', expect: { code: 9 }, where: { script: 'exit 9' } },
    { id: 'exit', expect: { code: 137 }, where: { script: 'exit 137' } },
    { id: 'cjk', expect: { chars: 1000, bytes: 3000 } },
    { id: 'nul', expect: { bytes: 3, hex: '610062' } },
    { id: 'env', expect: { bare: '[]', named: '[bar]', translated: '[/mnt/c/Temp]' } },
    { id: 'cd', expect: { code: 0, out: '/tmp' }, where: { dir: '/tmp' } },
    { id: 'cd', expect: { code: 0, out: '/mnt/c/Windows' }, where: { dir: 'C:\\Windows' } },
    { id: 'cd', expect: { code: 0, out: '/' }, where: { dir: '/nope' } },
    { id: 'cd', expect: { code: 4294967295 }, where: { dir: 'C:\\nope' } },
    { id: 'timeout', expect: { killed: true, survivors: '0' } },
  ],

  'session-frame.mjs': [
    { id: 'bootstrap', expect: { status: 0 } },
    { id: 'echo', expect: { status: 0, stdout: 'hi\n' } },
    { id: 'stdin', expect: { status: 0, stdout: 'hello\nworld\n' } },
    { id: 'multiline', expect: { status: 1, stdout: 'one\ntwo\n' } },
    { id: 'long-command', expect: { status: 0, stdout: '200000' } },
    { id: 'cjk', expect: { chars: 1000, bytes: 3000 } },
    { id: 'exit-shell', expect: { status: null }, notNull: ['exited'] },
  ],

  'discovery-share.mjs': [
    { id: 'list-distros', expect: { code: 0, utf16: true } },
    { id: 'missing-distro', expect: { code: 4294967295, onStdout: true, stderrBytes: 0 } },
    { id: 'execfile-enoent', expect: { code: 'ENOENT' } },
    { id: 'execfile-maxbuffer', expect: { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' } },
    { id: 'share-trailing-space', expect: { code: 0, out: 'C' } },
    { id: 'node-fs', expect: { ok: false, code: 'ERR_INVALID_ARG_VALUE' }, where: { label: 'nul' } },
  ],

  'unc-names.mjs': [
    { id: 'read', expect: { ok: true }, where: { label: 'plain' } },
    { id: 'read', expect: { ok: true }, where: { label: 'trailing-space' } },
    { id: 'read', expect: { ok: false, code: 'ENOENT' }, where: { label: 'one-backslash' } },
    { id: 'read', expect: { ok: true }, where: { label: 'real-newline' } },
    { id: 'read', expect: { ok: false, code: 'ENOENT' }, where: { label: 'file-case-flipped' } },
    { id: 'distro-case-upper', expect: { ok: true } },
  ],

  'gaps.mjs': [
    { id: 'concurrent-exec', expect: { a: 'A', b: 'B' } },
    { id: 'double-frame', expect: { first: { status: 0, out: 'one\n' }, second: { status: 0, out: 'two\n' } } },
    { id: 'user', expect: { code: 0, out: 'root 0' }, where: { user: 'root' } },
    { id: 'user', expect: { code: 4294967295 }, where: { user: 'nope_9c1f' } },
    { id: 'cwd-unc', expect: { code: 0, out: 'ok' } },
    { id: 'path-fallback', expect: { ok: true } },
    { id: 'distro-guard', expect: { threw: true }, where: { name: '../x' } },
    { id: 'distro-guard', expect: { threw: false }, where: { name: 'a b' } },
  ],

  'integration.mjs': [
    { id: 'shell-seam-shape', expect: { execute: 'function', resolve: 'function', run: 'function', start: 'function' } },
    { id: 'guard-missing', expect: { outcome: 'refused' } },
    { id: 'guard-existing', expect: { outcome: 'spawn reached' } },
    { id: 'guard-login-shell-skipped', expect: { outcome: 'spawn reached' } },
    { id: 'mount-as-shipped', expect: { ok: true, applyRan: false, warns: 0 } },
    { id: 'mount-inject-dropped', expect: { ok: true, applyRan: true, warns: 1 } },
  ],

  'chain2-jobs.mjs': [
    { id: 'job-request', expect: { onExpiry: 'none', started: 1, sources: 2 } },
    { id: 'job-cancel', expect: { killed: true } },
    { id: 'job-explicit-workdir', expect: { workdir: '/tmp' } },
    { id: 'job-stdin', expect: { stdin: 'hello' } },
    { id: 'job-no-jobs', expect: { threw: true } },
    { id: 'job-no-shell', expect: { threw: true } },
    { id: 'job-pre-aborted', expect: { threw: true, name: 'AbortError' } },
    { id: 'job-cwd-guard', expect: { threw: true, jobsCreated: 0 } },
  ],

  'chain3-9.mjs': [
    { id: 'guard-root', expect: { '9p-unc': true, '9p-legacy': true, smb: false, drive: false } },
    { id: 'guard-deny-write-9p', expect: { refused: true } },
    { id: 'guard-allow-readonly', expect: { refused: false } },
    { id: 'guard-allow-drive', expect: { refused: false } },
    { id: 'guard-other-tool', expect: { refused: false } },
    { id: 'grep-basic', expect: { matches: 3, newlineNameIntact: true } },
    { id: 'grep-bad-pattern', expect: { threw: true, name: 'SearchError' } },
    { id: 'grep-pre-aborted', expect: { threw: true, name: 'SearchError' } },
    { id: 'grep-absent-dir', expect: { threw: true } },
  ],

  'chain4-5.mjs': [
    { id: 'image-io', expect: { resolved: 1, statted: 1, readCap: 2000000, saved: { mediaType: 'image/png', name: 'pic.png' } } },
    { id: 'image-no-fs', expect: { ok: false } },
    { id: 'image-no-attachments', expect: { ok: false } },
    { id: 'terminal-spawn-request', expect: { request: { type: 'wsl' } } },
    { id: 'terminal-no-service', expect: { ok: false } },
    { id: 'terminal-no-owner', expect: { ok: false } },
  ],

  'chain7-10.mjs': [
    { id: 'fs-construct', expect: { ok: true } },
    { id: 'fs-read', expect: { type: 'file', bytes: 'hello fs' } },
    { id: 'fs-absent', expect: { stat: 'undefined' } },
    { id: 'materialize', expect: { applyRan: true } },
  ],

  'chain8-dispatch.mjs': [
    { id: 'route-registered', expect: { count: 1, kind: 'exact' } },
    { id: 'describe', expect: { status: 200 }, contains: ['wslConnectionCheck', 'variantStatus'] },
    { id: 'check-exists', expect: { status: 200, body: { ok: true, value: { exists: true, isDirectory: true } } } },
    { id: 'check-absent', expect: { status: 200, body: { ok: true, value: { exists: false, isDirectory: false } } } },
    { id: 'check-bad-distro', expect: { status: 200, body: { ok: false } } },
    { id: 'check-bad-path', expect: { status: 200, body: { ok: false } } },
    { id: 'conn-check', expect: { status: 200, body: { ok: true } } },
    { id: 'unknown-method', expect: { status: 200, body: { ok: false } }, contains: ['unknown method'] },
  ],

  'chain10-materialize.mjs declaration': [
    { id: 'declaration-mode', expect: { registered: 1, registeredId: 'wsl-standard', registeredPlugins: 2, status: { state: 'ok', produced: 1, sources: 1, failed: 0 } } },
  ],
  'chain10-materialize.mjs directory': [
    { id: 'directory-mode', expect: { written: ['wsl-standard'], writtenHasComposition: true, status: { state: 'ok', produced: 1 } } },
  ],

  'L2-stdin-cleanup.mjs': [
    { id: 'normal-stdin', expect: { stdout: 'hello-normal', leaked: undefined, dispose: 'ok' } },
    { id: 'killed-stdin', expect: { modeDuring: '-rw-------', leaked: false, fileExistedDuringCommand: true, dispose: 'ok' } },
  ],

  'L2-stdin-timeout.mjs': [
    { id: 'timeout-run', expect: { timedOut: true, aborted: false } },
    { id: 'timeout-cleanup', expect: { leaked: false } },
  ],

  'L2-extended.mjs': [
    { id: 'cancel-then-reuse', expect: { cancelled: { aborted: true, timedOut: false }, after: { stdout: 'after-cancel', exitCode: 0 } } },
    { id: 'timeout-then-reuse', expect: { slow: { timedOut: true }, after: { stdout: 'after-timeout' } } },
    { id: 'parallel-stdin', expect: { a: 'session-A', b: 'session-B', before: '0', during: '0', after: '0' } },
  ],

  'L3-tools.mjs': [
    { id: 'host', expect: { ok: true, bridge: true } },
    { id: 'create', expect: { status: 200, ok: true } },
    { id: 'bash-pwd', expect: { ok: true }, contains: ['Linux'] },
    { id: 'bash-persistence', expect: { ok: true }, contains: ['l3-ok'] },
    { id: 'bash-stdin', expect: { ok: true }, contains: ['hello-l3'] },
    { id: 'bash-cancel', expect: { ok: false }, contains: ['TIMEOUT'] },
    { id: 'grep', expect: { ok: true }, contains: ['root'] },
    { id: 'read-image', expect: { ok: false }, contains: ['TOOL_NOT_ALLOWED'] },
    { id: 'close', expect: { status: 200, ok: true } },
  ],

  'L3-session-tools.mjs': [
    { id: 'create', expect: { ok: true } },
    { id: 'prompt', expect: { status: 200, ok: true, ended: true, assistantResponded: true } },
    { id: 'terminal-marker', expect: { ok: true, value: 'l3-terminal-ok' } },
    { id: 'image-answer', expect: { ok: true, value: '2x2' } },
    { id: 'turn-face', expect: { ok: true } },
  ],

  'preset-surface.mjs': [
    { id: 'persona-fields', expect: { fields: { prefix: true, text: true, suffix: true }, completeSkipped: true, completePreserved: true } },
    { id: 'persona-placeholder', expect: { appendedSentenceHasTemplateGroup: false, modelPlaceholderPreserved: true } },
    { id: 'delegation-window', expect: { kept: true, dropped: false, gate: { '0.2.1-rc.5': true, '0.2.2-alpha.1': true, '0.2.2-alpha.2': false, '0.2.2-rc.5': false, unreadable: true, malformed: true } } },
    { id: 'archive-candidates', expect: { fromArgv: true, unique: true } },
    { id: 'host-identify', expect: { identified: true, fromArgv: true } },
    { id: 'bare-imports', expect: { unknown: [] } },
    { id: 'package-deps', expect: { jsYaml: '^4.3.2', pinnedTo4: true } },
    { id: 'jobs-producer', expect: { withJobs: true, withoutJobs: false } },
    { id: 'declarations', expect: { ok: true, wslPresent: 4 } },
    { id: 'wsl-variant', where: { variant: 'wsl-standard' }, expect: { present: true, duplicateEntries: 0, personaRow: true, personaSentence: 1, cwdPlaceholder: false, imageRows: 1 } },
    { id: 'wsl-variant', where: { variant: 'wsl-ptc' }, expect: { present: true, duplicateEntries: 0, personaRow: true, personaSentence: 1, cwdPlaceholder: false, imageRows: 1 } },
    { id: 'wsl-variant', where: { variant: 'wsl-minimal' }, expect: { present: true, duplicateEntries: 0, personaRow: true, personaSentence: 0, personaComplete: true, imageRows: 1 } },
    { id: 'wsl-variant', where: { variant: 'wsl-cordis' }, expect: { present: true, duplicateEntries: 0, personaRow: true, personaSentence: 1, cwdPlaceholder: false, imageRows: 1 } },
    { id: 'delegation-live', expect: { allMatch: true, variantRows: { 'wsl-standard': 3, 'wsl-ptc': 3, 'wsl-minimal': 0, 'wsl-cordis': 3 } } },
  ],

  'equivalence.mjs': [
    { id: 'argv', expect: { verdict: 'broken', boundary: { passBytes: 32700, failBytes: 32750 } } },
    { id: 'argv:empty', expect: { equal: true, recvCount: 1, recvBytes: 0 } },
    { id: 'argv:all-safe', expect: { sentCount: 12, recvCount: 12, equal: true } },
    { id: 'argv:nul', expect: { spawnRejected: true, nodeCode: 'ERR_INVALID_ARG_VALUE', equal: false } },
    { id: 'argv:huge-32700', expect: { spawnRejected: false, equal: true } },
    { id: 'argv:huge-32750', expect: { spawnRejected: true, nodeCode: 'ENAMETOOLONG' } },
    { id: 'timeout', expect: { verdict: 'broken', zeroUnset: true, timedOutAll: true } },
    { id: 'timeout:0ms#1', expect: { killed: false, exitCode: 0, stdout: 'done' } },
    { id: 'timeout:1ms#1', expect: { timedOut: true, started: false } },
    { id: 'timeout:800ms#1', expect: { timedOut: true } },
    { id: 'encoding', expect: { verdict: 'broken' }, contains: ['parity >= 0.9 && density >= 0.1'] },
    { id: 'encoding:utf8-one-nul', expect: { chosenEncoding: 'utf8', mojibake: false, matches: true } },
    { id: 'encoding:utf8-nul-odd-aligned', expect: { chosenEncoding: 'utf16le', mojibake: true } },
    { id: 'encoding:utf8-nul-even-aligned', expect: { chosenEncoding: 'utf8', mojibake: false } },
    { id: 'encoding:utf16-bom', expect: { chosenEncoding: 'utf16le', mojibake: false } },
    { id: 'encoding:utf16-cjk', expect: { chosenEncoding: 'utf8', mojibake: true } },
    { id: 'encoding:real-wsl-list', expect: { chosenEncoding: 'utf16le', mojibake: false } },
    { id: 'directory', expect: { verdict: 'broken', silentFallbacks: ['nope-linux'] } },
    { id: 'directory:relative-dot', expect: { exitCode: 4294967295, failure: 'rejected-invalidarg' } },
    { id: 'directory:nope-linux', expect: { exitCode: 0, pwd: '/', failure: 'silent-fallback' } },
    { id: 'directory:nope-drive', expect: { exitCode: 4294967295, failure: 'rejected' } },
    { id: 'directory:tilde', expect: { expanded: true, landingMatchesAssumed: true } },
    { id: 'directory:linux-tmp', expect: { pwd: '/tmp', exitCode: 0 } },
    { id: 'directory:drive-c', expect: { pwd: '/mnt/c/Windows' } },
  ],

  'domains.mjs': [
    { id: 'p1.exec-max', expect: { dim: 'P1', left: { outcome: 'accepted' }, at: { outcome: 'spawn-error', errorCode: 'ENAMETOOLONG' }, right: { outcome: 'spawn-error' } } },
    { id: 'p1.frame-max', expect: { dim: 'P1', left: { status: 0, lineHasNewline: false }, at: { status: 0, lineHasNewline: false, frameBytes: 1398780 }, right: { status: 0, commandBytes: 1048577 } } },
    { id: 'p2.argv', expect: { dim: 'P2', left: { preserved: ['empty', 'ascii', 'cjk', 'lf', 'cr', 'bom', 'quotes', 'dollar', 'percent', 'backslash'] }, right: { nul: { errorCode: 'ERR_INVALID_ARG_VALUE' }, longArg: { errorCode: 'ENAMETOOLONG' } } } },
    { id: 'p2.frame', expect: { dim: 'P2', left: { preserved: true }, at: { nulSurvived: false, stdout: 'ab' }, right: { status: 127 } } },
    { id: 'p3.argv', expect: { dim: 'P3', left: { preserved: ['space', 'empty', 'trailing-backslash', 'tab', 'lf', 'cr', 'hash', 'trailing-space', 'case'] }, at: { preserved: true }, right: { errorCode: 'ERR_INVALID_ARG_VALUE' } } },
    { id: 'p3.unc', expect: { dim: 'P3', left: { readable: ['space', 'tab', 'lf', 'cr', 'hash', 'trailing-space'] }, at: { trailingBackslash: { code: 'ENOENT' }, caseMismatch: { code: 'ENOENT' }, emptyName: { code: 'EISDIR' } }, right: { nul: { code: 'ERR_INVALID_ARG_VALUE' } } } },
    { id: 'p4.stdin-exec', expect: { dim: 'P4', at: { b32769: { complete: true, counted: 32769 } }, right: { b262144: { complete: true, counted: 262144 } } } },
    { id: 'p4.stdin-frame', expect: { dim: 'P4', at: { b32769: { complete: true } }, right: { b262144: { complete: true } } } },
    { id: 'p5.cwd', expect: { dim: 'P5', left: { linux: { pwd: '/tmp' }, drive: { pwd: '/mnt/c/Windows' }, unc: { pwd: '/tmp' } }, at: { missingLinux: { guard: { exists: false } }, missingDrive: { code: 4294967295 } }, right: { relative: { route: { route: 'reject' } }, tilde: { code: 0, pwd: '/home/ruler' } } } },
    { id: 'p6.timeout', expect: { dim: 'P6', left: { timeoutMs: 0, survivors: { cleanupWorks: true } }, at: { timeoutMs: 800, survivors: { cleanupWorks: true } }, right: { timeoutMs: 2000, survivors: { cleanupWorks: true } } } },
    { id: 'p6.abort', expect: { dim: 'P6', left: { killed: true, killedBy: 'abort' }, at: { survivors: { cleanupWorks: true } }, right: { survivorsAfterCleanup: 0 } } },
    { id: 'p7.exec', expect: { dim: 'P7', left: { ways: 1 }, at: { ways: 2 }, right: { ways: 3, eachOwnOutput: true, distinct: true } } },
    { id: 'p7.sessions', expect: { dim: 'P7', left: { sessionA: { onlyOwn: true } }, at: { sessionB: { onlyOwn: true } }, right: { crossTalk: false, eachOwnOutput: true } } },
    { id: 'p8.user', expect: { dim: 'P8', at: { idName: 'root', idUid: '0' }, right: { code: 4294967295 } } },
    { id: 'p9.env', expect: { dim: 'P9', left: { visible: '<unset><unset><unset>' }, at: { visible: '<bar><unset><unset>' }, right: { visible: '<unset></mnt/c/Temp><unset>' } } },
    { id: 'p10.decode', expect: { dim: 'P10', left: { utf8: { correct: true }, utf8Cjk: { correct: true } }, at: { utf16NoBom: { correct: true } }, right: { utf8OneNul: { correct: true, decoded: 'a\u0000b' } } } },
    { id: 'p10.real', expect: { dim: 'P10', left: { error: null }, at: { decodedHasKey: true } } },
    { id: 'p11.tty-wrap', expect: { dim: 'P11', left: { pty: false, tty: 'not a tty' }, at: { pty: true, tty: { match: '^/dev/pts/' }, crlf: true, echo: true }, right: { lineEditing: { eraseApplied: false } } } },
  ],

  'three-way.mjs': [
    { id: 'timeout-cancel-reuse', expect: { timedOut: true, aborted: false, both: false, after: 'after-3way', afterCode: 0 } },
    { id: 'stdin-encoding-chunk', expect: { code: 0, bytes: '11', expectedBytes: 11, nulPresent: true, complete: true } },
    { id: 'concurrency-permission-cleanup', expect: { rootCode: 0, rootOut: 'secret', userCode: 1, userDenied: true, noNewStaged: true } },
    { id: 'pty-stdin-cancel', expect: { cancelled: true, survivors: '0', cleaned: true } },
    { id: 'dispose-detached-child', expect: { spawned: true, survivors: '0', cleaned: true } },
    { id: 'path-env-child', expect: { code: 0, envVisible: true, cwd: true, lookupEmpty: true } },
    { id: 'encoding-output-chunk', expect: { stdout: '中好', matches: true, status: 0 } },
  ],

  'races.mjs': [
    { id: 'timeout-cancel-race', expect: { trials: 100, relabelled: 0, neither: 0, wrongReason: 0, ok: true } },
  ],

  'install-surface.mjs': [
    { id: 'packed-files', expect: { ok: true, missing: [], absentOnDisk: [] } },
    { id: 'bundle-mount', expect: { ok: true, rows: ['wsl-workspace'] } },
    { id: 'exports', expect: { ok: true, missingExports: [] } },
    { id: 'profile-junction', expect: { ok: true, sameTree: true } },
    { id: 'lib-source-sync', expect: { ok: true, pairs: { 'persona-append': true, 'gate-release': true, 'visited-cap': true, 'truncation-warn': true, 'archive-fs': true } } },
  ],

  'pairwise.mjs': [
    { id: 'payload-stdin', expect: { code: 0, stdinCounted: '1048576', complete: true } },
    { id: 'payload-timeout', expect: { early: { killed: true, output: '' }, late: { code: 0, output: 'done' } } },
    { id: 'bom-stdin', expect: { code: 127, hung: false, stderrHasNotFound: true } },
    { id: 'nul-both', expect: { code: 0, stdoutHex: '61 00 62', nulSurvived: true, stdinCounted: '3' } },
    { id: 'env-stdin', expect: { code: 0, envVisible: true, stdinCounted: '262144' } },
    { id: 'multiline-stdin', expect: { code: 0, bothLines: true, stdinCounted: '131072' } },
    { id: 'concurrent-cancel', expect: { a: 'A', b: 'B', cancelled: true, eachOwn: true } },
    { id: 'concurrent-five', expect: { cancelled: true, eachOwn: true } },
  ],

  'relay-surface.mjs': [
    { id: 'classify', expect: { nodeOk: true, electronOk: false, oldOk: false, garbageOk: false }, contains: ['Electron 44.7.0'] },
    { id: 'candidates', expect: { count: 2, firstFromArgv: true, desktopNodeLast: true, unique: true } },
    { id: 'persistent-shell', expect: { 'probe-yes/real-node': true, 'probe-yes/fallback': false, 'probe-no/real-node': false, 'probe-yes/no-resolution': false } },
    { id: 'host-kind', expect: { electron: false } },
  ],

  'skills-surface.mjs': [
    { id: 'scan-root-git-ancestor', expect: { ok: true, firstWalked: '/repo', names: ['foo'] } },
    { id: 'cache-same-cwd', expect: { ok: true, readdirDeltaOnRepeatList: 0, firstResultIsCopy: true, hitArraysDistinct: true, cacheSurvivesCallerMutation: true } },
    { id: 'cache-distinct-cwd', expect: { ok: true, names: ['beta'] } },
    { id: 'watch-invalidate', expect: { ok: true, description: 'second description' } },
    { id: 'frontmatter-block-scalars', expect: { ok: true } },
    { id: 'budget-constants', expect: { ok: true, maxScanDepth: 4, maxSkillRoots: 64, maxVisitedDirectories: 4096, maxLinkResolutions: 32 } },
    { id: 'truncation-depth', expect: { ok: true, visibleAtDepth4: true, visibleAtDepth5: false, silent: false } },
    { id: 'truncation-visited', expect: { ok: true, omittedSkill: 'hidden', silent: false } },
    { id: 'truncation-skill-roots', expect: { ok: true, publishedRoots: 64, omittedSkills: ['s63b'], silent: false } },
    { id: 'truncation-signal', expect: { ok: true, silent: false, defect: 'fixed', status: 'reported' } },
    { id: 'linked-project-resolve', expect: { ok: true, names: ['local-skill', 'linked-skill'] } },
    { id: 'linked-project-unresolved', expect: { ok: true, threw: null, names: ['local-skill'], falsePositives: [] } },
    { id: 'md-listing-edges', expect: { ok: true, published: ['model-off', 'ok-default', 'user-off'], rejectedPresent: [] } },
    { id: 'md-invocation', expect: { ok: true } },
    { id: 'md-body-content', expect: { ok: true, gotContent: 'Body for ok-default' } },
  ],

  'client-surface.mjs': [
    { id: 'sidebar-wide', expect: { exists: true, text: 'WWSL工作区', accessible_name: '添加 WSL 工作区…', hidden: false } },
    { id: 'sidebar-rail', expect: { text: 'W', accessible_name: '添加 WSL 工作区…', dialog_open: false } },
    { id: 'dialog-open', expect: { opened: true, role: 'dialog', title: '添加 WSL 工作区', distro_options: ['Ubuntu-24.04'], check_button: '检查', cancel_button: '取消', confirm_button: '创建并打开', trigger_kept: true, trigger_tabindex: '-1' } },
    { id: 'beforeinput', expect: { delivered_to_element: true, consumed_by_client: false, value_unchanged_by_beforeinput: true, value_after_input: '/mnt/d/x', react_state_reached_action: true, host_received_path: '/mnt/d/x' } },
    { id: 'error-strip-healthy', expect: { dialog_open: true, drawn: false, text: null, retry_drawn: false } },
    { id: 'error-strip-roster', expect: { drawn: true, variant_ids: ['wsl-code'], reason_present: true, count_present: true, retry_drawn: true }, contains: ['Cannot find module', '5/6'] },
    { id: 'error-strip-roster', expect: { 'roster_only': { drawn: true, reason_present: true, count_present: false } } },
    { id: 'error-strip-blank', expect: { drawn: false, text: null } },
    { id: 'reference-linux', expect: { mnt_d_x: { translated: true, address_path: 'D:/x' }, etc_hosts: { translated: true, address_path: '//wsl.localhost/Ubuntu/etc/hosts' }, unc_already_readable: { unchanged: true }, inside_unc_workspace: { translated: true } } },
  ],

  'state-accumulation.mjs': [
    { id: 'many-frames', expect: { runs: 200, failures: 0, mismatches: 0, dispose: 'ok', stagedAfter: 0, handlesBounded: true, rssBounded: true } },
    { id: 'many-sessions', expect: { sessions: 20, failures: 0, leaked: 0, handlesBounded: true } },
  ],

  'L3-host.mjs': [    { id: 'host', expect: { ok: true } },
    { id: 'describe', expect: { status: 200, ok: true, versionMatchesWorktree: true } },
    { id: 'variant-status', expect: { status: 200, state: 'ok' } },
    { id: 'presets', expect: { ok: true } },
    { id: 'list-distros', expect: { status: 200, ok: true, hasUbuntu: true } },
    { id: 'check-exists', expect: { status: 200, exists: true } },
    { id: 'check-absent', expect: { status: 200, exists: false } },
    { id: 'list-dir', expect: { status: 200, ok: true } },
    { id: 'connection', expect: { status: 200 } },
    { id: 'sessions-door', expect: { status: 200 } },
  ],
}