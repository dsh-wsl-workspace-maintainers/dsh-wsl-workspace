// Each consumer gets an independent boot. Rows beside the generated group
// see the host providers, rows inside its config see the isolated providers.
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tempHome } from './plugin-host.mjs'
import { bootFile, canonicalUrl, hostFile, mountedRow } from './host-closure.mjs'
import {
  composition, detachedSession, entryOf, message, overlay, pluginRow, profileDir,
  sandboxRows, sessionWorld, snapshot, toolPackages, webConfig, within, worldRows,
} from './profile-fixture.mjs'

export { entryOf }

export async function consumerProbe({ tag, label, summary, skip, prefix, finish, workspaceRoot: root, sessionId }) {
  const { home: scratch, cleanup } = tempHome(prefix, { activate: false })
  const rows = []
  const add = (id, ok, detail) => rows.push({ id, ok, detail })
  const filter = `${tag.toUpperCase()}_ONLY`
  let armsRun = 0
  let armsFiltered = 0

  // A failed call still gets its own row. Continue the other measurements in this boot.
  async function checkCall(id, run, operation = '', limit = 200) {
    try { add(id, ...await run()) }
    catch (error) {
      const action = operation ? operation + ' ' : ''
      add(id, false, action + 'threw: ' + message(error).slice(0, limit))
    }
  }

  function report() {
    cleanup()
    const partial = armsFiltered > 0
      ? `PARTIAL — ${filter}=${process.env[filter]} ran ${armsRun} of ${armsRun + armsFiltered} arms, not the gate's verdict`
      : ''
    finish(rows, { label, summary, metrics: { armsRun, armsFiltered }, partial })
  }

  if (process.platform !== 'win32') {
    console.error(skip)
    console.log(`${label} PASSED (1 skipped — a skip is not a pass)`)
    process.exit(0)
  }
  const boot = bootFile()
  const preset = hostFile('@deepseek-ai/dsh-web-app', { subpath: ['presets', 'standard.patch.yml'] })
  if (!boot || preset === null) {
    add('closure', false, 'the @deepseek-ai/dsh profile-boot entry or the shipped standard preset is absent — run `node ci/install-pinned.mjs`')
    report()
  }
  const { runProfile } = await import(canonicalUrl(boot))
  const load = name => import(canonicalUrl(hostFile(name)))
  const { createLaunchEnvironmentSnapshot } = await load('@deepseek-ai/dsh-launch-environment')
  const cordis = await load('@deepseek-ai/cordis')
  const isolate = (cordis.default ?? cordis).Context.isolate ?? Symbol.for('cordis.isolate')
  const world = worldRows(await sessionWorld(composition(preset)), undefined, 'the generator emitted no wsl-world group')

  const profileRows = (mode, workspaceRoot) => [
    ...toolPackages.flatMap(([id, name]) => mountedRow(id, name)),
    ...sandboxRows(mode, workspaceRoot),
    ...mountedRow('webserver', '@deepseek-ai/dsh-host-webserver'), ...webConfig,
    ...pluginRow,
  ]
  // rc.2 validates the entire fixed profile before selecting arms.
  const fixed = root === undefined ? undefined : profileRows('danger-full-access', root)

  async function arm(label, extraRows, measure, { mode = 'danger-full-access', workspaceRoot, inside = [], bundles }) {
    if (process.env[filter] !== undefined && process.env[filter] !== label) {
      armsFiltered++
      return
    }
    armsRun++
    const home = mkdtempSync(join(scratch, `home-${label}-`))
    const profile = tag + label.replace(/[^a-z0-9]/gi, '')
    profileDir(home, profile, { bundles })
    let handle
    try {
      // Resolve optional providers after filtering. A missing Office package
      // must fail its own arm without swallowing the three preceding reports.
      const patch = overlay(home, [
        ...(fixed ?? profileRows(mode, workspaceRoot)), ...world,
        ...inside.flatMap(([id, path]) => [`        - id: ${id}`, `          name: '${path}'`]),
        ...(typeof extraRows === 'function' ? extraRows() : extraRows),
      ])
      const environment = snapshot(home, createLaunchEnvironmentSnapshot)
      handle = await within(runProfile({ environment, profile, patchFiles: [patch], args: [] }), 150_000, `${label} profile boot`)
      const loader = handle.ctx.get('loader')
      if (loader === undefined) throw new Error('no loader service on the booted context')
      await within(loader.await(), 90_000, `${label} loader settle`)
      agent.ctx = handle.ctx
      agent.session = await makeSession(sessionId, root ?? workspaceRoot)
      await measure(handle.ctx, loader, home)
    } catch (error) {
      add(`arm:${label}`, false, `did not settle: ${message(error).slice(0, 220)}`)
    } finally {
      try {
        if (handle?.shutdown) {
          const stop = typeof handle.shutdown === 'function' ? handle.shutdown() : handle.shutdown.shutdown(0)
          await within(stop, 20_000, `${label} shutdown`)
        }
      } catch { /* Keep the arm's result even if shutdown fails. */ }
    }
  }

  function realmOf(loader, id, service = 'fs') {
    const entry = entryOf(loader, id)
    if (!entry) return '(not mounted)'
    const key = entry.ctx?.[isolate]?.[service]
    const impl = key === undefined ? undefined : entry.ctx?.reflect?.store?.[key]
    return { realm: key === undefined ? 'root' : String(key), provider: impl?.value?.constructor?.name ?? '(no provider yet)' }
  }

  // A reader that cannot distinguish these two providers cannot support any realm claim.
  function control(loader, failure) {
    const pair = { webserver: realmOf(loader, 'webserver'), 'fs-wsl': realmOf(loader, 'fs-wsl') }
    const ok = Object.values(pair).every(value => typeof value === 'object')
      && pair.webserver.provider !== pair['fs-wsl'].provider
    add('realm:instrument-control', ok, JSON.stringify(pair) + (ok ? '' : failure))
  }

  function scratchRepo(name, branch) {
    const cwd = mkdtempSync(join(scratch, `gitrepo-${name}-`))
    const env = { ...process.env }
    for (const role of ['AUTHOR', 'COMMITTER']) {
      env[`GIT_${role}_NAME`] = tag
      env[`GIT_${role}_EMAIL`] = `${tag}@local`
    }
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd, env, encoding: 'utf8' })
      if (result.status !== 0) throw new Error(`git ${args[0]} failed on this machine: ${String(result.stderr).slice(0, 120)}`)
    }
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'seed')
    if (branch) git('branch', branch)
    return cwd.replaceAll('\\', '/')
  }

  const agent = { id: `agent-${tag}` }
  const makeSession = (id, cwd) => detachedSession(agent.ctx, id, cwd)
  return { add, agent, arm, control, makeSession, checkCall, realmOf, report, scratch, scratchRepo }
}
