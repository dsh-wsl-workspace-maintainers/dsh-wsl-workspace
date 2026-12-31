// The catalog chooses the mutation and probe. This independent table describes
// the only observation that can count as detecting that specific regression.
const targets = {
  D1: ['P2-ENCODING', 'odd-utf8', r => r.hex === '610062' && r.decoded === 'a'],
  D2: ['P6-TERMINATION', 'cancel-kind', r => r.timedOut === true && r.aborted === false && r.error === null],
  D3: ['P3-TRUNCATION', 'spill-label', r => r.truncated === false && r.spillMatches === true],
  D4: ['P7-CLEANUP', 'foreground-exit', r => Number.isInteger(r.count) && r.count > 0 && Array.isArray(r.lines)
    && r.lines.length === r.count && r.lines.every(line => typeof line === 'string' && /^[1-9]\d*:/.test(line))],
  D5: ['P9-DRIVE-CWD', 'drive-refused', r => r.refused === true && typeof r.expectedLinuxCwd === 'string' && r.expectedLinuxCwd.startsWith('/mnt/')],
  D6: ['P11A-HOST-ABSENCE', 'missing-web-server', r => /^TypeError: Cannot read properties of undefined \(reading 'register'\)$/.test(r.error)],
  D7: ['P11B-SEAM', 'execute-present', r => r.execute === 'undefined'],
  D8: ['P16-CLIENT-E2E', 'healthy-strip', r => r.sawMarker === true && Number.isInteger(r.matched) && r.matched > 0 && Number.isInteger(r.healthyErrors) && r.healthyErrors > 0],
  144: ['variants.test.ts', 'subagent-boundary', r => r.actual === true && r.expected === false && r.operator === 'strictEqual'],
  146: ['P14-SUBPROCESS', 'realm-argv', r => Array.isArray(r.argv) && r.argv[3] === '--cd-BROKEN'
    && r.argv.join('|') === ['wsl.exe', '-d', process.env.DSH_DRILL_DISTRO ?? 'Ubuntu', '--cd-BROKEN', '/tmp', '--', 'bash', '-c', 'echo hi'].join('|')],
}

export function classify(key, result) {
  const target = targets[key]
  const msg = result.reading
  if (!target || result.error || result.signal || result.timedOut || !msg || msg.id !== target[0]
      || msg.skipped || !msg.reading || typeof msg.reading !== 'object' || Array.isArray(msg.reading)) return 'HARNESS_ERROR'
  if (result.code === 0 && msg.ok === true && !msg.error && !msg.assertion) return 'GREEN'
  if (result.code !== 1 || msg.ok !== false || msg.assertion !== target[1]) return 'HARNESS_ERROR'
  return target[2](msg.reading) === true ? 'TARGET' : 'HARNESS_ERROR'
}

export function verdict(mutated, restored) {
  if (restored !== 'GREEN') return 'RESTORE_ERROR'
  return mutated === 'TARGET' ? 'CAUGHT' : mutated === 'GREEN' ? 'MISSED' : 'HARNESS_ERROR'
}

// Ignore ordinary host diagnostics, reject missing or ambiguous JSON reports.
export function parseReading(text) {
  const rows = []
  for (const line of text.split('\n')) {
    try { rows.push(JSON.parse(line)) } catch { /* diagnostics */ }
  }
  return rows.length === 1 ? rows[0] : null
}

export function hostVerdict(arm, code) {
  const observed = reading => reading?.sawMarker === true && Number.isInteger(reading.matched)
    && reading.matched > 0 && reading.healthyErrors === 0
  if (arm?.id !== 'D8' || arm.copyRemoved !== true || !observed(arm.baseline?.reading) || !observed(arm.restored?.reading)
      || classify('D8', { code: arm.baseline.code, reading: arm.baseline }) !== 'GREEN') return 'HARNESS_ERROR'
  const actual = verdict(...[arm.mutated, arm.restored].map(reading => classify('D8', { code: reading?.code, reading })))
  return arm.verdict === actual && code === (actual === 'CAUGHT' ? 0 : 1) ? actual : 'HARNESS_ERROR'
}
