/** P12 / F1,F5,F6,I6: registration and retirement follow the directory's actual identity. */
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, nonce } from '../lib/oracle.mjs'
import { runProbe } from '../lib/probe.mjs'

const BASE = process.env.DSH_DRILL_HOST_URL
const HOME = process.env.DSH_DRILL_HOME
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

await runProbe('P12-WORKSPACE-STATE', async () => {
  expect(Boolean(BASE && HOME), { BASE: Boolean(BASE), HOME: Boolean(HOME) }, 'set DSH_DRILL_HOST_URL and DSH_DRILL_HOME')
  const origin = new URL(BASE).origin
  const login = await fetch(BASE, { redirect: 'manual' })
  expect(login.status === 303, { status: login.status }, 'login failed')
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? ''
  const call = async (method, params = {}) => {
    const r = await fetch(`${origin}/wsl-workspace/api`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ method, params }),
    })
    return r.json()
  }
  const storeFile = join(HOME, 'wsl-workspaces.json')
  const readStore = () => JSON.parse(readFileSync(storeFile, 'utf8'))
  const dir = join(tmpdir(), `dsh-drill-p12-${nonce()}`)
  mkdirSync(dir, { recursive: true })
  const key = dir.toLowerCase()
  const linuxPath = `/mnt/${dir[0].toLowerCase()}/${dir.slice(3).replace(/\\/g, '/')}`
  try {
    const born = statSync(dir).birthtimeMs
    const reg = await call('registerWindows', { distro: DISTRO, linuxPath })
    expect(reg.ok === true, reg, 'registerWindows failed')
    const disk = readStore()
    expect(disk[key]?.distro === DISTRO && Math.abs((disk[key]?.born ?? 0) - born) < 5000,
      { disk: disk[key], born }, 'disk registration missing or did not stamp directory birth time')
    const listed = await call('listWorkspaces')
    expect(listed.ok && listed.value.includes(key), listed, 'listWorkspaces missed the registered drive path')
    const records = await call('listWorkspaceRecords')
    expect(records.ok && records.value.some(r => r.path === key && r.distro === DISTRO), records, 'listWorkspaceRecords disagreed')

    const removed = await call('removeWorkspace', { path: dir })
    expect(removed.ok === true, removed, 'removeWorkspace failed')
    expect(readStore()[key] === undefined, { key, disk: readStore() }, 'drive registration survived removal')
    const after = await call('listWorkspaces')
    expect(after.ok && !after.value.includes(key), after, 'listWorkspaces still reports the removed path')

    // Same name, different directory identity: must not resurrect a stale registration.
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    expect(readStore()[key] === undefined, { key }, 'recreating the same name resurrected a registration')
    const afterRecreate = await call('listWorkspaces')
    expect(afterRecreate.ok && !afterRecreate.value.includes(key), afterRecreate, 'listWorkspaces resurrected the path')
    const unc = ['\\\\wsl.localhost', DISTRO, 'tmp', 'p12-' + nonce()].join('\\')
    for (const username of ['', 'fixture']) {
      const added = await call('setUser', { path: unc, username })
      expect(added.ok, { ok: added.ok }, 'UNC registration failed')
      const disabled = await call('removeWorkspace', { path: unc, disableAutoBind: true })
      expect(disabled.ok, { ok: disabled.ok }, 'UNC exit failed')
      const visible = await call('listWorkspaceRecords')
      const full = await call('listWorkspaceRecords', { includeDisabled: true })
      const same = row => row.path.toLowerCase() === unc.toLowerCase()
      expect(visible.ok && !visible.value.some(same) && full.ok && full.value.find(same)?.autoBind === false,
        { named: Boolean(username) }, 'UNC exit was not persisted independently of the username')
      const enabled = await call('setUser', { path: unc, username })
      const again = await call('listWorkspaceRecords', { includeDisabled: true })
      expect(enabled.ok && again.ok && !again.value.some(row => same(row) && row.autoBind === false),
        { named: Boolean(username) }, 'adding the UNC workspace again did not restore automatic binding')
    }
    return { key, bornStamped: true, removed: true, noResurrection: true, uncExitAndReentry: true }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
