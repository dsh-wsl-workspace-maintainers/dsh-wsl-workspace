// #44 reg.exe was observed to write ASCII, whereas wsl.exe may use UTF-16LE.
// Guard both parsers against drift and against agreeing on a shared failure.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { discover } from './support/discovery.ts'

test('the async and sync default-distro readers agree on one registry answer', () => {
  const guid = '{ce0fc2a6-29d7-467c-996a-eab37c96b876}'
  const distro = 'Ubuntu-24.04 LTS'
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'
  const query = (field: string, value: string) => ({
    match: { file: 'reg.exe', argsContains: ['/v', field] }, code: 0,
    stdout: { text: `\r\n${key}\\${guid}\r\n    ${field}    REG_SZ    ${value}\r\n\r\n` },
  })
  const report = discover('registry', [query('DefaultDistribution', guid), query('DistributionName', distro)])
  assert.equal(report.async, distro, `defaultDistro got ${JSON.stringify(report.async)}`)
  assert.equal(report.sync, distro, `defaultDistroSync got ${JSON.stringify(report.sync)}`)
  assert.equal(String(report.sync), String(report.async), 'String(buffer) and textOf(buffer) agree on the registry name')
})
