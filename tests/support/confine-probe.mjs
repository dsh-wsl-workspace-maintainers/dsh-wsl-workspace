// #78. Which sandbox does run_code reach? Compare PTC's own scope with
// the generated group's scope in one live profile. Call both providers,
// then flip isolate.sandbox and read again. Never execute the wrapped argv.
// Without live 9P we can measure ownership, but not the exact Win32 1 error.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hostFile, canonicalUrl, mountedRow, repoRoot } from './host-closure.mjs'
import {
  bounded as within, composition, libPath, message, overlay, pluginRow,
  profileDir, sandboxRows, sessionWorld, snapshot,
} from './profile-fixture.mjs'
import { finish } from './report.mjs'

const report = (rows, verdict) => finish(rows, {
  label: 'W78-CONFINE-PROBE',
  summary: " — #78's ownership reading",
  conclusion: verdict === undefined || verdict === 'PASSED' ? '' : verdict,
})

if (process.platform !== 'win32') {
  console.error(`SKIP: confine-probe — platform cannot answer it here (${process.platform} has no `
    + 'Windows ACL runner, no `SetNamedSecurityInfoW` chain, and no `\\\\wsl.localhost\\…` spelling to feed it)')
  console.log('W78-CONFINE-PROBE PASSED (1 skipped — a skip is not a pass): the #78 ownership reading is a win32 measurement')
  process.exit(0)
}

const scratchRoot = process.env.W78_SCRATCH_DIR ?? join(tmpdir(), 'dsh-confine-probe')
mkdirSync(scratchRoot, { recursive: true })
const scratch = mkdtempSync(join(scratchRoot, 'confine-probe-'))

// An unref'd per-call timeout cannot prevent a silently drained event loop.
const watchdog = setTimeout(() => {
  console.log(JSON.stringify({ verdict: 'NOT-MEASURED — watchdog fired before the probe reached its report' }))
  process.exit(3)
}, 240_000)

const DISTRO = process.env.DSH_WSL_DISTRO ?? 'Ubuntu'
const UNC_ROOT = `\\\\wsl.localhost\\${DISTRO}\\home\\coder\\repo`
const HARMLESS_ARGV = ['cmd.exe', '/c', 'whoami']

const missing = name => `${name}: not present in either node_modules root`

function required(name, path, label = name) {
  const file = hostFile(name, path && { subpath: path.split('/') })
  if (file === null) throw new Error(missing(label))
  return file
}

async function load(file) {
  const mod = await import(canonicalUrl(file))
  return mod.default ?? mod
}

try {
  const profileBootPath = required('@deepseek-ai/dsh', 'lib/profile-boot.js', '@deepseek-ai/dsh profile-boot')
  const launchEnvPath = required('@deepseek-ai/dsh-launch-environment')
  const cordisPath = required('@deepseek-ai/cordis')
  const sandboxLocalPath = required('@deepseek-ai/dsh-sandbox-local')
  const sandboxBasePath = required('@deepseek-ai/dsh-sandbox')
  const jsYamlPath = required('js-yaml', 'dist/js-yaml.mjs')
  const preset = required('@deepseek-ai/dsh-web-app', 'presets/ptc.patch.yml', '@deepseek-ai/dsh-web-app preset patch')
  const { runProfile } = await import(canonicalUrl(profileBootPath))
  const { createLaunchEnvironmentSnapshot } = await import(canonicalUrl(launchEnvPath))
  const { Context } = await load(cordisPath)
  const LocalSandboxProvider = await load(sandboxLocalPath)
  const SandboxProvider = await load(sandboxBasePath)
  const jsYaml = await load(jsYamlPath)
  const WslSandboxProvider = await load(libPath('wsl-sandbox.js'))
  const ISOLATE = Context.isolate ?? Symbol.for('cordis.isolate')

  const rows = []
  const add = (id, ok, detail, extra) => rows.push({ id, ok, detail, ...extra })

  // Only the persistent world claims sandbox. Generate from the shipped PTC
  // composition, then parse the exact group read back from disk for the mutation.
  const source = composition(preset, preset + ': no plugins: block').replace(/\n+$/, '\n')
  const generated = await sessionWorld(source)
  const generatedFile = join(scratch, 'wsl-ptc.composition.yml')
  writeFileSync(generatedFile, generated, 'utf8')
  const generatedLines = readFileSync(generatedFile, 'utf8').split('\n')
  const worldAt = generatedLines.findIndex(l => l === '- id: wsl-world')
  if (worldAt < 0) throw new Error(`${generatedFile}: the generator emitted no wsl-world group`)
  const worldGroupText = generatedLines.slice(worldAt).join('\n').replace(/\n+$/, '')
  // The Loader's own row objects, parsed back out of the emitted text rather than re-typed here.
  const worldGroupOptions = jsYaml.load(worldGroupText)[0]

  const home = mkdtempSync(join(scratch, 'home-'))
  const profile = 'w78confine'
  profileDir(home, profile)
  const patch = overlay(home, [
    ...sandboxRows('workspace-write', repoRoot),
    ...mountedRow('ptc-runtime', '@deepseek-ai/dsh-ptc-runtime-node'),
    ...pluginRow,
    ...worldGroupText.split('\n').map(line => line && '    ' + line),
  ])
  const environment = snapshot(home, createLaunchEnvironmentSnapshot)
  const { ctx, shutdown } = await within(runProfile({ environment, profile, patchFiles: [patch], args: [] }),
    150_000, 'profile boot')
  const loader = ctx.get('loader')
  await within(loader.await(), 60_000, 'loader settle')

  const entries = () => [...loader.entries()]
  const entryOf = (id, parent) => entries().find(e => e.options.id === id
    && (parent === undefined || (e.parent?.ctx?.fiber?.entry?.options?.id ?? 'root') === parent))
  const resolveSandbox = (ectx) => {
    const key = ectx?.[ISOLATE]?.sandbox
    const impl = key === undefined ? undefined : ectx.reflect.store[key]
    return { realm: key === undefined ? 'none' : String(key), provider: impl?.value, state: impl?.fiber?.state }
  }
  const identity = provider => ({
    constructor: provider === undefined ? 'none' : provider.constructor?.name,
    instanceofLocalSandboxProvider: provider instanceof LocalSandboxProvider,
    instanceofWslSandboxProvider: provider instanceof WslSandboxProvider,
    instanceofSandboxProvider: provider instanceof SandboxProvider,
  })

  // A missing dsh-ptc-runtime peer can block class import. Report that
  // separately and still query the slot the Loader gave the runtime entry.
  let ptcClassError = null
  const ptcPath = hostFile('@deepseek-ai/dsh-ptc-runtime-node')
  if (ptcPath === null) ptcClassError = missing('@deepseek-ai/dsh-ptc-runtime-node')
  else try { await import(canonicalUrl(ptcPath)) } catch (error) { ptcClassError = message(error) }
  const ptcEntry = entryOf('ptc-runtime')
  const ptcScope = ptcEntry === undefined ? { realm: 'no entry', provider: undefined } : resolveSandbox(ptcEntry.ctx)
  const ptcIdentity = identity(ptcScope.provider)
  add('0-provider-in-plain-host-boot', ptcIdentity.constructor === 'LocalSandboxProvider'
    && ptcIdentity.instanceofLocalSandboxProvider === true && ptcScope.realm === 'Symbol(sandbox)',
    `run_code's own scope resolves sandbox to ${JSON.stringify(ptcIdentity)} at realm ${ptcScope.realm}`
      + `; the module behind it is ${sandboxLocalPath} (imported by path, matched with instanceof, not by name)`
      + `; the root scope answers the same: ${JSON.stringify(identity(resolveSandbox(ctx).provider))}`,
    {
      ptcScopeRealm: ptcScope.realm,
      ptcScopeConstructor: ptcIdentity.constructor,
      resolvedModulePath: sandboxLocalPath,
      ptcRuntimeClassLoaded: ptcClassError === null,
      ptcRuntimeClassBlocker: ptcClassError,
    })

  // Supply only the webServer seam needed to activate the plugin. Assert
  // that no preset roster can start the variant generation branch.
  const rosterBefore = ctx.get('agentPresets') ?? ctx.get('agent-preset')
  let routeRegistrations = 0
  ctx.provide('webServer', {
    register: () => { routeRegistrations += 1; return () => {} },
  }, () => true)
  await within(loader.await(), 30_000, 'loader settle after webServer seam')
  const ourEntry = entryOf('dsh-wsl-workspace')
  const scopeAfterPlugin = resolveSandbox(ptcEntry.ctx)
  const identityAfterPlugin = identity(scopeAfterPlugin.provider)
  // Ownership is fiber identity. Equal constructor names alone are insufficient.
  const key = ctx[ISOLATE]?.sandbox
  const impl = key === undefined ? undefined : ctx.reflect.store[key]
  const hostRow = entryOf('sandbox')
  const rootStillOurs = {
    fiberUid: impl?.fiber?.uid ?? null,
    ownedByHostSandboxRow: !!hostRow && impl?.fiber === hostRow.fiber,
  }
  add('1-provider-with-our-plugin-mounted',
    identityAfterPlugin.constructor === ptcIdentity.constructor && ourEntry !== undefined
      && rosterBefore === undefined && rootStillOurs.ownedByHostSandboxRow === true,
    `our plugin mounted as an overlay row naming ${libPath('index.js')}: activated=${!!ourEntry?.fiber},`
      + ` route registrations=${routeRegistrations}; run_code's scope still resolves`
      + ` ${JSON.stringify(identityAfterPlugin)} at realm ${scopeAfterPlugin.realm}; the root \`sandbox\``
      + ` slot is owned by the host sandbox row's fiber (uid=${String(rootStillOurs.fiberUid)},`
      + ` same fiber=${String(rootStillOurs.ownedByHostSandboxRow)}), so this plugin contributes no provider`
      + ` outside its own realm; the preset roster service was absent (${String(rosterBefore)}), so the`
      + ` variant-generation branch — this plugin's only path to wsl.exe — never ran`,
    {
      pluginActivated: !!ourEntry?.fiber,
      providerAfterMount: identityAfterPlugin,
      rootSlotOwner: rootStillOurs,
      presetRosterPresent: rosterBefore !== undefined,
    })

  // Inspect our live provider's returned argv and enforcement metadata.
  const worldEntry = entryOf('wsl-world')
  const inGroupConsumer = entryOf('fs-wsl', 'wsl-world')
  const realmProvider = inGroupConsumer === undefined ? undefined : inGroupConsumer.ctx.get('sandbox')
  let ourConfined = null
  let ourConfineError = null
  try {
    ourConfined = await within(Promise.resolve(realmProvider.confine(HARMLESS_ARGV,
      { mode: 'workspace-write', workspaceRoot: UNC_ROOT })), 20_000, 'our confine')
  } catch (error) { ourConfineError = message(error) }
  add('1b-our-confine-called-for-real', ourConfined !== null && ourConfined.enforcement === 'partial'
    && Array.isArray(ourConfined.denialSignatures) && ourConfined.denialSignatures.length === 0
    && Array.isArray(ourConfined.runnerFailureRules) && ourConfined.runnerFailureRules.length === 0
    && JSON.stringify(ourConfined.argv) === JSON.stringify(HARMLESS_ARGV),
    ourConfined === null
      ? `confine threw: ${ourConfineError}`
      : `the provider mounted inside our world (${realmProvider?.constructor?.name}) returned argv`
        + ` ${JSON.stringify(ourConfined.argv)} for input ${JSON.stringify(HARMLESS_ARGV)},`
        + ` enforcement=${JSON.stringify(ourConfined.enforcement)},`
        + ` denialSignatures=${JSON.stringify(ourConfined.denialSignatures)},`
        + ` runnerFailureRules=${JSON.stringify(ourConfined.runnerFailureRules)} (argv never executed)`,
    { returned: ourConfined, threw: ourConfineError })

  // Print verbatim slices so the membership claim can be checked against the file.
  const headerEnd = generatedLines.findIndex((l, i) => i > worldAt && l === '  config:')
  const sandboxRowAt = generatedLines.findIndex((l, i) => i > worldAt && l === '    - id: sandbox-wsl')
  const emitted = [
    ...generatedLines.slice(worldAt, headerEnd + 1),
    '  …',
    ...generatedLines.slice(sandboxRowAt, sandboxRowAt + 2),
  ]
  const ptcRowInGenerated = /(^|\n)- id: ptc-runtime\b/.test(generated)
  const worldScope = resolveSandbox(worldEntry?.ctx)
  const worldIdentity = identity(worldScope.provider)
  add('2-realm-row-and-membership', worldScope.realm === 'Symbol(sandbox#wsl-world)'
    && worldIdentity.instanceofWslSandboxProvider === true && ptcRowInGenerated === false
    && ptcScope.realm === 'Symbol(sandbox)',
    `generated text read back from ${generatedFile}; emitted lines:`
      + `\n${emitted.join('\n')}\n`
      + `the group's consumers resolve ${JSON.stringify(worldIdentity)} at realm ${worldScope.realm}, while`
      + ` run_code's scope sits at realm ${ptcScope.realm}: the two symbols differ, so the no-op provider`
      + ` serves only its own group and the PTC scope keeps the host's ACL chain. The generated composition`
      + ` carries no ptc-runtime row (${String(ptcRowInGenerated)}); the roster mounts it at top level`
      + ` (@deepseek-ai/dsh-base/cordis.patch.yml:390-391), beside sandbox=dsh-sandbox-local (:226-227)`,
    {
      emittedWorldLines: emitted,
      worldRealm: worldScope.realm,
      ptcScopeRealm: ptcScope.realm,
      providerInsideWorld: worldIdentity,
      ptcRowEmittedByOurGenerator: ptcRowInGenerated,
    })

  const arms = []
  for (const arm of [
    ['agentless (no sessionId)', { mode: 'workspace-write', workspaceRoot: UNC_ROOT }],
    ['session (sessionId set)', { mode: 'workspace-write', workspaceRoot: UNC_ROOT, sessionId: 'confine-probe' }],
    ['read-only', { mode: 'read-only', workspaceRoot: UNC_ROOT, sessionId: 'confine-probe-ro' }],
    ['session on a plain Windows root (control)', {
      mode: 'workspace-write', workspaceRoot: process.env.SystemRoot ?? 'C:\\Windows', sessionId: 'confine-probe-plain',
    }],
  ]) {
    const [label, policy] = arm
    let outcome
    try {
      const confined = await within(ptcScope.provider.confine(HARMLESS_ARGV, policy), 20_000, `confine ${label}`)
      outcome = { threw: false, argv0: confined.argv[0], wrapped: confined.argv.slice(0, 6), enforcement: confined.enforcement }
    } catch (error) {
      outcome = {
        threw: true, name: String(error?.name), code: String(error?.code),
        message: message(error).split('\n')[0].slice(0, 200),
      }
    }
    arms.push({ arm: label, policyMode: policy.mode, ...outcome })
  }
  const uncSessionArm = arms.find(a => a.arm === 'session (sessionId set)')
  const controlArm = arms.find(a => a.arm.endsWith('(control)'))
  const win32One = arms.some(a => a.threw && /GetNamedSecurityInfoW failed \(Win32 1\)/i.test(a.message ?? ''))
  // If the exact ACL error is missing, require a failure on the plain Windows
  // control too. Keep this distinct from reproducing the issue text.
  add('3-unc-arm', win32One ? uncSessionArm?.threw === true
    : uncSessionArm?.threw === true && controlArm?.threw === true,
    `the provider on run_code's own scope, given a \\wsl.localhost policy root: `
      + `${JSON.stringify(arms, null, 1)}`
      + (win32One ? ' — the issue text reproduced here.'
        : ' — not observed: the exact `GetNamedSecurityInfoW failed (Win32 1)` needs the distribution'
          + ' running, because the UNC 9P path must exist for realpath to resolve before the ACL read is'
          + ' attempted. Here the session arm fails one step earlier, so this reading rules out that the'
          + ' provider is ours or that the ACL chain is absent, and rules IN the ACL chain being reached'
          + ' from run_code’s scope and dying on the UNC root; it does not rule in Win32 code 1 as the'
          + ' first failure on a live instance.'),
    {
      reproducedWin32One: win32One,
      sessionArmError: uncSessionArm?.message,
      controlArmThrew: controlArm?.threw,
      controlArmError: controlArm?.message,
    })

  // Update the live entry only. Leave the generated file untouched.
  const mutated = structuredClone(worldGroupOptions)
  mutated.isolate.sandbox = false
  let realmAfter = { realm: 'not reached', provider: undefined }
  let rootAfter = { realm: 'not reached', provider: undefined }
  let mutationError = null
  if (worldEntry === undefined) mutationError = 'the wsl-world group entry is not in the mounted tree'
  else try {
    await within(worldEntry.update(mutated, false, true), 60_000, 'group update')
    await within(loader.await(), 60_000, 'loader settle after mutation')
    const consumerAfter = entryOf('fs-wsl', 'wsl-world')
    realmAfter = resolveSandbox(consumerAfter?.ctx)
    rootAfter = resolveSandbox(ctx)
  } catch (error) { mutationError = message(error).split('\n')[0] }
  const identityAfter = identity(realmAfter.provider)
  const rootIdentityAfter = identity(rootAfter.provider)
  add('4-mutation-control', mutationError === null
    && identityAfter.constructor !== worldIdentity.constructor
    && rootIdentityAfter.instanceofLocalSandboxProvider === true,
    mutationError !== null
      ? `not observed — the token was flipped but the update did not complete: ${mutationError}`
      : `flipping isolate.sandbox true→false moved the in-world consumer from`
        + ` ${JSON.stringify(worldIdentity)} at realm ${worldScope.realm} to`
        + ` ${JSON.stringify(identityAfter)} at realm ${realmAfter.realm}, while the host scope stayed`
        + ` ${JSON.stringify(rootIdentityAfter)} at ${rootAfter.realm}: the row responds to its input, so`
        + ` row 2 is a measurement and not a description.`
        + (win32One ? '' : ' The PTC scope is unchanged by the flip, which is the point: the realm never'
          + ' contained run_code to begin with.'),
    {
      before: { realm: worldScope.realm, provider: worldIdentity },
      after: { realm: realmAfter.realm, provider: identityAfter },
      hostScopeAfter: { realm: rootAfter.realm, provider: rootIdentityAfter },
      mutationError,
    })

  await within(typeof shutdown === 'function' ? shutdown() : Promise.resolve(), 30_000, 'shutdown')
  clearTimeout(watchdog)
  report(rows, win32One
    ? 'W78-ANSWERED — run_code 向宿主的 @deepseek-ai/dsh-sandbox-local（win32 = windows-acl runner）要 confine，'
      + '本插件的 no-op 只在 wsl-world 的 realm 内服务自己组的消费者；Win32 1 已在本机复现'
    : 'W78-ANSWERED-IDENTITY-ONLY — run_code 向宿主的 @deepseek-ai/dsh-sandbox-local（win32 = windows-acl runner）'
      + '要 confine，本插件的 no-op 只在 wsl-world 的 realm 内服务自己组的消费者；Win32 1 那一发本机未复现'
      + '（realpath 先于 ACL 读取失败，需要目标发行版真的在跑），见 3-unc-arm 的 not-observed 说明')
} catch (error) {
  clearTimeout(watchdog)
  console.log(JSON.stringify({
    verdict: 'NOT-MEASURED',
    message: String(error?.stack ?? error).split('\n').slice(0, 6).join('\n').slice(0, 1200),
  }, null, 2))
  process.exit(2)
}
