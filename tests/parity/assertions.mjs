// Keep the spelling actually attempted so failures identify both the
// document and the derived value, including unit conversions.
export function statesNumber(text, value, forms) {
  const attempted = forms.map(form => (typeof form === 'function' ? form(value) : form.replaceAll('{n}', String(value))))
  return { stated: attempted.some(spelling => text.includes(spelling)), attempted }
}

export function statesNumberVerdict(text, label, value, forms) {
  const { stated, attempted } = statesNumber(text, value, forms)
  if (stated) return { ok: true, detail: `${label} states ${value}` }
  return {
    ok: false,
    detail: `${label} does not state ${value}; it was expected to contain one of `
      + `${JSON.stringify(attempted)}. Either the constant moved and this sentence is now stale, `
      + 'or the sentence was reworded and this gate has to learn the new spelling.',
  }
}

export function verdict(errors, success, describe) {
  return errors.length ? { ok: false, detail: describe(errors) } : { ok: true, detail: success }
}

// Each claim supplies its own exemption. A line naming both a tool and
// an opt-in capability can be accurate when it explicitly states the scope.
export function findClaims(lines, patterns, exempt = () => false) {
  return {
    hits: lines.filter(({ line }) => patterns.some(pattern => pattern.test(line)) && !exempt(line)),
  }
}

/** Render a sentence for a failure message, bounded so one long bullet cannot flood the log. */
export function quote(line, limit = 140) {
  return JSON.stringify(line.length > limit ? `${line.slice(0, limit)}…` : line)
}
