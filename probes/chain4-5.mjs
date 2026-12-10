/**
 * Chain probes: `read_image` (chain 4) and `wsl_terminal` (chain 5).
 *
 * Both tools are registered through their real `apply`, and their services are stubs that record what
 * they were asked for. What is measured is the order of checks and the exact request the plugin hands
 * to the host: the fs calls, the byte ceiling, the terminal spawn shape.
 *
 * Usage: node probes/chain4-5.mjs
 */
import { Context } from '@deepseek-ai/cordis'

const say = (id, fields) => console.log(JSON.stringify({ id, ...fields }))

function registry(ctx) {
  const captured = []
  ctx.provide('tools')
  ctx.set('tools', { register(tool) { captured.push(tool); return () => {} } })
  return captured
}

// ------------------------------------------------------------------ chain 4
const imageCalls = { resolve: [], stat: [], readBytes: [], saveImage: [] }

function imageCtx({ withFs = true, withAttachments = true, mediaTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], info = { type: 'file', version: 3 }, bytes = [0x89, 0x50, 0x4e, 0x47] } = {}) {
  const ctx = new Context()
  const tools = registry(ctx)
  if (withFs) {
    ctx.provide('fs')
    ctx.set('fs', {
      async resolve(path, opts) {
        imageCalls.resolve.push({ path, opts })
        return { displayPath: path, path }
      },
      async stat(target) {
        imageCalls.stat.push(target)
        return info
      },
      async readBytes(target, signal, cap) {
        imageCalls.readBytes.push({ cap, signal: signal === undefined ? 'none' : 'signal' })
        return new Uint8Array(bytes)
      },
    })
  }
  if (withAttachments) {
    ctx.provide('attachments')
    ctx.set('attachments', {
      imageLimits: { mediaTypes, maxImageBytes: 5_000_000, maxMessageImageBytes: 2_000_000 },
      async saveImage(request) {
        imageCalls.saveImage.push({ mediaType: request.mediaType, name: request.name, size: request.data.length })
        return { kind: 'image', mediaType: request.mediaType }
      },
    })
  }
  ctx.provide('llm')
  ctx.set('llm', { async resolveModelInfo() { return { inputModalities: ['image', 'text'] } } })
  return { ctx, tools }
}

const imageExec = { signal: undefined, agent: { id: 'a1', options: { provider: 'stub', model: 'vision' }, session: { header: { cwd: '\\\\wsl.localhost\\Ubuntu\\tmp' } } } }

const { ctx: ictx, tools: itools } = imageCtx()
const imageMod = await import('../src/host/wsl-image-tool.ts')
imageMod.apply(ictx)
const imageTool = itools.find(t => /image/i.test(t.name ?? ''))
say('image-register', { names: itools.map(t => t.name), found: imageTool !== undefined })

const attempt = async (id, tool, args, exec = imageExec) => {
  try {
    const value = await tool.execute(args, exec)
    say(id, { ok: true, value: JSON.stringify(value).slice(0, 60) })
  } catch (error) {
    say(id, { ok: false, message: String(error.message).slice(0, 80) })
  }
}

await attempt('image-ok', imageTool, { file_path: '/tmp/pic.png' })
say('image-io', {
  resolved: imageCalls.resolve.length,
  statted: imageCalls.stat.length,
  readCap: imageCalls.readBytes[0]?.cap ?? null,
  saved: imageCalls.saveImage[0] ?? null,
})

await attempt('image-short-bytes-refused', imageTool, { file_path: '/tmp/pic.bmp' })
await attempt('image-unknown-bytes', imageTool, { file_path: '/tmp/noext', }, imageExec)

// Missing services must refuse by name, not crash on a property read.
for (const [id, options] of [['image-no-fs', { withFs: false }], ['image-no-attachments', { withAttachments: false }]]) {
  const built = imageCtx(options)
  imageMod.apply(built.ctx)
  const tool = built.tools.find(t => /image/i.test(t.name ?? ''))
  await attempt(id, tool, { file_path: '/tmp/pic.png' })
}

// ------------------------------------------------------------------ chain 5
const terminalCalls = { spawn: [], list: 0 }

function terminalCtx({ withTerminals = true } = {}) {
  const ctx = new Context()
  const tools = registry(ctx)
  if (withTerminals) {
    ctx.provide('terminals')
    ctx.set('terminals', {
      list() { terminalCalls.list += 1; return [] },
      async spawn(owner, request, signal) {
        terminalCalls.spawn.push({ request, signal: signal === undefined ? 'none' : 'signal' })
        return { sessionId: 'term-1', motd: '', status: { kind: 'running' } }
      },
      startSend() { return { done: Promise.resolve({ viewport: 'screen', truncated: false, sessionStatus: { kind: 'running' }, waitReason: 'inferred_idle' }), readOutput: () => ({ delta: 'screen', truncated: false }), status: { kind: 'idle' } } },
      read() { return { data: '' } },
      signal() { return [] },
      kill() { return [] },
    })
  }
  return { ctx, tools }
}

const termExec = { signal: undefined, agent: { id: 'a1', session: { header: { cwd: '\\\\wsl.localhost\\Ubuntu\\home' } } } }
const { ctx: tctx, tools: ttools } = terminalCtx()
const terminalMod = await import('../src/host/wsl-terminal-tool.ts')
terminalMod.apply(tctx)
const terminalTool = ttools.find(t => /terminal/i.test(t.name ?? ''))
say('terminal-register', { names: ttools.map(t => t.name), found: terminalTool !== undefined })

await attempt('terminal-open', terminalTool, { action: 'open' }, termExec)
say('terminal-spawn-request', terminalCalls.spawn[0] ?? null)

await attempt('terminal-list-empty', terminalTool, { action: 'list' }, termExec)
await attempt('terminal-send-no-session', terminalTool, { action: 'send', text: 'ls' }, termExec)
say('terminal-send-spawned', terminalCalls.spawn.length)

const missing = terminalCtx({ withTerminals: false })
terminalMod.apply(missing.ctx)
const bare = missing.tools.find(t => /terminal/i.test(t.name ?? ''))
await attempt('terminal-no-service', bare, { action: 'open' }, termExec)
await attempt('terminal-no-owner', terminalTool, { action: 'open' }, { signal: undefined, agent: undefined })