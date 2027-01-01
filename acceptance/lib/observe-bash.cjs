// Loaded only inside the disposable L4 web host. Keep only the S1 workspace
// identifier and launcher count, never record the command, path or environment.
const { subscribe } = require('node:diagnostics_channel')
const { appendFileSync } = require('node:fs')
const sink = process.env.DSH_DRILL_LAUNCHES
// npm-host.ps1 installs this one preload on the disposable web host. Keep its
// subscription here, but do not inject it into the PTY relay. With a UNC cwd
// Node resolves --require against the share parent and can fail before main
// with ERR_INVALID_PACKAGE_CONFIG (\\wsl.localhost\package.json).
if (sink) {
  const preload = '--require="' + __filename.replaceAll('\\', '/') + '"'
  const options = (process.env.NODE_OPTIONS ?? '').replace(preload, '').trim()
  if (options) process.env.NODE_OPTIONS = options
  else delete process.env.NODE_OPTIONS
}
if (sink) subscribe('child_process', ({ process: child }) => {
  child.once('spawn', () => {
    const args = child.spawnargs
    if (!args || !args.includes('--norc') || !args.includes('-i')) return
    const cwd = args.find(arg => /^\/tmp\/dsh-l4-ws-[0-9a-f]{16}$/.test(arg))
    const count = args.filter(arg => /(?:^|[\\/])wsl(?:\.exe)?$/i.test(arg)).length
    if (cwd && count) appendFileSync(sink, JSON.stringify({
      workspace: cwd.slice(5), count, isolated: process.env.DSH_WSL_SUBPROCESS === '1',
    }) + '\n')
  })
})
