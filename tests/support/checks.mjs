// Standalone scripts emit named results consumed by run-seams and the replay gate.
export function checks(name, { failFast = false } = {}) {
  let failures = 0, skips = 0
  function check(condition, label) {
    if (condition) return console.log(`ok: ${label}`)
    if (failFast) throw new Error(`${name}: ${label}`)
    failures++
    console.error(`not ok: ${label}`)
  }
  function skip(label, reason) {
    skips++
    console.error(`SKIP: ${label} — platform cannot answer it here (${reason})`)
  }
  function finish(detail = '') {
    const suffix = skips ? ` (${skips} skipped — a skip is not a pass)` : ''
    console.log(failures ? `${name} FAILED (${failures} failing)` : `${name} PASSED${detail}${suffix}`)
    process.exitCode = failures ? 1 : 0
  }
  return { check, skip, finish, get failures() { return failures } }
}
