// #54 and G5 use the same host file suite. Resolve in the same order, with
// #54's scratch peer overrides or G5's release-checked imports. Mount order
// differs: workingDirectory and sessionProjections must share the tool's fs.
import { join } from 'node:path'
import { hostRoots } from './host-closure.mjs'
import { fileRow } from './profile-fixture.mjs'

export const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export function profileBootFile(available) {
  const file = hostRoots().map(root => join(root, '@deepseek-ai', 'dsh', 'lib', 'profile-boot.js')).find(available)
  if (!file) throw new Error('@deepseek-ai/dsh/lib/profile-boot.js is in neither linked tree — run `node ci/install-pinned.mjs`')
  return file
}

export async function fileSuite(load, extra = {}) {
  const providers = {}
  const packages = {
    'system-prompt': '@deepseek-ai/dsh-system-prompt',
    tools: '@deepseek-ai/dsh-tools',
    'fs-local': '@deepseek-ai/dsh-fs-local',
    attachment: '@deepseek-ai/dsh-attachment-local',
    llm: '@deepseek-ai/dsh-llm',
    'tool-fs': '@deepseek-ai/dsh-tool-fs',
    webserver: '@deepseek-ai/dsh-host-webserver',
    'working-directory': '@deepseek-ai/dsh-working-directory',
    'session-projection': '@deepseek-ai/dsh-session-projection',
    ...extra,
  }
  for (const [id, name] of Object.entries(packages)) providers[id] = await load(name)
  const mount = (...ids) => ids.flatMap(id => fileRow(id, providers[id].file))
  return { providers, mount }
}

// read_image checks image support before touching fs. Use the host's adapter
// API on both sides of the realm boundary. No completion or credentials needed.
export function imageRoute(ctx, provider, probe) {
  const llm = ctx.get('llm')
  if (llm === undefined) throw new Error('no llm service mounted — the image route gate cannot be satisfied')
  // Follow the same registration path as the shipped adapter, without streaming.
  if (typeof llm.registerAdapter !== 'function') {
    throw new Error('missing llm.registerAdapter, the route used by @deepseek-ai/dsh-llm-pi-ai')
  }
  llm.registerAdapter([provider], {
    providerInfo: id => ({ id, name: id }),
    providerRetryPolicy: () => undefined,
    async listModels() { return [] },
    async resolveModel(provider, model) {
      return { provider, id: model, name: model, inputModalities: ['text', 'image'], context: { contextWindow: 128_000 } }
    },
    async prepareCall() { throw new Error(`${probe} never streams a completion`) },
    async * stream() {},
  })
  return llm
}
