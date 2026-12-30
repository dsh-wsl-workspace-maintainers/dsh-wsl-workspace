// Run the built tool through its registration, in a child with --import
// installed before the shipped module loads. Observe AbortSignal identity here
// because it cannot survive serialization to the parent.
import { fakeArmed, fakeCalls } from './fake-child-process.mjs'
import { apply } from '../../lib/wsl-search.js'

const { config, tool = 'grep', cwd = '/home/m/ws', input, signal, preAbort } = JSON.parse(process.argv[2])
const tools = new Map()
const registry = { register: entry => tools.set(entry.name, entry) }
apply({
  get: key => key === 'tools' ? registry : undefined,
  effect(fn) { fn(); return () => {} },
}, config)
const controller = new AbortController()
if (preAbort) controller.abort()
const exec = {
  agent: { session: { header: { cwd } } },
  signal: preAbort || signal ? controller.signal : undefined,
}
const armedBefore = fakeArmed()
let outcome
try {
  const args = tool === 'grep' ? { pattern: 'TODO', ...input } : { pattern: '**/*.ts' }
  outcome = { kind: 'result', value: await tools.get(tool).execute(args, exec) }
} catch (error) {
  const { name, code, message } = error
  outcome = { kind: 'thrown', name, code, message, isSearchError: name === 'SearchError' }
}
const calls = fakeCalls().map(({ file, args, matched, sync, options = {} }) => {
  const { signal, ...rest } = options
  const hasSignal = Object.hasOwn(options, 'signal')
  return {
    file, args, matched, sync: sync === true, options: rest, optionKeys: Object.keys(options),
    hasSignal, signalIdentity: hasSignal && signal === exec.signal,
  }
})
console.log('PROBE:' + JSON.stringify({
  armedBefore, armedAfter: fakeArmed(), outcome, calls, signalAborted: controller.signal.aborted,
}))
