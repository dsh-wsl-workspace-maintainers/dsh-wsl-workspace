// Compare what the model is told to send, what the schema accepts and
// what the implementation reads. Host-only reads need an explicit reason.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describedParameterNames, registeredToolNames, toolContracts } from './parity/derive.mjs'

const READ_BY_THE_HOST = {
  'bash:description': 'the host renders it beside the tool call; nothing in this repository reads it',
}

// The old bash_background debt was a cross-reference, covered below.
// New entries must identify an invariant and match a real outstanding defect.
const DECLARED = []

function validateLedger(ledger = DECLARED) {
  for (const entry of ledger) {
    if (typeof entry.premise !== 'string' || entry.premise.trim() === '') {
      throw new Error(`tool-contract: ${entry.id} has no premise. An entry must state the invariant it `
        + 'stands for, or nobody can tell a recurrence from a new defect.')
    }
    if (/#[0-9]+/.test(entry.premise) || /\bissue\b/i.test(entry.premise)) {
      throw new Error(`tool-contract: ${entry.id}'s premise names a bug. State it as the invariant.`)
    }
    if (typeof entry.owed !== 'string' || entry.owed.trim().length < 40) {
      throw new Error(`tool-contract: ${entry.id} does not say what is owed.`)
    }
    if (typeof entry.repair !== 'string' || entry.repair.trim().length < 40) {
      throw new Error(`tool-contract: ${entry.id} does not say how to pay it.`)
    }
  }
  return ledger
}

const rows = toolContracts().flatMap(({ file, handled, perTool }) =>
  perTool.map(tool => ({ ...tool, file, handled })))

function violations(field, invalid) {
  return rows.flatMap(row => row[field].filter(name => invalid(row, name))
    .map(name => ({ tool: row.tool, [field === 'declared' ? 'parameter' : field]: name, file: row.file })))
}

function details(entries) {
  return entries.map(({ tool, file, parameter, instructed }) =>
    `  ${tool}: ${parameter ?? instructed}  (${file})`).join('\n')
}

test('the derivation found every tool this repository registers', () => {
  const tools = rows.map(row => row.tool).filter(name => name !== '(unnamed)')
  const registered = registeredToolNames()
  assert.ok(tools.length > 0, 'the derivation found no tools at all, so no parameters were checked')
  assert.ok(tools.length === registered.length,
    `the gate read ${tools.length} tool(s) but the repository registers ${registered.length}`)
  assert.deepEqual([...new Set(tools)].sort(), [...registered].sort(),
    'the tools this gate read are not the tools the repository registers')
})

test('every declared parameter is either read here or declared as the host\'s', () => {
  const unread = violations('declared', (row, name) =>
    !row.handled.includes(name) && READ_BY_THE_HOST[`${row.tool}:${name}`] === undefined)
  assert.deepEqual(unread, [],
    'the schema accepts parameter(s) this repository never reads, which is accepted-and-ignored:\n'
    + details(unread) + '\n  Either the implementation should read it, or add it to READ_BY_THE_HOST with why.')
})

test('every parameter the description instructs is one the schema accepts', () => {
  const otherTools = new Set(['bash', 'bash_background', 'wsl_terminal', 'job_list', 'job_output', 'job_kill', 'grep', 'glob'])
  const notParameterNames = new Set([
    'sudo', 'ssh', 'top', 'htop', 'design', 'export', 'keyboard', 'close', 'list', 'open', 'read', 'send',
  ])
  const unroutable = violations('instructed', (row, name) =>
    !row.declared.includes(name) && !otherTools.has(name) && !notParameterNames.has(name))
  const ledger = validateLedger()
  const undeclared = unroutable.filter(entry => !ledger.some(item => item.match([entry])))
  const retired = ledger.filter(entry => !entry.match(unroutable)).map(entry => entry.id)
  assert.deepEqual(undeclared, [],
    'the description tells the model to pass parameter(s) the schema does not accept:\n' + details(undeclared))
  assert.deepEqual(retired, [],
    `declared red(s) no longer appear: ${retired.join(', ')}. Pay the debt in `
    + 'the same commit that withdraws the entry, or the gate has silently forgotten it.')
})

// Keep the current tool's instructions but drop both names in a cross-reference.
test('the parameter-name extractor still reads what it is supposed to', () => {
  const names = describedParameterNames(
    'For work that must outlive one call pass `run_in_background: true`; it starts a tracked job '
    + '(`job_output` to read). A command that reaches for the keyboard (`sudo`) is caught.',
  )
  assert.deepEqual(names, ['job_output', 'run_in_background', 'sudo'])
  const crossed = describedParameterNames(
    'It is the same producer the `bash` tool\u2019s `run_in_background: true` argument uses, so pass `tty: true`.',
  )
  assert.deepEqual(crossed, ['tty'])
})
