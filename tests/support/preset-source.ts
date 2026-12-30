// Preserve the host's entry-list dialect, including whitespace and !!js expressions.
// Building text lets the tests catch YAML parser and emission failures independently.
export const compose = (...rows: string[]) => rows.join('\n\n') + '\n'
const indent = (text: string) => text.replace(/^./gm, '    $&')
export function row(id: string, config = '', pkg = id) {
  return `- id: ${id}\n  name: '@deepseek-ai/dsh-${pkg}'` + (config ? '\n  config:\n' + indent(config) : '')
}
export function group(id: string, isolate: string, rows: string) {
  const realm = isolate ? `  isolate:\n${indent(isolate)}\n` : ''
  return `- id: ${id}\n  name: cordis:group\n  group: true\n${realm}  config:\n${indent(rows)}`
}
export const persona = (text: string) => row('persona', text)
export const sentence = 'You are a coding agent.'
export const suffix = 'Your working directory is {{cwd}}.'
export const folded = (key: string, value = sentence) => `${key}: >-\n  ${value}`
export const complete = 'text: You are a helpful software engineer assistant.\ncomplete: true'
export const fixed = persona(complete + '\nincludeRuntimeContext: false')
// Keep the package literal visible to the consumer ledger in the actual fixture.
export const editor = "- id: str-replace-editor\n  name: '@deepseek-ai/dsh-tool-str-replace-editor'\n  config:\n    maxOutputChars: 16000"
export const customBash = `- id: custom-bash
  name: ./custom-bash.mjs
  disabled: !!js process.platform !== 'win32'
  config:
    bashPath: 'C:\\Program Files\\Git\\bin\\bash.exe'`
export const fs = row('tool-fs')
export const skill = row('skill-filesystem')
export const bash = row('tool-bash')
export const search = row('tool-fs-search')
export const jobs = row('tool-jobs')
export const pwsh = "- id: tool-pwsh\n  name: '@deepseek-ai/dsh-tool-pwsh'"
export const winDisabled = "\n  disabled: !!js process.platform === 'win32'"
export const dataExport = "- id: data-export\n  name: '@me/dsh-data-export'"
export const dataPersona = persona('text: You are a data-mode agent.')
export const standardPersona = '# standard\n' + persona(folded('suffix', suffix))
export const pty = row('pty', '', 'terminal')
export const terminalRows = (config = '') => [
  pty, row('terminal-bash', config), row('persistent-bash', config, 'tool-bash-persistent'),
]
export const minimalPreset = (...terminals: string[]) => compose(persona(complete),
  group('persistent-shell', 'terminals: true', terminals.join('\n')))
export const source = (name: string, order: number, text: string) => ({ name, order, text })
export const dataPreset = source('Data mode', 8, compose(dataPersona, fs))
