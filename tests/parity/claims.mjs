/**
 * User-visible claims shared by `tests/parity-claims.test.mjs` (unit) and
 * `scripts/run-docs-claims.mjs` (declared-red ledger).
 *
 * `debt: null` must hold. A declared red must stay red; a paid or unevaluable red fails the ledger.
 * Values are derived from source, while prose claims use directional predicates rather than word
 * co-occurrence. Absence claims also anchor their subject so deleting the paragraph cannot pass them.
 */

import { subjectExists } from './derive.mjs'
import { hostConst, objectBody, packageVersion, panelLines, panelText, read, registeredToolNames, sessionShellDefault } from './derive.mjs'
import { findClaims, quote, statesNumberVerdict } from './assertions.mjs'

const SKILLS = 'src/host/wsl-skills.ts'
const LANGUAGES = ['zh', 'en']

/** Sentences denying that `bash` accepts `run_in_background`. */
const DENIES_RUN_IN_BACKGROUND = [
  /bash\s*本身没有\s*run_in_background/,
  /`bash`[^.]{0,60}\bhas no\b[^.]{0,40}run_in_background/i,
  /`bash`[^.]{0,60}\bignores?\b[^.]{0,40}run_in_background/i,
]

// Keep the two opt-ins separate: the shell selector does not exempt a false parameter claim.
const namesTheOptIn = line => line.includes('DSH_WSL_PTY_SHELL')
const scopesTheParameterItself = line =>
  /(只有在|only |only under|opt[ -]?in)[^。.]{0,40}(那一档|档|tier|this parameter|the parameter)/i.test(line)
  || /run_in_background[^。.]{0,40}(只有在|only)/i.test(line)

const CLAIMS_CACHE_TTL = [
  /缓存\s*\d+\s*秒/,
  /cached[^.]{0,40}for\s*\d+\s*seconds?/i,
]

/** A negation of the cache mechanism pays the debt; an unrelated negation does not. */
const deniesTheLifetime = line =>
  /(不|没有|无|不再|并非|没有)\s*(缓存|cached?)/i.test(line)
  || /\bnot\s+cached\b|\bno\s+cache\b|\bnever\s+cached\b/i.test(line)

/** A PTY sentence must say PTY provides `bash`, not merely mention both terms. */
const PROVIDES_BASH_FROM_PTY = [
  /bash\s*由\s*PTY/,
  /`bash`[^.]{0,60}\bis\b[^.]{0,60}PTY/i,
]

/**
 * The schema and model-facing description must agree. Reading source avoids importing the plugin;
 * brace matching avoids a nested schema fragment being mistaken for the whole object.
 */
function bashSchemaDeclaresRunInBackground() {
  const body = objectBody('src/host/wsl-bash-tool.ts', /parameters:\s*\{/)
  const declared = /^\s+run_in_background:\s*\{/m.test(body)
  const descriptionTellsTheModel = /pass\s+`run_in_background: true`/.test(read('src/host/wsl-bash-tool.ts'))
  if (declared !== descriptionTellsTheModel) {
    throw new Error('parity/claims: the bash tool\'s schema and its own description disagree about '
      + `run_in_background (schema says ${declared}, description says ${descriptionTellsTheModel}). `
      + 'One of the two derivations is reading the wrong thing; settle that before trusting either.')
  }
  return declared
}

/** Both languages' panels, with their dictionaries, joined text and keyed lines. */
async function panels() {
  const { zh, en } = await import('../../src/client/locales.ts')
  return {
    zh: { dict: zh, text: panelText(zh), lines: panelLines(zh) },
    en: { dict: en, text: panelText(en), lines: panelLines(en) },
  }
}

/** Collect actionable bilingual sentence hits once for all three absence claims. */
async function panelClaimHits(patterns, exempt) {
  const panel = await panels()
  return LANGUAGES.flatMap(lang => findClaims(panel[lang].lines, patterns, exempt).hits
    .map(hit => `${lang} ${hit.key}: ${quote(hit.line)}`))
}

/**
 * Check subject anchors before the verdict: an empty document must not satisfy an absence claim.
 * @param {{ id: string, issue: string, debt?: object|null,
 *           requires?: {lang: 'zh'|'en', pattern: RegExp, why: string}[],
 *           run: () => Promise<{ok: boolean, detail: string}> }} claim
 */
function defineClaim({ id, issue, debt = null, requires = [], run, ...carried }) {
  return {
    id,
    issue,
    debt,
    requires,
    ...carried,
    async run() {
      if (requires.length > 0) {
        const panel = await panels()
        const missing = requires.filter(req => !req.pattern.test(panel[req.lang].text))
        if (missing.length > 0) {
          return {
            ok: false,
            detail: 'the sentence this claim is about is gone: '
              + missing.map(m => `${m.lang} ${String(m.pattern)} (${m.why})`).join('; ')
              + '. Re-register the claim against the new wording, or delete the claim in the same '
              + 'commit — an absence is otherwise satisfied by a document that no longer says '
              + 'anything.',
          }
        }
      }
      return run()
    },
  }
}

/** Independent coverage list: deleting a numeric claim must redden the completeness claim. */
export const WATCHED_CONSTANTS = [
  ['src/host/wsl-skills.ts', 'MAX_SCAN_DEPTH', 'the panel states the scan depth'],
  ['src/host/wsl-skills.ts', 'MAX_SKILL_ROOTS', 'the panel states the number of skill directories'],
  ['src/host/wsl-skills.ts', 'MAX_VISITED_DIRECTORIES', 'the panel states the visited-directory cap'],
  ['src/host/wsl-skills.ts', 'MAX_LINK_RESOLUTIONS', 'the panel states the per-lookup link cap'],
  ['src/host/wsl-skills.ts', 'REFRESH_POLL_MS', 'the panel states the re-check cadence'],
  ['src/host/wsl-skills.ts', 'DISCOVERY_POLL_MS', 'the panel states the re-discovery cadence'],
  ['src/shared/wsl-stdin.ts', 'STDIN_CAP_BYTES', 'the panel states the stdin ceiling'],
]

/** A claim that one source number is stated in both languages. */
function numberClaim({ id, file, name, zh, en, label, not_applicable_without }) {
  return defineClaim({
    id,
    issue: '#52',
    ...(not_applicable_without === undefined ? {} : { not_applicable_without }),
    async run() {
      const value = hostConst(file, name)
      const panel = await panels()
      const results = [
        statesNumberVerdict(panel.zh.text, `zh ${label}`, value, zh),
        statesNumberVerdict(panel.en.text, `en ${label}`, value, en),
      ]
      const failed = results.filter(result => !result.ok)
      return {
        ok: failed.length === 0,
        detail: failed.length === 0
          ? `${name} = ${value} is stated in both languages`
          : failed.map(result => result.detail).join(' | '),
      }
    },
    covered: { file, name },
  })
}

/** One row per invariant; no ordinary-value enumeration or per-language duplicate verdict. */
const NUMBER_CLAIMS = [
  { id: 'skills-scan-depth', file: SKILLS, name: 'MAX_SCAN_DEPTH', label: 'help.usage.body (scan depth)', zh: ['上限 {n} 层目录'], en: ['bounded to {n} levels'] },
  { id: 'skills-max-roots', file: SKILLS, name: 'MAX_SKILL_ROOTS', label: 'help.usage.body (skill directories)', zh: ['{n} 个技能目录'], en: ['{n} skill directories'] },
  { id: 'skills-visited-directories', file: SKILLS, name: 'MAX_VISITED_DIRECTORIES', label: 'help.usage.body (visited directories)', zh: ['{n} 个已访问目录'], en: ['{n} visited directories'] },
  { id: 'skills-link-resolutions', file: SKILLS, name: 'MAX_LINK_RESOLUTIONS', label: 'help.usage.body (link lookups)', zh: ['最多 {n} 条'], en: ['at most {n} per lookup'] },
  { id: 'skills-refresh-poll', file: SKILLS, name: 'REFRESH_POLL_MS', label: 'help.known.body (refresh cadence)', zh: [n => `每 ${n / 1000} 秒`], en: [n => `every ${n / 1000} seconds`] },
  { id: 'skills-discovery-poll', file: SKILLS, name: 'DISCOVERY_POLL_MS', label: 'help.known.body (re-discovery cadence)', zh: [n => `每 ${n / 1000} 秒`], en: [n => `a ${n / 1000}-second walk`] },
  { id: 'stdin-ceiling', file: 'src/shared/wsl-stdin.ts', name: 'STDIN_CAP_BYTES', label: 'help.usage.body (stdin ceiling)', zh: [n => `${n / 1024} KiB`], en: [n => `${n / 1024} KiB`], not_applicable_without: 'src/shared/wsl-stdin.ts' },
]

/** Watched constants whose subject file is present on this baseline. */
export const APPLICABLE_WATCHED_CONSTANTS = WATCHED_CONSTANTS.filter(([file]) => subjectExists(file))

export const CLAIMS = [
  ...NUMBER_CLAIMS.map(numberClaim),

  defineClaim({
    id: 'panel-names-the-version',
    issue: '#52',
    async run() {
      const version = packageVersion()
      const panel = await panels()
      const wrong = LANGUAGES.filter(lang => !(panel[lang].dict['help.news.title'] ?? '').includes(version))
      return {
        ok: wrong.length === 0,
        detail: wrong.length === 0
          ? `help.news.title names ${version} in both languages`
          : `${wrong.join(' and ')} help.news.title does not name the package version ${version}`,
      }
    },
  }),
  defineClaim({
    id: 'panel-names-every-registered-tool',
    issue: '#52',
    async run() {
      const tools = registeredToolNames()
      if (tools.length < 4) {
        return { ok: false, detail: `derived only ${tools.length} tool name(s): ${JSON.stringify(tools)}` }
      }
      const panel = await panels()
      const missing = []
      for (const lang of LANGUAGES) {
        for (const tool of tools) {
          if (!panel[lang].text.includes(tool)) missing.push(`${lang}:${tool}`)
        }
      }
      return {
        ok: missing.length === 0,
        detail: missing.length === 0
          ? `both panels name all of ${tools.join(', ')}`
          : `the panel never names ${missing.join(', ')} — a capability the user cannot discover`,
      }
    },
  }),
  defineClaim({
    id: 'panel-does-not-present-pty-as-the-default-bash',
    issue: '#52',
    not_applicable_without: 'src/host/wsl-bash-tool.ts',
    requires: [
      { lang: 'zh', pattern: /会话 shell/, why: 'the sentence naming which shell provides bash' },
      { lang: 'en', pattern: /session shell/, why: 'the sentence naming which shell provides bash' },
    ],
    async run() {
      const shell = sessionShellDefault()
      if (shell === undefined) {
        throw new Error('parity/claims: could not read the session-shell contract from src/index.ts '
          + "(expected the `DSH_WSL_PTY_SHELL === '1' ? 'pty' : 'session'` ternary).")
      }
      if (shell !== 'session') return { ok: true, detail: `the default shell is ${shell}; nothing to check` }
      const hits = await panelClaimHits(PROVIDES_BASH_FROM_PTY, namesTheOptIn)
      return {
        ok: hits.length === 0,
        detail: hits.length === 0
          ? 'no sentence makes PTY the provider of `bash`'
          : `PTY is described as what provides \`bash\` while the default is the pipe-driven session `
            + `shell (PTY is opt-in via DSH_WSL_PTY_SHELL=1): ${hits.join(' | ')}`,
      }
    },
  }),

  defineClaim({
    id: 'panel-denies-run-in-background',
    not_applicable_without: 'src/host/wsl-bash-tool.ts',
    issue: '#52 (baseline: the merged issue51 tip)',
    requires: [
      { lang: 'zh', pattern: /后台任务/, why: 'the sentence about work that outlives a call' },
      { lang: 'en', pattern: /background job/, why: 'the sentence about work that outlives a call' },
    ],
    debt: {
      owed: 'src/client/locales.ts help.usage.body tells the user that `bash` has no '
        + '`run_in_background` parameter and ignores one. `src/host/wsl-bash-tool.ts` declares the '
        + 'parameter in `BashArgs`, puts it in the tool\'s `parameters` schema, branches on it to '
        + 'return `kind: \'background\'`, and the same tool\'s own description tells the model to '
        + 'pass `run_in_background: true` for work that must outlive one call. The panel contradicts '
        + 'the tool it documents, and the model reads the other side of that contradiction.',
      repair: 'Correct the panel sentence in both languages: drop the denial and describe the '
        + 'parameter, as the tool description already does. Owned by whoever next touches the help '
        + 'text — this round ships tests only, so the red is declared rather than fixed.',
    },
    async run() {
      const declares = bashSchemaDeclaresRunInBackground()
      if (!declares) {
        return { ok: true, detail: 'the bash schema no longer declares run_in_background; the panel matches' }
      }
      const hits = await panelClaimHits(DENIES_RUN_IN_BACKGROUND, scopesTheParameterItself)
      return {
        ok: hits.length === 0,
        detail: hits.length === 0
          ? 'no sentence denies the parameter the schema declares'
          : `the panel denies a parameter the mounted tool declares and uses: ${hits.join(' | ')}`,
      }
    },
  }),
  defineClaim({
    id: 'panel-claims-a-ten-second-cache',
    issue: '#52 (baseline: the merged issue51 tip)',
    requires: [
      { lang: 'zh', pattern: /技能目录/, why: 'the sentence describing skill-catalog discovery' },
      { lang: 'en', pattern: /skill catalog/i, why: 'the sentence describing skill-catalog discovery' },
    ],
    debt: {
      owed: 'src/client/locales.ts says the skill catalog is "cached per scan root for 10 seconds". '
        + 'The skills provider has no TTL: `src/host/wsl-skills.ts` re-checks a served scan root '
        + 'every `REFRESH_POLL_MS` (3 s) and runs a full re-discovery every `DISCOVERY_POLL_MS` '
        + '(30 s), and its own comment records that 10 s was the *old* value of the refresh poll '
        + 'before the two-tier split. The sentence describes a mechanism that was replaced.',
      repair: 'Restate the sentence as the two cadences it actually has (re-check ~3 s, full '
        + 're-discovery ~30 s) — the same two numbers `help.known.body` already states. Owned by '
        + 'whoever next touches the help text.',
    },
    async run() {
      const hits = await panelClaimHits(CLAIMS_CACHE_TTL, deniesTheLifetime)
      return {
        ok: hits.length === 0,
        detail: hits.length === 0
          ? 'no sentence claims a cache lifetime the provider does not have'
          : `a time-to-live is claimed but the provider polls instead: ${hits.join(' | ')}`,
      }
    },
  }),

  // Positive claims cannot notice a deleted claim; this independent registry can.
  defineClaim({
    id: 'every-watched-constant-is-claimed',
    issue: '#52',
    async run() {
      const covered = new Set(CLAIMS.filter(claim => claim.covered !== undefined)
        .map(claim => `${claim.covered.file}#${claim.covered.name}`))
      const uncovered = WATCHED_CONSTANTS
        .map(([file, name, why]) => ({ key: `${file}#${name}`, why }))
        .filter(entry => !covered.has(entry.key))
      if (uncovered.length === 0) {
        return {
          ok: true,
          detail: `all ${WATCHED_CONSTANTS.length} watched constant(s) are claimed: `
            + `${[...covered].join(', ')}`,
        }
      }
      return {
        ok: false,
        detail: `${uncovered.length} constant(s) the panel makes statements about have no claim: `
          + uncovered.map(entry => `${entry.key} (${entry.why})`).join('; ')
          + '. Either re-register the claim or drop the entry from WATCHED_CONSTANTS in the same '
          + 'commit — a number the panel states with nothing checking it is the shape this gate exists '
          + 'to refuse.',
      }
    },
  }),
]

/** Claims whose subject is present and can actually be compared. */
export const APPLICABLE_CLAIMS = CLAIMS.filter(claim =>
  claim.not_applicable_without === undefined || subjectExists(claim.not_applicable_without))
/** Claims this baseline cannot compare, named so the report can list them. */
export const INAPPLICABLE_CLAIMS = CLAIMS.filter(claim => !APPLICABLE_CLAIMS.includes(claim))

export const GREEN_CLAIMS = APPLICABLE_CLAIMS.filter(claim => claim.debt === null)
export const DECLARED_RED_CLAIMS = APPLICABLE_CLAIMS.filter(claim => claim.debt !== null)
