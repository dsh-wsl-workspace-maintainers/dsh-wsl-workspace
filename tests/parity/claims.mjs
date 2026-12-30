// One registry for the unit tests and the docs runner. A debt must still fail
// when evaluated. A missing subject, an evaluation error and a paid debt
// have distinct outcomes, so the runner needs the original claim metadata.
import {
  hostConst, objectBody, packageVersion, panelContent, read,
  registeredToolNames, sessionShellDefault, subjectExists,
} from './derive.mjs'
import { findClaims, quote, statesNumberVerdict, verdict } from './assertions.mjs'

const SKILLS = 'src/host/wsl-skills.ts'
const BASH = 'src/host/wsl-bash-tool.ts'
const STDIN = 'src/shared/wsl-stdin.ts'
const languages = ['zh', 'en']

// The PTY opt-in concerns the shell. It cannot excuse a sentence denying
// background jobs. Only an explicit restriction on that parameter can.
const DENIES_RUN_IN_BACKGROUND = [
  /bash\s*本身没有\s*run_in_background/,
  /`bash`[^.]{0,60}\bhas no\b[^.]{0,40}run_in_background/i,
  /`bash`[^.]{0,60}\bignores?\b[^.]{0,40}run_in_background/i,
]
const namesTheOptIn = line => line.includes('DSH_WSL_PTY_SHELL')
const scopesTheParameterItself = line =>
  /(只有在|only |only under|opt[ -]?in)[^。.]{0,40}(那一档|档|tier|this parameter|the parameter)/i.test(line)
  || /run_in_background[^。.]{0,40}(只有在|only)/i.test(line)

// A correction such as “not cached for 10 seconds” must retire the TTL debt.
const CLAIMS_CACHE_TTL = [
  /缓存\s*\d+\s*秒/,
  /cached[^.]{0,40}for\s*\d+\s*seconds?/i,
]
const deniesTheLifetime = line =>
  /(不|没有|无|不再|并非)\s*(缓存|cached?)/i.test(line)
  || /\bnot\s+cached\b|\bno\s+cache\b|\bnever\s+cached\b/i.test(line)

// A schema fragment once hid a real parameter. Require the model-facing
// description and the complete object to agree before judging the panel.
function bashSchemaDeclaresRunInBackground() {
  const body = objectBody(BASH, /parameters:\s*\{/)
  const declared = /^\s+run_in_background:\s*\{/m.test(body)
  const descriptionTellsTheModel = /pass\s+`run_in_background: true`/.test(read(BASH))
  if (declared !== descriptionTellsTheModel) {
    throw new Error('parity/claims: the bash tool\'s schema and its own description disagree about '
      + `run_in_background (schema says ${declared}, description says ${descriptionTellsTheModel}). `
      + 'One of the two derivations is reading the wrong thing; settle that before trusting either.')
  }
  return declared
}

async function panels() {
  const locales = await import('../../src/client/locales.ts')
  return languages.map(lang => {
    const dict = locales[lang]
    return { lang, dict, ...panelContent(dict) }
  })
}

function claim({ id, issue = '#52', debt = null, requires = [], run, ...metadata }) {
  return { id, issue, debt, requires, ...metadata, run }
}

// Keep this list independent of numberClaim. Deleting a check must leave
// behind an unclaimed constant, even if the remaining panel text is correct.
export const WATCHED_CONSTANTS = [
  ['src/host/wsl-skills.ts', 'MAX_SCAN_DEPTH', 'the panel states the scan depth'],
  ['src/host/wsl-skills.ts', 'MAX_SKILL_ROOTS', 'the panel states the number of skill directories'],
  ['src/host/wsl-skills.ts', 'MAX_VISITED_DIRECTORIES', 'the panel states the visited-directory cap'],
  ['src/host/wsl-skills.ts', 'MAX_LINK_RESOLUTIONS', 'the panel states the per-lookup link cap'],
  ['src/host/wsl-skills.ts', 'REFRESH_POLL_MS', 'the panel states the re-check cadence'],
  ['src/host/wsl-skills.ts', 'DISCOVERY_POLL_MS', 'the panel states the re-discovery cadence'],
  ['src/shared/wsl-stdin.ts', 'STDIN_CAP_BYTES', 'the panel states the stdin ceiling'],
]

function numberClaim(id, name, label, zh, en, file = SKILLS) {
  const forms = { zh, en }
  return claim({
    id,
    ...(file === STDIN ? { not_applicable_without: file } : {}),
    covered: { file, name },
    async run() {
      const value = hostConst(file, name)
      const checks = (await panels()).map(({ lang, text }) =>
        statesNumberVerdict(text, `${lang} ${label}`, value, [forms[lang]]))
      return verdict(checks.filter(r => !r.ok), `${name} = ${value} is stated in both languages`,
        failed => failed.map(r => r.detail).join(' | '))
    },
  })
}

// Check both anchors before looking for an offending sentence. Otherwise
// deleting a paragraph could look like fixing the statement it contained.
function absence({ anchors: [zh, en, why], patterns, exempt, skip, success, failure, ...metadata }) {
  const requires = [{ lang: 'zh', pattern: zh, why }, { lang: 'en', pattern: en, why }]
  return claim({
    ...metadata,
    requires,
    async run() {
      const panel = await panels()
      const missing = requires.filter(({ lang, pattern }) => !pattern.test(panel.find(p => p.lang === lang).text))
      if (missing.length) {
        return {
          ok: false,
          detail: 'the sentence this claim is about is gone: '
            + missing.map(m => `${m.lang} ${String(m.pattern)} (${m.why})`).join('; ')
            + '. Re-register the claim against the new wording, or delete the claim in the same '
            + 'commit — an absence is otherwise satisfied by a document that no longer says anything.',
        }
      }
      const reason = skip?.()
      if (reason) return { ok: true, detail: reason }
      const hits = panel.flatMap(({ lang, lines }) => findClaims(lines, patterns, exempt)
        .hits.map(h => `${lang} ${h.key}: ${quote(h.line)}`))
      return verdict(hits, success, rows => failure + rows.join(' | '))
    },
  })
}

const seconds = n => `每 ${n / 1000} 秒`
const kib = n => `${n / 1024} KiB`
export const CLAIMS = [
  numberClaim('skills-scan-depth', 'MAX_SCAN_DEPTH', 'help.usage.body (scan depth)',
    '上限 {n} 层目录', 'bounded to {n} levels'),
  numberClaim('skills-max-roots', 'MAX_SKILL_ROOTS', 'help.usage.body (skill directories)',
    '{n} 个技能目录', '{n} skill directories'),
  numberClaim('skills-visited-directories', 'MAX_VISITED_DIRECTORIES', 'help.usage.body (visited directories)',
    '{n} 个已访问目录', '{n} visited directories'),
  numberClaim('skills-link-resolutions', 'MAX_LINK_RESOLUTIONS', 'help.usage.body (link lookups)',
    '最多 {n} 条', 'at most {n} per lookup'),
  numberClaim('skills-refresh-poll', 'REFRESH_POLL_MS', 'help.known.body (refresh cadence)',
    seconds, n => `every ${n / 1000} seconds`),
  numberClaim('skills-discovery-poll', 'DISCOVERY_POLL_MS', 'help.known.body (re-discovery cadence)',
    seconds, n => `a ${n / 1000}-second walk`),
  numberClaim('stdin-ceiling', 'STDIN_CAP_BYTES', 'help.usage.body (stdin ceiling)', kib, kib, STDIN),

  claim({
    id: 'panel-names-the-version',
    async run() {
      const version = packageVersion()
      const wrong = (await panels()).filter(p => !(p.dict['help.news.title'] ?? '').includes(version))
      return verdict(wrong, `help.news.title names ${version} in both languages`,
        rows => `${rows.map(p => p.lang).join(' and ')} help.news.title does not name the package version ${version}`)
    },
  }),
  claim({
    id: 'panel-names-every-registered-tool',
    async run() {
      const tools = registeredToolNames()
      if (tools.length < 4) {
        return { ok: false, detail: `derived only ${tools.length} tool name(s): ${JSON.stringify(tools)}` }
      }
      const missing = (await panels()).flatMap(({ lang, text }) =>
        tools.filter(name => !text.includes(name)).map(name => `${lang}:${name}`))
      return verdict(missing, `both panels name all of ${tools.join(', ')}`,
        rows => `the panel never names ${rows.join(', ')} — a capability the user cannot discover`)
    },
  }),
  absence({
    id: 'panel-does-not-present-pty-as-the-default-bash',
    not_applicable_without: BASH,
    anchors: [/会话 shell/, /session shell/, 'the sentence naming which shell provides bash'],
    patterns: [/bash\s*由\s*PTY/, /`bash`[^.]{0,60}\bis\b[^.]{0,60}PTY/i],
    exempt: namesTheOptIn,
    // A change to the default can make the same sentence correct.
    skip() {
      const shell = sessionShellDefault()
      if (shell === undefined) {
        throw new Error('parity/claims: could not read the session-shell contract from src/index.ts '
          + "(expected the `DSH_WSL_PTY_SHELL === '1' ? 'pty' : 'session'` ternary).")
      }
      if (shell !== 'session') return `the default shell is ${shell}; nothing to check`
    },
    success: 'no sentence makes PTY the provider of `bash`',
    failure: 'PTY is described as what provides `bash` while the default is the pipe-driven session '
      + 'shell (PTY is opt-in via DSH_WSL_PTY_SHELL=1): ',
  }),
  absence({
    id: 'panel-denies-run-in-background',
    not_applicable_without: BASH,
    issue: '#52 (baseline: the merged issue51 tip)',
    anchors: [/后台任务/, /background job/, 'the sentence about work that outlives a call'],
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
    patterns: DENIES_RUN_IN_BACKGROUND,
    exempt: scopesTheParameterItself,
    skip: () => !bashSchemaDeclaresRunInBackground()
      && 'the bash schema no longer declares run_in_background; the panel matches',
    success: 'no sentence denies the parameter the schema declares',
    failure: 'the panel denies a parameter the mounted tool declares and uses: ',
  }),
  absence({
    id: 'panel-claims-a-ten-second-cache',
    issue: '#52 (baseline: the merged issue51 tip)',
    anchors: [/技能目录/, /skill catalog/i, 'the sentence describing skill-catalog discovery'],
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
    patterns: CLAIMS_CACHE_TTL,
    exempt: deniesTheLifetime,
    success: 'no sentence claims a cache lifetime the provider does not have',
    failure: 'a time-to-live is claimed but the provider polls instead: ',
  }),
  claim({
    id: 'every-watched-constant-is-claimed',
    async run() {
      const covered = new Set(CLAIMS.filter(c => c.covered !== undefined)
        .map(c => `${c.covered.file}#${c.covered.name}`))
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
          + uncovered.map(e => `${e.key} (${e.why})`).join('; ')
          + '. Either re-register the claim or drop the entry from WATCHED_CONSTANTS in the same '
          + 'commit — a number the panel states with nothing checking it is the shape this gate exists '
          + 'to refuse.',
      }
    },
  }),
]

// Older branches may lack stdin or bash. Keep the subject on the claim so
// it automatically becomes comparable as soon as that source file lands.
export const APPLICABLE_WATCHED_CONSTANTS = WATCHED_CONSTANTS.filter(([file]) => subjectExists(file))
export const APPLICABLE_CLAIMS = CLAIMS.filter(claim =>
  claim.not_applicable_without === undefined || subjectExists(claim.not_applicable_without))
export const INAPPLICABLE_CLAIMS = CLAIMS.filter(claim => !APPLICABLE_CLAIMS.includes(claim))

export const GREEN_CLAIMS = APPLICABLE_CLAIMS.filter(claim => claim.debt === null)

export const DECLARED_RED_CLAIMS = APPLICABLE_CLAIMS.filter(claim => claim.debt !== null)
