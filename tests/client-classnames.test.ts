// Styles are embedded in a TypeScript string. Compare both sides so a
// missing rule (dww-action--wide) and an orphan selector are both visible.
// A missing modifier needs a ticket. An unstyled container needs a reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const clientDir = join(import.meta.dirname, '..', 'src', 'client')
const UNSTYLED = new Map<string, string>()
const MISSING_MODIFIER_RULES = new Map<string, string>()
const exempt = (token: string) => UNSTYLED.has(token) || MISSING_MODIFIER_RULES.has(token)

function isRealModifier(token: string): boolean {
  const separator = token.indexOf('--')
  if (separator <= 0) return false
  return usedByToken.has(token.slice(0, separator))
}

// Capture individual literals in expressions as well as space-separated
// classes in a single literal. Ids and labels use a separate vocabulary.
function* classNamesIn(source: string) {
  const attr = /className\s*=\s*(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|"[^"]*"|'[^']*'|`[^`]*`)/g
  for (const [, attribute] of source.matchAll(attr)) {
    if (!attribute) continue
    for (const [, token] of attribute.matchAll(/[`'"](dww-[A-Za-z0-9_-]+)[`'"]/g)) {
      if (token) yield token
    }
    for (const [, chunk] of attribute.matchAll(/["'`]([^"'`]*)["'`]/g)) {
      for (const word of chunk?.split(/\s+/) ?? []) if (/^dww-[A-Za-z0-9_-]+$/.test(word)) yield word
    }
  }
}

// Only inspect selector positions, including the continuation of a list.
function definedSelectors(styles: string): Set<string> {
  const defined = new Set<string>()
  for (const rawLine of styles.split('\n')) {
    const line = rawLine.trim()
    if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue
    const brace = line.indexOf('{')
    const scope = brace >= 0 ? line.slice(0, brace) : (/^[.,&]/.test(line) ? line : '')
    for (const match of scope.matchAll(/\.dww-[A-Za-z0-9_-]+/g)) defined.add(match[0].slice(1))
  }
  return defined
}

const usedByToken = new Map<string, string>()
const ids = new Set<string>()
const labels = new Set<string>()
const duplicates: string[] = []
for (const file of readdirSync(clientDir)) {
  if (!/\.tsx?$/.test(file) || file === 'styles.ts') continue
  const source = readFileSync(join(clientDir, file), 'utf8')
  for (const token of classNamesIn(source)) if (!usedByToken.has(token)) usedByToken.set(token, file)
  const local = new Set<string>()
  for (const [, attr, name] of source.matchAll(/\b(id|htmlFor)\s*=\s*["'`](dww-[A-Za-z0-9_-]+)["'`]/g)) {
    if (!name) continue
    if (attr === 'htmlFor') labels.add(name)
    else {
      if (local.has(name)) duplicates.push(`${file}: ${name}`)
      local.add(name)
      ids.add(name)
    }
  }
}
const defined = definedSelectors(readFileSync(join(clientDir, 'styles.ts'), 'utf8'))
const missing = [...usedByToken.keys()].filter(token => !defined.has(token))

test('the scan actually finds classNames (a regex that matched nothing would pass vacuously)', () => {
  assert.ok(usedByToken.size >= 25, `expected dozens of classNames, found ${usedByToken.size}`)
  assert.ok(defined.size >= 25, `expected dozens of selectors, found ${defined.size}`)
  assert.ok(usedByToken.has('dww-card'), 'dww-card must be seen as used')
  assert.ok(defined.has('dww-card'), 'dww-card must be seen as styled')
})

test('every applied className has a rule or a stated reason', () => {
  const unexplained = missing.filter(token => !exempt(token))
    .map(token => `${token} (applied in ${usedByToken.get(token)}, no rule in styles.ts)`)
  assert.deepEqual(unexplained, [], `unstyled classNames: ${unexplained.join('; ')}`)
})

test('a real modifier without a rule owes a ticket, and an unstyled container owes a reason', () => {
  const unregistered = missing.filter(token => isRealModifier(token) && !MISSING_MODIFIER_RULES.has(token))
  assert.deepEqual(unregistered, [], `unstyled modifiers registered nowhere: ${unregistered.join(', ')}`)

  for (const [token, reason] of MISSING_MODIFIER_RULES) {
    assert.ok(isRealModifier(token), `${token} is registered as a modifier but has no applied block — `
      + 'move it to UNSTYLED with a reason')
    assert.match(reason, /#\d+/, `${token} is exempted without a ticket reference`)
    assert.ok(reason.length > 40, `${token} has a stub reason`)
  }
  for (const [token, reason] of UNSTYLED) {
    assert.ok(!isRealModifier(token), `${token} is a real modifier — it must be registered with a ticket`)
    assert.ok(reason.length > 40, `${token} has a stub reason`)
  }
})

test('an exemption is not left behind once the rule exists', () => {
  const stale = [...UNSTYLED.keys()].filter(token => defined.has(token))
  assert.deepEqual(stale, [], `${stale.join(', ')} now have rules — delete the exemption line`)
  const fixedModifiers = [...MISSING_MODIFIER_RULES.keys()].filter(token => defined.has(token))
  assert.deepEqual(fixedModifiers, [],
    `${fixedModifiers.join(', ')} got their rules — delete the registration, that deletion is the closure`)
})

test('no selector is defined that nothing applies', () => {
  const orphan = [...defined].filter(token => !usedByToken.has(token) && !exempt(token))
  assert.deepEqual(orphan, [], `rules with no consumer: ${orphan.join(', ')}`)
})

test('ids are unique per dialog and every htmlFor has a matching id', () => {
  assert.deepEqual(duplicates, [], `duplicate dialog ids: ${duplicates.join(', ')}`)
  assert.ok(ids.size > 0, 'the scan must see the dialog ids or this assertion is vacuous')
  const dangling = [...labels].filter(label => !ids.has(label))
  assert.deepEqual(dangling, [], `htmlFor without an element id: ${dangling.join(', ')}`)
})
