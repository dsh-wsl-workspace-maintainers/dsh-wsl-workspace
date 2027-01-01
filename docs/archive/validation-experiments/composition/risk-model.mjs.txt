/**
 * The seam model: the slow-moving half of the risk map.
 *
 * A bucket is a runner (where and how long); it is not a risk owner. This file owns the two
 * things that actually change when the product or a host release changes:
 *
 *   - `SEAMS` — the places where two independently maintained sides assume something about each
 *     other. The comment on each seam is that assumption, not a restatement of the tests.
 *   - `classes` — one decision branch inside a seam, with the representative value(s) that cross
 *     its boundary. A class is *not* an input value: two commands with the same result shape are
 *     one class, and two values on the same branch are one class. A second check on the same
 *     branch is a duplicate, not coverage.
 *
 * The check half is a `@risk <seam>/<class> rep=<kind>:<value> role=<role>` pragma beside the
 * `test()`/`it()` that owns the branch. `scripts/risk-map.mjs` scans them, joins them with the
 * replay units, and generates the two tables in docs/CHECK-CATALOG.md. The map is therefore a
 * join key — design (this file), execution (pragmas), history (tests/replay/defects.mjs) — not a
 * second coverage spreadsheet.
 *
 * The old `RISKS` vocabulary is kept verbatim as `CONTRACTS`; no risk id is deleted. What changes
 * is that a contract is attached to a seam instead of to a runner, so "which bucket owns this
 * risk" is no longer a claim anybody has to maintain.
 */

/** The 22 risk ids from the previous map, kept as contracts. */
export const CONTRACTS = Object.freeze({
  'R-PATH-SHAPE': 'UNC, drive and Linux paths resolve to the same session world without escaping the workspace.',
  'R-PATH-POLICY': 'The policy is judged on the resolved target and denies writes outside the allowed roots.',
  'R-FS-ENCODING': 'UTF-16LE, UTF-8, NUL and odd-length captures are decoded without losing bytes or throwing.',
  'R-FS-LIMITS': 'Empty, boundary and over-limit inputs are refused or truncated with an explicit result.',
  'R-SHELL-LIFETIME': 'A shell keeps state while alive, rebuilds only when necessary, and never replays a live command.',
  'R-SHELL-CANCEL': 'Caller cancellation and timeout are distinct, bounded, and leave the next call usable.',
  'R-SHELL-OUTPUT': 'stdout and stderr preserve bytes across caps, spills, signals and multi-byte boundaries.',
  'R-JOBS-OWNERSHIP': 'Only the live owner can read or stop a job, and disposal reaps only that owner’s children.',
  'R-JOBS-OUTPUT': 'Background output is pulled exactly once across empty, incremental, capped and completed states.',
  'R-SEARCH-PARSE': 'grep/glob frames parse empty, truncated, NUL and multi-byte input without inventing matches.',
  'R-SEARCH-LIMITS': 'Result caps are inclusive at the boundary and preserve partial results after timeout or spill.',
  'R-SKILLS-DISCOVERY': 'Nested, linked and malformed skill roots are discovered within depth/root budgets.',
  'R-SKILLS-CACHE': 'Create, edit, delete and dispose invalidate the catalog without stale or duplicate entries.',
  'R-PRESET-TRANSFORM': 'Variant generation replaces or removes each target row exactly once and preserves unknown rows.',
  'R-PRESET-DECLARATION': 'Declaration publication is atomic, stale entries are retired, and nested groups stay whole.',
  'R-CLIENT-STATE': 'Healthy, loading, empty, error and busy states render the text and actions a user can act on.',
  'R-CLIENT-REFERENCES': 'File references from WSL sessions open the same resource the session can read.',
  'R-WORKSPACE-LIFECYCLE': 'Create, open, list, reload and close are idempotent under retry and roll back partial failure.',
  'R-PACKAGING-CLOSURE': 'Every install shape resolves the same declared closure and fails loudly when it does not.',
  'R-HOST-COMPAT': 'Host-version boundaries select a supported API shape and fail closed on malformed evidence.',
  'R-REALM-BOUNDARY': 'Services and tools are called in the realm that owns them, with a positive control for the other realm.',
  'R-APPARATUS-INTEGRITY': 'The test apparatus measures the shipped object, names its premises, and cannot pass by measuring nothing.',
})

/**
 * Existing apparatus that observes a seam but is not a `node:test` file: a profile boot, a probe, a
 * scheduled compatibility window, a weekly drift radar. The class table links these by name so a
 * class is not "replay-only" when a per-PR probe already observes the same branch. `runs` is derived
 * from the bucket's gate in `scripts/risk-map.mjs`; `bucket: null` carries its own cadence.
 */
export const PROBES = Object.freeze({
  'host-materialize': { file: 'tests/host-materialize.mjs', bucket: 'node', seam: 'S-HOST', observes: 'boots a profile and asserts the materialised rows.' },
  'host-declare': { file: 'tests/host-declare.mjs', bucket: 'node', seam: 'S-HOST', observes: 'declares the preset rows into the host.' },
  'host-probe': { file: 'tests/support/host-probe.mjs', bucket: 'host-probe', seam: 'S-HOST', observes: 'a real host exposes the expected plugin surface.' },
  'host-contract': { file: 'scripts/check-host-contract.mjs', bucket: 'contract', seam: 'S-HOST', observes: 'the names this plugin asks the host to honour.' },
  'compat-window': { file: 'scripts/verify-dsh-compat.sh', bucket: 'compat', seam: 'S-HOST', observes: 'each declared host release installs, starts, answers and uninstalls.' },
  'drift-radar': { file: 'scripts/probe-upstream.mjs', bucket: null, runs: 'weekly', seam: 'S-HOST', observes: 'the upstream host pin moved.' },
  'consumer-coverage': { file: 'tests/consumer-coverage.test.mjs', bucket: 'node', seam: 'S-HOST', observes: 'the 28 reachable consumer pairs in the stable window (32 in 0.2.3-alpha.2; 4 interface packages are providers, 13 rows are declared unreachable environments) and the evidence behind each row; the ledger certifies 28 executions.' },
  'rc2-consumers': { file: 'tests/support/rc2-consumers.mjs', bucket: 'seams', seam: 'S-HOST', observes: 'eighteen host consumers mounted and called once.' },
  'realm-probe': { file: 'tests/support/realm-probe.mjs', bucket: 'seams', seam: 'S-HOST', observes: 'read_image answers in the root realm and throws in the isolate realm, with the mutation control.' },
  'confine-probe': { file: 'tests/support/confine-probe.mjs', bucket: 'seams', seam: 'S-HOST', observes: 'run_code resolves the host ACL runner at the root realm; the no-op answers only in wsl-world.' },
  'host-profile-isolation': { file: 'tests/host-profile-isolation.mjs', bucket: 'profile', seam: 'S-INSTALL', observes: 'a profile-shaped tree and the hoisted js-yaml major.' },
  'artifact-identity': { file: 'scripts/verify-artifact-identity.mjs', bucket: 'artifact-identity', seam: 'S-INSTALL', observes: 'ignore-scripts and prepack builds produce byte-identical tarballs.' },
  'lib-sync': { file: 'scripts/verify-lib-sync.mjs', bucket: 'lib-sync', seam: 'S-INSTALL', observes: 'the committed lib/ bytes match HEAD.' },
  'bash-session-real': { file: 'scripts/compatibility/bash-session-real.mjs', bucket: 'wsl-src', seam: 'S-PROCESS', observes: 'a real distribution session survives a deadline, a cancel and a restart.' },
  'path-real': { file: 'scripts/compatibility/fs-real.mjs', bucket: 'wsl-src', seam: 'S-PATH', observes: 'a real 9P share: symlink, policy fence, distro tmp.' },
  'search-real': { file: 'scripts/compatibility/search-real.mjs', bucket: 'wsl-src', seam: 'S-SEARCH', observes: 'real GNU grep/find framing, caps and cards.' },
  'skills-real': { file: 'scripts/compatibility/skills-real.mjs', bucket: 'wsl-src', seam: 'S-SKILLS', observes: 'real 9P skill discovery, links, BOM/CRLF.' },
  'session-gate': { file: 'tests/support/g5-session-probe.mjs', bucket: 'session', seam: 'S-JOBS', observes: 'one real session, six tool calls including job_output.' },
  'protocol-measured': { file: 'tests/wsl-bash-protocol.test.ts', bucket: 'unit', seam: 'S-PROTOCOL', observes: 'frame tails measured on the real line editor.' },
  'three-arm': { file: 'tests/support/three-arm-runner.mjs', bucket: 'three-arm', seam: 'S-HOST', observes: 'A/B/C sessions on a real machine; manual; A carries the world negative control, C the filesystem control; provider/realm are declared.' },
})

/**
 * `coverage` says what kind of evidence a class must have:
 *   test     — at least one `role=assert` pragma on a live test/it
 *   probe    — an existing probe/script observes the branch (`probe` names it)
 *   replay   — at least one canonical replay unit names it (a re-plantable historical defect)
 *   manual   — `evidence` names the manual command that observes it
 *   residual — nothing observes it yet; `reason` is the honest gap, not a pass
 */
export const SEAMS = Object.freeze({
  'S-PATH': {
    tier: 'P0',
    joins: ['dsh path/fs', 'WSL 9P + Linux paths'],
    contracts: ['R-PATH-SHAPE', 'R-PATH-POLICY', 'R-FS-LIMITS'],
    assumption: 'A Windows UNC/drive path and a Linux path name the same file, and the policy is judged after a link is resolved.',
    classes: {
      'roundtrip': { rep: 'shape:unc', expect: 'UNC, drive and Linux spellings round-trip without changing identity.', coverage: 'test', probes: ['path-real'] },
      'refuse-malformed': { rep: 'malformed:null', expect: 'empty, relative, NUL and malformed distro inputs fail explicitly.', coverage: 'test' },
      'long': { rep: 'above:260', expect: 'a path past MAX_PATH is preserved rather than truncated.', coverage: 'test' },
      'case-fold': { rep: 'shape:case', expect: 'Windows keys unify case and separator spelling.', coverage: 'test' },
      'policy-outside': { rep: 'mode:workspace-write', expect: 'a write outside the resolved workspace is denied.', coverage: 'test' },
      'host-path-map': { rep: 'shape:host-path', expect: 'a host-side path maps to the Linux path the world can read, or to undefined when it is outside the world.', coverage: 'test' },
    },
  },
  'S-PROCESS': {
    tier: 'P0',
    joins: ['dsh bash tool', 'wsl.exe → bash'],
    contracts: ['R-SHELL-LIFETIME', 'R-SHELL-CANCEL', 'R-SHELL-OUTPUT'],
    assumption: 'spawn, cancel and chunk boundaries mean the same thing on both sides of the pipe.',
    classes: {
      'exit-nonzero': { rep: 'at:1', expect: 'exitCode 1 is a result, not a throw.', coverage: 'test' },
      'spill': { rep: 'above:262144', expect: 'the tail stays in memory and the whole stream is named on disk.', coverage: 'test' },
      'signal': { rep: 'signal:SIGKILL', expect: 'a killed run carries a signal and no numeric code.', coverage: 'test' },
      'cancel': { rep: 'event:abort', expect: 'caller cancellation is distinct from timeout and the next call is usable.', coverage: 'test' },
      'lifetime': { rep: 'event:dispose', expect: 'a disposed session refuses work and takes its shell down.', coverage: 'test', probes: ['bash-session-real'] },
      'timeout': { rep: 'at:120000', expect: 'a timed-out call is bounded and does not replay a live command.', coverage: 'probe', probe: 'bash-session-real' },
    },
  },
  'S-PROTOCOL': {
    tier: 'P0',
    joins: ['dsh protocol reader', 'bash frame writer / line editor'],
    contracts: ['R-SHELL-OUTPUT', 'R-FS-ENCODING'],
    assumption: 'the frame is one line, its records settle only on their own nonce, and the shell only delivers the tail it kept.',
    classes: {
      'frame-partial': { rep: 'shape:partial', expect: 'a frame that has not fully arrived does not settle.', coverage: 'test' },
      'record-partial': { rep: 'shape:record-partial', expect: 'a completion record without its state record does not settle.', coverage: 'test' },
      'frame-tail': { rep: 'above:20', expect: 'every tail the line editor could deliver is recognised as protocol.', coverage: 'test', probes: ['protocol-measured'] },
      'frame-echo': { rep: 'shape:echo', expect: 'the shell echo is dropped; the command’s own stderr is not.', coverage: 'test' },
      'frame-nonce': { rep: 'shape:forged', expect: 'a foreign nonce never settles a call.', coverage: 'test' },
      'frame-status': { rep: 'malformed:status', expect: 'a non-numeric status is treated as no record.', coverage: 'test' },
      'frame-two': { rep: 'shape:two', expect: 'two frames on one stream are read in order.', coverage: 'test' },
      'strip-whole': { rep: 'shape:record', expect: 'the whole record is removed, not just its head.', coverage: 'test' },
      'snapshot-cap': { rep: 'at:65536', expect: 'a snapshot over the 2^16 cap names the omission instead of dropping the function.', coverage: 'test' },
      'stdin-cap': { rep: 'at:32768', expect: '32768 bytes are accepted; 32769 are refused by name, never truncated.', coverage: 'test' },
      'decode-utf16': { rep: 'encoding:utf16le', expect: 'a NUL-bearing capture is decoded as UTF-16LE.', coverage: 'test' },
      'decode-empty': { rep: 'empty:0', expect: 'an empty capture is an empty string and never throws.', coverage: 'test' },
      'decode-odd': { rep: 'encoding:odd', expect: 'an odd-length buffer does not throw.', coverage: 'test' },
      'decode-nul-utf8': { rep: 'encoding:nul-utf8', expect: 'a NUL-bearing UTF-8 stream is decoded as UTF-8 unless its NUL layout is UTF-16LE-shaped.', coverage: 'test', note: 'the sniff is structural, not existential: UTF-16LE means NULs at one parity at >=10% density, so a buffer of 10 bytes or fewer carrying any NUL — and any NUL-dense one-parity stream — still reads as UTF-16LE, and a caller that knows its stream passes the encoding. Measured 2026-11-29: "ab\\0cd" (5 bytes) and "a\\0b\\0c" flip; "Error\\0: invalid path" and a 22-byte NUL-delimited listing do not.' },
    },
  },
  'S-SEARCH': {
    tier: 'P0',
    joins: ['dsh search tool', 'GNU grep/find in the distribution'],
    contracts: ['R-SEARCH-PARSE', 'R-SEARCH-LIMITS'],
    assumption: 'the in-distribution command speaks the same record language the host renderer parses, including its limits.',
    classes: {
      'unc-target': { rep: 'shape:unc', expect: 'UNC, registered-drive and Linux targets resolve; non-world cwds are refused.', coverage: 'test', probes: ['search-real'] },
      'argv-passthrough': { rep: 'shape:argv', expect: 'every model value after the fixed script stays one element.', coverage: 'test' },
      'parse-nul': { rep: 'encoding:nul', expect: 'NUL-framed, multi-byte records parse and only a truncated tail is dropped.', coverage: 'test' },
      'caps': { rep: 'at:250', expect: 'max-1 and max are complete; max+1 is capped, in both text and card.', coverage: 'test' },
      'drive-cwd': { rep: 'shape:drive', expect: 'a registered drive workspace is not refused as a non-world cwd.', coverage: 'test' },
    },
  },
  'S-SKILLS': {
    tier: 'P0',
    joins: ['dsh skill catalog', '9P enumeration + distribution readlink'],
    contracts: ['R-SKILLS-DISCOVERY', 'R-SKILLS-CACHE'],
    assumption: 'the share enumerates and resolves links the way the catalog’s budgets and cache assume it does.',
    classes: {
      'depth': { rep: 'at:4', expect: 'depth 0 and 4 are discovered; depth 5 is excluded.', coverage: 'test' },
      'roots': { rep: 'at:64', expect: 'the root budget stops at 64 and keeps marker order.', coverage: 'test' },
      'visited': { rep: 'at:4096', expect: 'the scan stops at 4096 visited directories and reports that the catalog is partial.', coverage: 'test' },
      'link-budget': { rep: 'at:32', expect: 'one lookup hands at most 32 unresolved links to the distribution.', coverage: 'test' },
      'cache-create': { rep: 'event:create', expect: 'creating a skill invalidates the cached catalog.', coverage: 'test' },
      'cache-serve': { rep: 'event:serve', expect: 'cached lookups return independent arrays without re-reading.', coverage: 'test' },
      'block-scalar': { rep: 'shape:block', expect: 'literal and folded block scalars keep their distinct line semantics.', coverage: 'test' },
      'scan-root': { rep: 'shape:ancestor', expect: 'the nearest Git ancestor bounds the walk while nested projects join.', coverage: 'test', probes: ['skills-real'] },
      'link-follow': { rep: 'shape:link', expect: 'a project linked in from outside the scan root joins the catalog even when the share cannot resolve the link itself.', coverage: 'test' },
      'ancestor': { rep: 'at:64', expect: 'the ancestor walk finds a project at 64 hops and stops before 65.', coverage: 'test' },
      'cache-size': { rep: 'at:32', expect: 'the cache evicts its oldest scan root after 32 entries.', coverage: 'test' },
      'concurrency': { rep: 'at:16', expect: 'the walk keeps at most 16 concurrent probes.', coverage: 'test' },
      'refresh-cadence': { rep: 'at:3000', expect: 'a new nested skills root becomes visible on the refresh cadence.', coverage: 'test' },
    },
  },
  'S-JOBS': {
    tier: 'P1',
    joins: ['dsh jobs producer', 'background bash in WSL'],
    contracts: ['R-JOBS-OWNERSHIP', 'R-JOBS-OUTPUT'],
    assumption: 'the producer’s pull-source and the registry’s cursor agree on what “not yet read” means.',
    classes: {
      'output-once': { rep: 'event:race', expect: 'a completion racing repeated polling delivers each chunk exactly once.', coverage: 'test' },
      'pull-source': { rep: 'shape:pull', expect: 'the produced job feeds the registry’s pull-source, so job_output is never silently empty.', coverage: 'test', probes: ['host-materialize', 'session-gate'] },
      'concurrency': { rep: 'concurrent:n', expect: 'concurrent jobs keep processes, cursors and outcomes independent.', coverage: 'test' },
      'producer-roster': { rep: 'shape:roster', expect: 'a minimal roster that was transformed does not mount a producer for tools it lacks.', coverage: 'test' },
    },
  },
  'S-PRESET': {
    tier: 'P1',
    joins: ['dsh preset transform', 'host loader + generated world'],
    contracts: ['R-PRESET-TRANSFORM', 'R-PRESET-DECLARATION'],
    assumption: 'the row the transform writes is the row the host loader will accept, including duplicates and delegation groups.',
    classes: {
      'delegation-group': { rep: 'shape:nested', expect: 'nested delegation groups are removed whole without dropping ordinary config.', coverage: 'test' },
      'delegation-window': { rep: 'shape:release', expect: 'the copied delegation row is stripped only before the host release that removed the duplicate-registration defect; an unreadable host keeps stripping.', coverage: 'test' },
      'persona-shape': { rep: 'shape:persona', expect: 'every appendable persona shape gains the WSL environment note.', coverage: 'test', probes: ['host-declare'] },
      'persona-placeholder': { rep: 'shape:template', expect: 'a persona carrying {{cwd}} is resolved or refused instead of failing at turn 1.', coverage: 'test' },
      'variant-empty': { rep: 'empty:source', expect: 'an empty or unknown source still produces exactly one world.', coverage: 'test' },
      'bare-import': { rep: 'shape:file-row', expect: 'a file: row imports a declared package instead of failing at load.', coverage: 'probe', probe: 'host-profile-isolation', probes: ['host-materialize', 'host-declare'] },
      'failure-cap': { rep: 'at:16', expect: 'variant failures are capped at 16 with the truncated count named.', coverage: 'test' },
      'reason-cap': { rep: 'at:300', expect: 'a 300-code-point reason is kept; a longer one is cut and marked.', coverage: 'test' },
    },
  },
  'S-HOST': {
    tier: 'P1',
    joins: ['dsh plugin', 'host packages (services, versions, mounts)'],
    contracts: ['R-HOST-COMPAT', 'R-REALM-BOUNDARY'],
    assumption: 'the service name, spawn result, version window and mount scope the host publishes are the ones this plugin reads.',
    classes: {
      'service-namespace': { rep: 'shape:namespace', expect: 'the preset roster is read by its namespace key, not a bare service name.', coverage: 'test', probes: ['host-materialize', 'host-declare', 'host-probe', 'consumer-coverage', 'rc2-consumers'] },
      'spawn-result': { rep: 'shape:spawn-result', expect: 'a host wrapper without promisify metadata still settles as { stdout, stderr }.', coverage: 'test' },
      'version-window': { rep: 'shape:version', expect: 'an unreadable or malformed host archive fails closed instead of being guessed.', coverage: 'test', probes: ['host-contract', 'compat-window', 'drift-radar'] },
      'realm': { rep: 'kind:realm', expect: 'a service is called in the realm that owns it, with a control for the other realm.', coverage: 'probe', probe: 'realm-probe', probes: ['confine-probe', 'rc2-consumers', 'three-arm'], note: 'the per-PR arm is the seams ledger; the three-arm arm is manual, declares provider/realm instead of observing them, and both realms now carry a negative control (A: the world tool is unknown; C: deleting the directory changes the service answer).' },
      'run-code-guard': { rep: 'mode:workspace-write', expect: 'only workspace-write on a WSL 9P root is refused, with a named cause and exits.', coverage: 'test', probes: ['confine-probe'] },
      'duplicate-tool': { rep: 'shape:collision', expect: 'two rows claiming the same tool name are a collision, not a silent second mount.', coverage: 'test', probes: ['host-contract'] },
      'shell-tier': { rep: 'shape:tier', expect: 'a fallback interpreter demotes the world instead of mounting a PTY that writes nothing.', coverage: 'test' },
      'wsl-exe-path': { rep: 'shape:path-fallback', expect: 'a wsl.exe outside PATH is found by absolute fallback; an explicit path is not overridden.', coverage: 'test' },
      'image-mount': { rep: 'shape:mount', expect: 'the image reader is mounted exactly once, with its fs provider present.', coverage: 'test' },
      'request-body': { rep: 'at:1048576', expect: 'exactly 1 MiB is accepted; one byte over is refused by name and maps to 413.', coverage: 'test' },
    },
  },
  'S-CLIENT': {
    tier: 'P1',
    joins: ['committed client', 'host route + sessions'],
    contracts: ['R-CLIENT-STATE', 'R-CLIENT-REFERENCES'],
    assumption: 'the committed bundle renders every host answer and the reference it opens is the one the session can read.',
    classes: {
      'retry': { rep: 'event:retry', expect: 'Retry re-runs the open pass instead of only clearing the message.', coverage: 'test' },
      'empty-error': { rep: 'empty:text', expect: 'no reachable state draws an error row around nothing.', coverage: 'test' },
      'roster-failure': { rep: 'shape:failure', expect: 'a roster refusal names the variant and the host-provided reason.', coverage: 'test' },
      'reference-translation': { rep: 'shape:reference', expect: 'a WSL reference translates to the resource the session can read.', coverage: 'test' },
      'rail': { rep: 'shape:rail', expect: 'a collapsed sidebar never shows a lone W.', coverage: 'test' },
      'call-timeout': { rep: 'at:30000', expect: 'a route call is bounded at 30 s and its rejection names the deadline.', coverage: 'test' },
    },
  },
  'S-WORKSPACE': {
    tier: 'P1',
    joins: ['dsh workspace registry', 'UNC workspace on disk'],
    contracts: ['R-WORKSPACE-LIFECYCLE'],
    assumption: 'a workspace registered once is the same workspace on read, remove and a second remove.',
    classes: {
      'remove-twice': { rep: 'event:remove', expect: 'a drive workspace can be registered, read, removed and removed again.', coverage: 'test' },
      'canonical-spelling': { rep: 'shape:case', expect: 'registration canonicalizes drive spelling and rejects foreign paths.', coverage: 'test' },
    },
  },
  'S-INSTALL': {
    tier: 'P1',
    joins: ['packaged plugin', 'host peer closure'],
    contracts: ['R-PACKAGING-CLOSURE'],
    assumption: 'the tarball’s dependency closure is the one the profile will resolve at load time, not the one this checkout has.',
    classes: {
      'closure-declared': { rep: 'shape:manifest', expect: 'every src/ specifier is declared in the manifest.', coverage: 'test', probes: ['compat-window'] },
      'profile-load': { rep: 'shape:profile', expect: 'a profile-shaped tree loads the published entry or names the missing package.', coverage: 'test', probes: ['host-profile-isolation'] },
      'js-yaml': { rep: 'shape:major', expect: 'an incompatible hoisted js-yaml major is pinned or reported, not guessed.', coverage: 'test', probes: ['host-profile-isolation'] },
      'stale-bundle': { rep: 'shape:stale', expect: 'the published tarball carries the same world as src/.', coverage: 'probe', probe: 'artifact-identity', probes: ['lib-sync'] },
    },
  },
  'S-APPARATUS': {
    tier: 'P2',
    joins: ['test apparatus', 'shipped product'],
    contracts: ['R-APPARATUS-INTEGRITY'],
    assumption: 'the check that reports green actually read the shipped object and could have gone red.',
    classes: {
      'fail-closed-empty': { rep: 'empty:report', expect: 'an invalid or empty mutation report is not a pass.', coverage: 'test' },
      'timeout-observed': { rep: 'shape:timeout-red', expect: 'a timeout after an observed test failure is a catch; a silent timeout is an error.', coverage: 'test' },
      'empty-highrisk': { rep: 'empty:highrisk', expect: 'a report with zero canonical rows fails closed.', coverage: 'test' },
      'plant-address': { rep: 'shape:plant', expect: 'every replay plant addresses exactly one spot; a stale plant is not a catch.', coverage: 'manual', evidence: 'npm run test:replay -- --dry' },
    },
  },
})

/**
 * Every numeric constant that decides a branch in the enforced surface files must either name a
 * class or be waived here with a reason. This is the mechanical way to find the next 65,535:
 * the constants are the boundaries, and a new one cannot arrive silently.
 */
export const BOUNDARY_SCAN = [
  'src/host/wsl-bash-protocol.ts',
  'src/shared/wsl-stdin.ts',
  'src/host/wsl-skills.ts',
  'src/shared/route-body.ts',
  'src/shared/variant-message.ts',
  'src/index.ts',
  'src/client/api.ts',
]

export const BOUNDARIES = Object.freeze({
  'src/host/wsl-bash-protocol.ts#FUNCTION_SNAPSHOT_CAP_BYTES': 'S-PROTOCOL/snapshot-cap',
  'src/shared/wsl-stdin.ts#STDIN_CAP_BYTES': 'S-PROTOCOL/stdin-cap',
  'src/host/wsl-skills.ts#MAX_SCAN_DEPTH': 'S-SKILLS/depth',
  'src/host/wsl-skills.ts#MAX_SKILL_ROOTS': 'S-SKILLS/roots',
  'src/host/wsl-skills.ts#MAX_VISITED_DIRECTORIES': 'S-SKILLS/visited',
  'src/host/wsl-skills.ts#MAX_LINK_RESOLUTIONS': 'S-SKILLS/link-budget',
  'src/host/wsl-skills.ts#MAX_ANCESTOR_WALK': 'S-SKILLS/ancestor',
  'src/host/wsl-skills.ts#WALK_CONCURRENCY': 'S-SKILLS/concurrency',
  'src/host/wsl-skills.ts#CACHE_MAX_ENTRIES': 'S-SKILLS/cache-size',
  'src/host/wsl-skills.ts#REFRESH_POLL_MS': 'S-SKILLS/refresh-cadence',
  'src/host/wsl-skills.ts#DISCOVERY_POLL_MS': 'S-SKILLS/refresh-cadence',
  'src/host/wsl-skills.ts#PROJECT_DSH_RANK': 'waived: rank ordering, not a threshold',
  'src/host/wsl-skills.ts#PROJECT_AGENTS_RANK': 'waived: rank ordering, not a threshold',
  'src/shared/route-body.ts#MAX_BODY_BYTES': 'S-HOST/request-body',
  'src/shared/variant-message.ts#MAX_VARIANT_FAILURES': 'S-PRESET/failure-cap',
  'src/shared/variant-message.ts#MAX_VARIANT_REASON_CHARS': 'S-PRESET/reason-cap',
  'src/client/api.ts#CALL_TIMEOUT_MS': 'S-CLIENT/call-timeout',
})

/**
 * Ratchet for tests that are not yet evidence for a class. The number only goes down: annotate a
 * test, lower the count in the same change. A file not listed here is not orphan-checked yet.
 */
export const LEGACY = Object.freeze({
  'tests/wsl-bash-protocol.test.ts': 16,
  'tests/wsl-output-decode.test.ts': 7,
  'tests/capabilities/path-fs.test.mjs': 0,
  'tests/fs-policy.test.ts': 6,
  'tests/wsl-bash-session.test.ts': 5,
  'tests/wsl-jobs.test.ts': 13,
  'tests/wsl-bash-parity.test.ts': 5,
  'tests/support/fake-child-process.test.mjs': 4,
  'tests/capabilities/search.test.mjs': 0,
  'tests/wsl-search.test.ts': 6,
  'tests/capabilities/jobs.test.mjs': 1,
  'tests/capabilities/skills.test.mjs': 17,
  'tests/capabilities/preset-declaration.test.mjs': 0,
  'tests/capabilities/preset-persona-shape.test.mjs': 0,
  'tests/capabilities/preset.test.mjs': 1,
  'tests/capabilities/client-apply.test.mjs': 6,
  'tests/host-version.test.ts': 11,
  'tests/capabilities/run-code.test.mjs': 2,
  'tests/client-dom.test.mjs': 24,
  'tests/capabilities/client-references.test.mjs': 3,
  'tests/capabilities/workspace.test.mjs': 0,
  'tests/install-shapes.test.mjs': 0,
  'tests/mutation-gate.test.mjs': 3,
})

/** The closed set a representative may start with; `ordinary` is deliberately absent. */
export const REPRESENTATIVE_KINDS = Object.freeze([
  'empty', 'zero', 'min', 'max', 'below', 'at', 'above', 'malformed', 'unicode',
  'encoding', 'concurrent', 'partial', 'duplicate', 'signal', 'event', 'kind', 'mode',
  'platform', 'shape',
])

/** `seam/class` keys in declaration order. */
export function allClasses (seams = SEAMS) {
  return Object.entries(seams).flatMap(([seam, model]) =>
    Object.entries(model.classes).map(([name, entry]) => ({ seam, name, key: `${seam}/${name}`, ...entry })))
}

/** The class a contract belongs to, if exactly one seam claims it. */
export function contractOwner (id, seams = SEAMS) {
  return Object.entries(seams).filter(([, model]) => model.contracts.includes(id)).map(([seam]) => seam)
}