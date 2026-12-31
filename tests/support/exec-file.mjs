// A static ESM binding must see both --import and a later explicit installation.
import { execFile } from 'node:child_process'
import { fakeArmed, fakeCalls, installFakeChildProcess } from './fake-child-process.mjs'

const manual = JSON.parse(process.argv[2])
const beforeImport = fakeArmed()
if (manual) installFakeChildProcess()
execFile('wsl.exe', manual ? ['-l'] : ['-l', '-q'], { encoding: 'buffer' }, (error, stdout, stderr) => {
  const report = {
    beforeImport, armed: fakeArmed(),
    calls: fakeCalls().length,
    error: error ? { message: error.message, code: error.code, signal: error.signal } : null,
    stdoutIsBuffer: Buffer.isBuffer(stdout),
    decodedUtf16: Buffer.isBuffer(stdout) ? stdout.toString('utf16le') : String(stdout),
    sawWindowsHide: fakeCalls()[0]?.options?.windowsHide ?? null,
  }
  console.log('PROBE:' + JSON.stringify(report))
})
