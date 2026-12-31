/** D6 / P11a: a host without webServer must get a named refusal, not a crash. */
import { expect } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { loadPlugin } from '../lib/subject.mjs'

await runProbe('P11A-HOST-ABSENCE', async () => {
  const { fileUrl } = await import('../lib/subject.mjs')
  const { Context: CordisContext } = await import(fileUrl(`${ROOT}/node_modules/@deepseek-ai/cordis/lib/index.js`))
  const mod = await loadPlugin(ROOT)
  const ctx = new CordisContext()
  // Oracle precondition: this host genuinely lacks webServer.
  expect(ctx.get('webServer') === undefined, { webServer: ctx.get('webServer') }, 'fixture unexpectedly provides webServer')
  let error = null
  const warnings = []
  const originalWarn = console.warn
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')) }
  try {
    mod.apply(ctx, {})
  } catch (e) {
    error = String(e)
  } finally {
    console.warn = originalWarn
  }
  expect(error === null, { error }, `apply crashed when webServer is absent: ${error}`, 'missing-web-server')
  expect(warnings.some(line => line.includes('webServer') && line.includes('dialog data route')),
    { warnings }, 'missing webServer was silently skipped without a named warning')
  return { applyThrew: false, namedWarning: true }
})
