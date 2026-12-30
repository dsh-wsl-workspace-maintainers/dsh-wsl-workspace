// #54. Compare the same read_image call at the root (before/after plugin
// load), inside the generated fs isolate, with just that boundary removed,
// and with our image row installed. Use the host's local fs in the isolate:
// this gate tests lookup, so leave subprocess absent and never start WSL.
// The original host registration is re-enabled only for the defect controls
// (#105). The fixed world must also retain read, write and edit.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { hostRoots as roots, canonicalUrl, inactiveDetail, repoRoot, versionOf } from './host-closure.mjs'
import { fileSuite, imageRoute, png as image, profileBootFile as findBoot } from './image-profile.mjs'
import {
  bounded as within, detachedSession, libPath, message as outOf, overlay,
  profileDir, snapshot, webConfig, worldRows,
} from './profile-fixture.mjs'
import { finish } from './report.mjs'

const SCRATCH = process.env.W54_SCRATCH_DIR ?? join(tmpdir(), 'dsh-realm-probe')
const REALM_ERROR = 'cannot get property "fs" without inject'
const hostRoots = roots()
const loadedFrom = new Map()

// Keep trying other trees after an import failure, but name every failed
// candidate if none work. Record the path actually used for the final report.
async function hostModule (name, overrides = []) {
  const candidates = []
  for (const root of [...overrides, ...hostRoots]) {
    const file = join(root, ...name.split('/'), 'lib', 'index.js')
    if (existsSync(file) && !candidates.includes(file)) candidates.push(file)
  }
  const errors = []
  for (const file of candidates) {
    try {
      const namespace = await import(canonicalUrl(file))
      loadedFrom.set(name, file)
      return { namespace, file }
    } catch (error) {
      errors.push(`${file}: ${String(error.code ?? '')} ${String(error.message).split('\n')[0]}`)
    }
  }
  throw new Error(`${name} could not be imported${candidates.length === 0 ? ' (absent from every linked tree)' : ''}`
    + ` — ${errors.join(' | ') || 'no candidate'}`)
}

// Rebuild on every run. Otherwise a host bump can leave stale copies that
// the loader disables silently. Prefer the named attachment peer, then npm's
// staging copy. Never invent a substitute when neither is present.
function ensureScratchClosure () {
  const shadow = join(SCRATCH, 'w54-shadow')
  const nm = join(shadow, 'node_modules')
  const scope = join(nm, '@deepseek-ai')
  rmSync(shadow, { recursive: true, force: true })
  mkdirSync(scope, { recursive: true })
  const scopeTrees = hostRoots.map(root => join(root, '@deepseek-ai')).filter(existsSync)
  const inTree = (name) => scopeTrees.map(dir => join(dir, name)).find(existsSync) ?? null
  const named = scopeTrees.find(dir => existsSync(join(dir, 'dsh-attachment', 'package.json')))
  const stagingTree = scopeTrees.find(dir => readdirStartsWith(dir, '.dsh-attachment-') !== null)
  const staging = named !== undefined
    ? join(named, 'dsh-attachment')
    : stagingTree === undefined ? null : join(stagingTree, readdirStartsWith(stagingTree, '.dsh-attachment-'))
  if (staging === null) {
    const missing = new Error(`@deepseek-ai/dsh-attachment is resolvable by name in neither linked tree `
      + `(${scopeTrees.join(', ')}), and npm's staging copy (.dsh-attachment-*) is not there either — the fs `
      + `tool suite cannot be loaded from this closure. Do not substitute a stub attachment package.`)
    missing.code = 'E_CLOSURE_INCOMPLETE'
    throw missing
  }
  const linkNames = new Set(['dsh-attachment', 'cordis', 'schemastery', 'dsh-fs', 'dsh-fs-local', 'dsh-sandbox', 'dsh-tools',
    'dsh-llm', 'dsh-system-prompt', 'dsh-scope', 'dsh-timeout', 'dsh-subprocess', 'dsh-home-paths',
    'dsh-lazy-require', 'dsh-util-code-language', 'dsh-session', 'dsh-user-approval', 'dsh-sandbox-policy'])
  // Derive scoped dependencies too: new host releases add imports (e.g. dsh-fs-patch).
  for (const consumer of ['dsh-tool-fs', 'dsh-attachment-local']) {
    const source = inTree(consumer)
    if (source === null) continue
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
      if (name.startsWith('@deepseek-ai/')) linkNames.add(name.slice('@deepseek-ai/'.length))
    }
  }
  for (const name of linkNames) {
    const target = name === 'dsh-attachment' ? staging : inTree(name)
    const link = join(scope, name)
    if (target === null || existsSync(link)) continue
    symlinkSync(target, link, 'junction')
  }
  // Bare dependencies can live in either linked tree, including sharp.
  for (const bare of ['diff', 'sharp', 'js-yaml', 'negotiator', 'compression']) {
    const target = hostRoots.map(root => join(root, bare)).find(existsSync)
    const link = join(nm, bare)
    if (target === undefined || existsSync(link)) continue
    symlinkSync(target, link, 'junction')
  }
  // The two consumers get copied, not linked: Node realpaths a linked package and then resolves ITS bare
  // specifiers from the real location, which is exactly the tree whose `dsh-attachment` is missing.
  for (const name of ['dsh-tool-fs', 'dsh-attachment-local']) {
    const target = join(scope, name)
    const source = inTree(name)
    if (source === null) throw new Error(`${name} is in neither linked tree — run \`node ci/install-pinned.mjs\``)
    if (!existsSync(join(target, 'package.json'))) cpSync(source, target, { recursive: true })
  }
  return { nm, scope, staging }
}

/** The first entry of `dir` whose name starts with `prefix`, or null. */
function readdirStartsWith (dir, prefix) {
  return readdirSync(dir).find(name => name.startsWith(prefix)) ?? null
}

const report = (rows, verdict) => finish(rows, {
  label: 'W54-ISOLATE-PROBE',
  summary: " — #54's two arms, the token mutation, and the world's own image read",
  // The second argument is a conclusion on success and the whole verdict on a tagged death.
  verdictOverride: verdict?.startsWith('NOT-MEASURED') === true ? verdict : '',
  conclusion: verdict !== undefined && !verdict.startsWith('NOT-MEASURED') ? verdict : '',
})

mkdirSync(SCRATCH, { recursive: true })
const home = join(SCRATCH, 'w54-probe-home')
rmSync(home, { recursive: true, force: true })
mkdirSync(home, { recursive: true })
const png = join(SCRATCH, 'w54-probe.png')
writeFileSync(png, Buffer.from(image, 'base64'))

const rows = []
const add = (id, ok, detail) => rows.push({ id, ok, detail })
const absentPath = join(SCRATCH, 'w54-no-such-file-here.png')

try {
  const shadow = ensureScratchClosure()
  const overrides = [shadow.nm]
  const { namespace: CordisModule } = await hostModule('@deepseek-ai/cordis')
  const profileBootFile = findBoot(existsSync)
  loadedFrom.set('@deepseek-ai/dsh/profile-boot', profileBootFile)
  const { runProfile } = await import(pathToFileURL(profileBootFile).href)
  const { createLaunchEnvironmentSnapshot } = (await hostModule('@deepseek-ai/dsh-launch-environment', overrides)).namespace
  const { providers, mount } = await fileSuite(name => hostModule(name, overrides))
  const umbrellaRelease = versionOf(profileBootFile)
  const stale = Object.entries(providers)
    .filter(([, provider]) => versionOf(provider.file) !== umbrellaRelease)
    .map(([id, provider]) => `${id} = ${versionOf(provider.file)} at ${provider.file}`)
  if (stale.length > 0) {
    add('closure-versions', false, `${stale.length} provider copy is not @deepseek-ai/dsh ${umbrellaRelease}: ${stale.join(' | ')}`)
    report(rows, 'NOT-MEASURED — the closure handed back a release other than the one under test')
  }
  add('closure-versions', true, `all ${Object.keys(providers).length} mounted providers resolve to ${umbrellaRelease}`)

  const environment = snapshot(home, createLaunchEnvironmentSnapshot)
  const route = { provider: 'w54-probe-route', model: 'w54-probe-vision' }

  // One-shot generator, with and without our built image implementation.
  const variants = await import(pathToFileURL(join(repoRoot, 'src', 'host', 'variants.ts')).href)
  const sourcePreset = [
    ['persona', '@deepseek-ai/dsh-persona'],
    ['tool-bash', '@deepseek-ai/dsh-tool-bash'],
    ['tool-fs', '@deepseek-ai/dsh-tool-fs'],
  ].map(([id, name]) => `- id: ${id}\n  name: '${name}'\n`).join('\n')
  const imageToolFile = libPath('wsl-image-tool.js')
  const worldText = imagePath => variants.transformPresetForWsl(
    sourcePreset, libPath('shell.js'), providers['fs-local'].file.replaceAll('\\', '/'),
    undefined, undefined, undefined, imagePath,
  )
  const generated = worldText(undefined)
  const generatedWithImage = worldText(imageToolFile)
  const generatedFile = join(SCRATCH, 'w54-generated-world.yml')
  writeFileSync(generatedFile, generated, 'utf8')
  const generatedImageFile = join(SCRATCH, 'w54-generated-world-with-image-row.yml')
  writeFileSync(generatedImageFile, generatedWithImage, 'utf8')
  const imageRowEmitted = generatedWithImage.includes('- id: read-image-wsl')
    && generatedWithImage.includes(imageToolFile)
  if (!imageRowEmitted) {
    add('6-world-answers-with-own-image-read', false, `transformPresetForWsl given an imagePath emitted no read-image-wsl row naming ${imageToolFile} — nothing for arm 6 to mount (${generatedImageFile})`)
  }
  if (!generated.includes('isolate:') || !generated.includes('    fs: true')) {
    add('2-isolate-world-text', false, `the generated world carries no isolate fs block — nothing below can measure a realm boundary (${generatedFile})`)
    report(rows, 'NOT-MEASURED — src/host/variants.ts did not emit an `isolate: { fs: true }` world, so the arms do not exist')
  }

  // A real detached session supplies snapshotEvents. Before request/header,
  // only the image-route config is pinned. All calls share that session.
  const sessions = (await hostModule('@deepseek-ai/dsh-session', overrides)).namespace
  let session
  function execution() {
    if (!session) {
      const real = detachedSession(sessions, 'w54-session', SCRATCH)
      session = Object.assign(Object.create(Object.getPrototypeOf(real)), real)
      session.requestHeader = () => ({ config: { ...route } })
    }
    return {
      signal: new AbortController().signal,
      agent: { id: 'agent-w54', options: { ...route }, ctx: { fiber: { assertActive: () => {} } }, session },
    }
  }

  const unactivated = ctx => inactiveDetail(ctx, ctx.get('loader'))
  const callReadImage = async (tool, filePath) => {
    const started = Date.now()
    try {
      const value = await within(tool.execute({ file_path: filePath }, execution()), 30_000, 'read_image.execute')
      const text = JSON.stringify(value)
      return { ms: Date.now() - started, isError: false, value, message: `kind=${value?.image?.mediaType ?? '?'}, ${text.slice(0, 110)}`, frame: '' }
    } catch (error) {
      // The throwing frame is part of the reading: a red that cannot say where it landed cannot tell
      // "the fs seam threw" from "the schema validation threw".
      const frame = String(error?.stack ?? '').split('\n')
        .find(line => /dsh-tool-fs|cordis\/lib|cordis\\lib/.test(line))?.trim() ?? '(no frame named)'
      return { ms: Date.now() - started, isError: true, value: undefined, message: outOf(error), frame }
    }
  }

  const txt = join(SCRATCH, 'w54-probe.txt')
  writeFileSync(txt, 'the world can still read text\n', 'utf8')

  const callFileTools = async (runtime) => {
    const names = ['read', 'write', 'edit']
    const missing = names.filter((name) => runtime?.get?.(name) === undefined)
    if (missing.length > 0) return { ok: false, detail: `file tools missing: ${missing.join(', ')}` }
    try {
      const value = await within(runtime.get('read').execute({ file_path: txt }, execution()), 20_000, 'read.execute')
      const line = value?.lines?.[0]?.text
      return { ok: line === 'the world can still read text', detail: `read/write/edit registered, read answers ${JSON.stringify(String(line))}` }
    } catch (error) {
      return { ok: false, detail: `read/write/edit registered, read throws ${JSON.stringify(outOf(error))}` }
    }
  }

  const baseRows = [...mount('system-prompt', 'tools', 'attachment', 'llm', 'webserver'), ...webConfig]
  // These belong next to fs, inside the generated group in the isolated arms.
  const workingRows = mount('session-projection', 'working-directory')
  const rootWorldRows = [...baseRows, ...workingRows, ...mount('fs-local', 'tool-fs')]
  const isolateWorldRows = (mutate = (lines) => lines, text = generated) => [
    ...baseRows,
    ...worldRows(text, lines => mutate([...lines, ...workingRows])),
  ]

  for (const name of ['w54root', 'w54world', 'w54mutant', 'w54ownrow']) {
    profileDir(home, name, {
      scope: shadow.scope,
      dependencies: { '@deepseek-ai/dsh-tool-fs': 'link:' + join(shadow.scope, 'dsh-tool-fs') },
    })
  }

  async function measure(profile, rows, inspect) {
    const patch = overlay(join(home, 'profiles', profile), rows)
    const start = runProfile({ environment, profile, patchFiles: [patch], args: [] })
    const boot = await within(start, 120_000, 'boot ' + profile)
    try {
      const llm = imageRoute(boot.ctx, route.provider, 'realm-probe')
      const info = await llm.resolveModelInfo(route.provider, route.model, undefined)
      if (profile !== 'w54root') await sleep(200)
      await inspect(boot.ctx, info)
    } finally {
      await within(boot.shutdown.shutdown(0), 30_000, 'shutdown ' + profile).catch(() => {})
    }
  }

  const pluginFile = join(repoRoot, 'lib', 'index.js')
  await measure('w54root', rootWorldRows, async (ctx, info) => {
    const tool = ctx.get('tools').get('read_image')
    const first = tool === undefined ? null : await callReadImage(tool, png)
    add('0-control-nonwsl-world', first !== null && first.isError === false, first === null
      ? `read_image is not registered at all in a root-realm world — the fs tool suite did not mount; entries not in state 2: ${await unactivated(ctx)}`
      : `${first.ms}ms ${first.isError ? 'isError=true' : 'ok'}: ${first.message}`
        + ` (route ${JSON.stringify(info?.inputModalities)}, tool read from ${providers['tool-fs'].file})`)

    // ── 1: the same root realm, with THIS plugin mounted through the loader ─────────────────
    const captured = []
    const sinks = { log: console.log, warn: console.warn }
    console.log = (...args) => captured.push(args.map(String).join(' '))
    console.warn = (...args) => captured.push(args.map(String).join(' '))
    let mountError = null
    try {
      await within(ctx.loader.create({ id: 'wsl-workspace', name: pathToFileURL(pluginFile).href }, null), 60_000, 'loader.create(lib/index.js)')
      const deadline = Date.now() + 20_000
      let state = 0
      while (Date.now() < deadline && state !== 2 && state !== 4) {
        await sleep(100)
        state = entryOf(ctx, 'wsl-workspace')?.fiber?.state ?? 0
      }
      mountError = state === 2 ? null : `entry state ${state}`
    } catch (error) {
      mountError = outOf(error)
    } finally {
      Object.assign(console, sinks)
    }
    const pluginLines = captured.filter(line => line.includes('dsh-wsl-workspace'))
    const after = await callReadImage(ctx.get('tools').get('read_image'), png)
    add('1-plugin-mounted-standard-world', mountError === null && after.isError === false,
      `${after.ms}ms ${after.isError ? 'isError=true' : 'ok'}: ${after.message}`
        + ` | plugin entry: ${mountError ?? 'activated'} | what it said at boot: ${pluginLines.join(' // ') || 'nothing'}`)
    if (mountError !== null) add('1-plugin-boot-diagnostics', false, `captured: ${captured.join(' // ').slice(0, 400)}`)
  })

  // Restore exactly one registration for the defect and mutation arms.
  const hostRowOn = lines => {
    const hits = lines.filter(line => line.trim() === 'readImage: false').length
    if (hits !== 1) {
      throw new Error(`the generated world carries ${hits} "readImage: false" line(s), expected 1 — `
        + 'either #105 is unfixed or the row moved, and this probe would be measuring nothing')
    }
    return lines.map(line => (line.trim() === 'readImage: false' ? line.replace('false', 'true') : line))
  }
  let realmAnswer
  await measure('w54world', isolateWorldRows(hostRowOn), async ctx => {
    const tool = ctx.get('tools').get('read_image')
    realmAnswer = tool === undefined ? null : await callReadImage(tool, png)
    add('2-isolate-world-read-image', realmAnswer !== null && realmAnswer.message === REALM_ERROR,
      realmAnswer === null
        ? `read_image is not registered inside the isolate world — the world did not mount the fs tool suite, so this arm measures the harness; entries not in state 2: ${await unactivated(ctx)}`
        : `${realmAnswer.ms}ms ${realmAnswer.isError ? 'isError=true' : 'ok'}: ${JSON.stringify(realmAnswer.message)}`
          + ` (expected verbatim: ${JSON.stringify(REALM_ERROR)}; thrown at ${realmAnswer.frame})`)

    const worldEntry = entryOf(ctx, 'wsl-world')
    const fsEntry = entryOf(ctx, 'fs-wsl')
    const toolEntry = entryOf(ctx, 'tool-fs')
    const key = (context) => {
      const map = context?.[CordisModule.Context.isolate]
      return map === undefined || map.fs === undefined ? 'absent' : String(map.fs)
    }
    const reachable = (context, label) => {
      try { return `${label}=resolves(${typeof context.get('fs')})` } catch (error) { return `${label}=throws(${outOf(error)})` }
    }
    const mechanism = {
      loaderIsolateOption: worldEntry?.options?.isolate ?? null,
      rootFsRealmKey: key(ctx),
      worldFsRealmKey: key(worldEntry?.ctx),
      toolFsEntryFsRealmKey: key(toolEntry?.ctx),
      realmSuffix: worldEntry?.realm?.suffix ?? '(no LocalRealm on the group entry)',
      fsWslActivated: fsEntry?.fiber?.state === 2,
      toolFsActivated: toolEntry?.fiber?.state === 2,
      fsLookupFrom: [
        reachable(worldEntry?.ctx, 'world group ctx'),
        reachable(toolEntry?.ctx, 'tool-fs entry ctx'),
        reachable(ctx, 'root ctx'),
      ],
      // Why the realm is not enough: the group's own context reaches `fs`, the tool-fs entry's context
      // reaches it, and the call still throws — because `read_image` is registered inside
      // `ctx.inject(['attachments'], …)` (dsh-tool-fs:1204) and `attachments` is served from the root
      // realm, so the context the tool captured is not the entry context that carries the realm key.
      conclusion: 'fs is implemented in the isolate realm (fs-wsl activated, world group ctx resolves it),'
        + ' but the read_image closure resolves fs from a context whose realm chain does not reach that realm',
      rowsNotActivated: entries(ctx)
        .filter(entry => entry.fiber?.state !== 2 && entry.options?.group !== true)
        .map(entry => `${entry.options?.id}(state ${entry.fiber?.state})`),
    }
    add('3-realm-mechanism', mechanism.worldFsRealmKey !== mechanism.rootFsRealmKey, JSON.stringify(mechanism))

    // ── 5: does the failure land before any path is resolved? ───────────────────────────────
    const absentAnswer = tool === undefined ? null : await callReadImage(tool, absentPath)
    const sameString = absentAnswer !== null && realmAnswer !== null && absentAnswer.message === realmAnswer.message
      && absentAnswer.message === REALM_ERROR
    add('5-fails-before-path-resolution', sameString, absentAnswer === null
      ? 'no tool to ask'
      : `${absentAnswer.ms}ms for a path that does not exist: ${JSON.stringify(absentAnswer.message)}`
        + ` — ${sameString ? 'the realm string, not "not found": the fs seam was never reached' : 'a different answer, so the claim in #54 does not hold as written'}`)
  })

  const withoutFsRow = (lines) => {
    const index = lines.findIndex(line => line === '    fs: true')
    if (index < 0) throw new Error('the generated world no longer carries the `    fs: true` line to remove')
    return [...lines.slice(0, index), ...lines.slice(index + 1)]
  }
  const mutated = isolateWorldRows(lines => withoutFsRow(hostRowOn(lines)))
  await measure('w54mutant', mutated, async ctx => {
    const tool = ctx.get('tools').get('read_image')
    const answer = tool === undefined ? null : await callReadImage(tool, png)
    const gone = answer !== null && !answer.message.includes(REALM_ERROR)
    add('4-mutation-fs-token-removed', gone, answer === null
      ? 'no tool registered in the mutated world either — the mutation removed more than the realm, so it proves nothing'
      : `${answer.ms}ms ${answer.isError ? 'isError=true' : 'ok'}: ${JSON.stringify(answer.message)}`
        + ` — ${gone ? `the ${JSON.stringify(REALM_ERROR)} string disappears when only \`fs: true\` is absent, so that token causes it` : 'the string survived the mutation, so this reading is not attributable to the realm'}`)
  })

  // The dispatcher must select ours. A displaced host entry is fine (#105).
  // If retained, it must still reproduce #54 in the very same boot.
  if (imageRowEmitted) {
    await measure('w54ownrow', isolateWorldRows(undefined, generatedWithImage), async ctx => {
      const runtime = ctx.get('tools')
      // The dispatcher wraps both bodies. Only the compiled schema reveals which tool won.
      const isOurs = (tool) => String(tool?.parameters?.properties?.file_path?.description ?? '').includes('WSL distribution')
      const visible = typeof runtime?.get === 'function' ? runtime.get('read_image') : undefined
      const imageRow = entryOf(ctx, 'read-image-wsl')
      // Every layer the registry keeps: the context-global table plus one per scoped overlay. The
      // host's registration is read from wherever the registry left it instead of being assumed absent.
      const layerTables = runtime?.layers === undefined ? [] : [
        runtime.layers.global,
        ...(runtime.layers.scoped instanceof Map ? [...runtime.layers.scoped.values()] : []),
      ]
      const registered = new Set()
      for (const table of layerTables) {
        // 0.2.2-rc.1 stores a `{ definition, when }` record per name (dsh-tools register()); older
        // releases stored the tool itself. Unwrap both so isOurs/execute read the actual definition.
        for (const [name, record] of table?.tools?.entries?.() ?? []) if (name === 'read_image') registered.add(record?.definition ?? record)
      }
      const hostTool = [...registered].find((tool) => !isOurs(tool))
      const ownAnswer = visible === undefined ? null : await callReadImage(visible, png)
      const blocks = ownAnswer !== null && !ownAnswer.isError && typeof visible.output?.render === 'function'
        ? visible.output.render({ file_path: png }, ownAnswer.value)
        : []
      const imageBlock = Array.isArray(blocks) ? blocks.find((block) => block?.type === 'image') : undefined
      const imageBytes = ownAnswer?.value?.image?.bytes ?? 0
      // A direct call bypasses output validation. Check the real host schema:
      // a correct image with an undeclared field still fails before reaching the model.
      const validate = providers.tools.namespace?.validateJsonSchemaValue
      const violations = validate === undefined
        ? ['validateJsonSchemaValue is not exported by the linked dsh-tools']
        : ownAnswer?.value === undefined || visible?.output?.schema === undefined
          ? ['no schema/value pair to check']
          : validate(visible.output.schema, ownAnswer.value, 'value')
      const answered = ownAnswer !== null && !ownAnswer.isError && isOurs(visible)
        && imageBytes > 0 && (imageBlock?.attachment?.bytes ?? 0) === imageBytes
        && String(ownAnswer?.value?.path ?? '').endsWith('w54-probe.png')
        && violations.length === 0
      const hostAnswer = hostTool === undefined ? null : await callReadImage(hostTool, png)
      // The other file tools must still answer with our row mounted: the world's image read takes a
      // name the host's suite also registers, and a fix that cost `read`/`write`/`edit` is not a fix.
      const fileToolAnswers = await callFileTools(runtime)
      const displaced = hostTool === undefined
      const hostStillFails = displaced || hostAnswer?.message === REALM_ERROR
      const census = `${registered.size} definition(s) of the name across ${layerTables.length} registry layer(s);`
        + ` ours=${[...registered].filter(isOurs).length}, host=${[...registered].filter((tool) => !isOurs(tool)).length}`
        + `; read-image-wsl row: ${imageRow === undefined ? 'no entry' : `state ${imageRow.fiber?.state}`}`
      add('6-world-answers-with-own-image-read', answered && hostStillFails && fileToolAnswers.ok,
        `dispatcher resolves ${isOurs(visible) ? 'this plugin\'s read' : 'the host read or nothing'} → `
          + (ownAnswer === null ? 'no tool to ask' : `${ownAnswer.ms}ms ${ownAnswer.isError ? `throws ${JSON.stringify(ownAnswer.message)}` : `answers ${JSON.stringify(ownAnswer.message)}`}`)
          + ` | the host's own read_image in the same boot: `
          + (hostAnswer === null ? `not in the registry — our row holds the name (arm 2/5 is the same world with our row absent, where it answers ${JSON.stringify(REALM_ERROR)})` : `${hostAnswer.ms}ms ${JSON.stringify(hostAnswer.message)}`)
          + ` | ${census} | rendered image block: ${imageBlock === undefined ? 'none' : `${imageBlock?.attachment?.mediaType}/${imageBlock?.attachment?.bytes} bytes`}`
        + ` | host output gate on our value: ${violations.length === 0 ? 'clean' : JSON.stringify(violations).slice(0, 300)}`
          + ` | ${fileToolAnswers.detail} (world text: ${generatedImageFile})`)
    })
  }

  const reproduced = realmAnswer !== null && realmAnswer.message === REALM_ERROR
  const result = id => rows.find(entry => entry.id === id)
  const controlRow = result('0-control-nonwsl-world')
  const controlOk = controlRow?.ok === true
  const mutationOk = result('4-mutation-fs-token-removed')?.ok === true
  const worldReadRow = result('6-world-answers-with-own-image-read')
  const worldReadOk = worldReadRow?.ok === true
  const controlMs = controlRow === undefined ? '?' : String(controlRow.detail).split('ms')[0]
  const verdict = controlOk && reproduced && mutationOk
    ? worldReadOk
      ? `W54-REALM-CONFIRMED — read_image answers in a root-realm world (${controlMs}ms) and answers ${JSON.stringify(REALM_ERROR)}`
        + ` inside the generated isolate world, and the string disappears when the single "fs: true" token is`
        + ` removed from that text — so that token, not the machine, causes the failure (see row 3 for which`
        + ` realm key carries fs on each side). Row 6: in that same isolate world the dispatcher's read_image`
        + ` is this plugin's own read and it answers with the image; the host's registration is either absent`
        + ` (the world switches it off, #105) or still answers the realm string — either way the name has one`
        + ` working answer, which is what makes row 6 a fix rather than a repaired lookup`
      : `W54-REALM-CONFIRMED BUT THIS PLUGIN'S OWN READ DOES NOT ANSWER — rows 0/2/4 still measure the realm`
        + ` defect, row 6 is red: ${worldReadRow === undefined ? 'the generator mounted no read-image-wsl row' : worldReadRow.detail}`
    : controlOk && !reproduced
      ? `W54-NOT-REPRODUCED — the isolate world answered read_image (${realmAnswer === null ? 'no tool was mounted in it' : JSON.stringify(realmAnswer.message)});`
        + ' either #54 needs a fact this harness does not carry, or it is fixed; rows 2-5 are not a mechanism reading'
      : 'W54-INSTRUMENT-BROKEN — the control arm did not answer, so no red below is evidence about the realm (see row 0)'

  console.log(`# closure the arms stood on: ${JSON.stringify(Object.fromEntries(loadedFrom), null, 0)}`)
  console.log(`# generated world text written to ${generatedFile}`)
  report(rows, verdict)
} catch (error) {
  if (error?.code === 'E_CLOSURE_INCOMPLETE') {
    // Not measured **here**, said in the vocabulary the seam ledger counts, and not a pass.
    console.error(`SKIP: realm-probe — the pinned closure cannot load the fs tool suite (${outOf(error).slice(0, 300)})`)
    console.log(`W54-ISOLATE-PROBE PASSED (1 skipped — a skip is not a pass): #54's arms need @deepseek-ai/dsh-attachment, which is not in ci/pinned-deps.json`)
    process.exit(0)
  }
  for (const entry of rows) console.log(JSON.stringify(entry))
  console.log(JSON.stringify({ verdict: 'NOT-MEASURED', message: outOf(error).slice(0, 1_200) }))
  console.log('W54-ISOLATE-PROBE FAILED (1 failing — the instrument died before it could read anything)')
  process.exit(2)
}

/** Every loader entry, nested ones included, in the order the Loader reports them. */
function entries (ctx) {
  try {
    return [...ctx.loader.entries()]
  } catch {
    return []
  }
}

/** The entry with one id, searching nested groups too (`loader.resolve` only walks the root store). */
function entryOf (ctx, id) {
  return entries(ctx).find(entry => entry.options?.id === id)
}
