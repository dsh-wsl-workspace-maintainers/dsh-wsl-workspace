/**
 * The bounded, user-facing text of one variant failure.
 *
 * The route serves the reason to the dialog; slicing by code unit would cut an astral character in
 * half and answer invalid UTF-8. The marker is deliberate: a 301-character cause that ends mid-word
 * must say it was cut, not look like the host's complete sentence.
 */
export const MAX_VARIANT_REASON_CHARS = 300

export function displayReason (reason: string): string {
  const characters = Array.from(reason)
  if (characters.length <= MAX_VARIANT_REASON_CHARS) return reason
  return `${characters.slice(0, MAX_VARIANT_REASON_CHARS).join('')}…`
}