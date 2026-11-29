import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listWorkspaces, registerWindows, removeWorkspace } from '../../src/client/api.ts'

function withFetch (t, implementation) {
  const previous = globalThis.fetch
  globalThis.fetch = implementation
  t.after(() => { globalThis.fetch = previous })
}

const ok = value => new Response(JSON.stringify({ ok: true, value }), { status: 200, headers: { 'content-type': 'application/json' } })

test('workspace lifecycle calls use the public route envelope', async t => {
  const requests = []
  withFetch(t, async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) })
    const { method, params } = requests.at(-1).body
    if (method === 'removeWorkspace') return ok({ removed: params.path })
    if (method === 'registerWindows') return ok(null)
    return ok(['D:\\Temp\\workspace'])
  })
  await registerWindows('/mnt/d/temp/workspace', 'Ubuntu', 'ruler')
  assert.deepEqual(await removeWorkspace('D:\\Temp\\workspace'), { removed: 'D:\\Temp\\workspace' })
  assert.deepEqual(await listWorkspaces(), ['D:\\Temp\\workspace'])
  assert.deepEqual(requests.map(request => request.body.method), ['registerWindows', 'removeWorkspace', 'listWorkspaces'])
  assert.ok(requests.every(request => request.url === '/wsl-workspace/api'))
  assert.deepEqual(requests[0].body.params, { linuxPath: '/mnt/d/temp/workspace', distro: 'Ubuntu', username: 'ruler' })
})

test('transport and envelope failures name the method and preserve the cause', async t => {
  let answer = new Response(JSON.stringify({ ok: false, error: 'outside roots' }), { status: 403 })
  withFetch(t, async () => answer)
  await assert.rejects(removeWorkspace('D:\\Temp\\workspace'), /removeWorkspace answered HTTP 403: outside roots/)

  answer = new Response(JSON.stringify({ ok: true }), { status: 200 })
  await assert.rejects(listWorkspaces(), /listWorkspaces answered ok without a value/)

  answer = new Response(JSON.stringify({ ok: false }), { status: 200 })
  await assert.rejects(listWorkspaces(), /refused without a reason/)
})
