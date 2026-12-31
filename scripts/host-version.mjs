// Shared by the consumer ledger and the registry probe, which runs before
// npm ci. A release sorts after its prereleases. Numeric parts compare as
// numbers (rc.10 follows rc.2), then come non-numeric identifiers.
export function compareVersions(left, right) {
  const parts = value => value.split('+', 1)[0].split(/-(.*)/)
  const [a, preA] = parts(left)
  const [b, preB] = parts(right)
  const x = a.split('.').map(Number)
  const y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0)
    if (diff) return diff
  }
  if (preA === undefined || preB === undefined) return preA === preB ? 0 : preA === undefined ? 1 : -1
  const numeric = value => /^\d+$/.test(value)
  // Numeric semver identifiers have no leading zeroes. Compare their
  // lengths first to avoid losing precision for long identifiers.
  const p = preA.split('.')
  const q = preB.split('.')
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    if (p[i] === q[i]) continue
    if (numeric(p[i]) !== numeric(q[i])) return numeric(p[i]) ? -1 : 1
    if (numeric(p[i]) && p[i].length !== q[i].length) return p[i].length - q[i].length
    return p[i] < q[i] ? -1 : 1
  }
  return p.length - q.length
}
