/**
 * The bounded shapes of one variant-failure report.
 *
 * Both limits are user-facing: the route serves a failure list and a per-failure reason to the
 * dialog, so slicing a reason by code unit would cut an astral character in half (and answer invalid
 * UTF-8), and an unbounded list would grow the boot record in a long-lived host. Each cap's dropped
 * remainder is named rather than silently omitted, so the dialog can say what it is not showing.
 */
export const MAX_VARIANT_REASON_CHARS = 300

export function displayReason (reason: string): string {
  const characters = Array.from(reason)
  if (characters.length <= MAX_VARIANT_REASON_CHARS) return reason
  return `${characters.slice(0, MAX_VARIANT_REASON_CHARS).join('')}…`
}

/** The failure-list cap: a roster that fails every apply must not grow the boot record without end. */
export const MAX_VARIANT_FAILURES = 16

/**
 * Split a boot's failures into the prefix the route keeps and the count the cap dropped.
 * @param failures - the failures in arrival order.
 * @returns the kept prefix and how many were dropped.
 */
export function capFailures<T> (failures: readonly T[]): { kept: T[]; truncated: number } {
  const kept = failures.slice(0, MAX_VARIANT_FAILURES)
  return { kept, truncated: failures.length - kept.length }
}