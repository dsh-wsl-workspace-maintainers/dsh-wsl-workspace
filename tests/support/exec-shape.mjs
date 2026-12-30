import childProcess, { execFile } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'

const { wrapped, distro, link } = JSON.parse(process.argv[2])
if (wrapped) {
  for (const method of ['exec', 'execFile']) {
    const original = childProcess[method]
    childProcess[method] = function (file, args, options, callback) {
      if (typeof args === 'function') return original.call(this, file, { windowsHide: true }, undefined, args)
      if (typeof options === 'function') return original.call(this, file, args, { windowsHide: true }, options)
      return original.call(this, file, args, { ...options, windowsHide: true }, callback)
    }
  }
  syncBuiltinESMExports()
}

// Load both subjects only after the wrapper is armed.
const { listDistros, defaultDistro } = await import('../../src/shared/wsl.ts')
const { resolveLinuxSymlink } = await import('../../src/shared/links.ts')
const { joinUnc } = await import('../../src/shared/paths.ts')
const report = { promisifyShapeBroken: false }
try {
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
  const shaped = await promisify(execFile)('reg.exe', ['query', key, '/v', 'DefaultDistribution'])
  report.promisifyShapeBroken = shaped === null || typeof shaped !== 'object' || shaped.stdout === undefined
} catch { /* Missing registry data cannot prove the wrapper is armed. */ }
try { report.distros = await listDistros() }
catch (error) { report.distrosError = String(error?.message || error) }
report.defaultDistro = await defaultDistro() ?? null
try { report.link = await resolveLinuxSymlink(joinUnc(distro, link)) ?? null }
catch (error) { report.linkError = String(error?.message || error) }
console.log('PROBE:' + JSON.stringify(report))
