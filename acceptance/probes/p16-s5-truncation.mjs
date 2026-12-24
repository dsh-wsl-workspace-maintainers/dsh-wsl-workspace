/** L4 S5: oversized GUI-triggered output must be labelled truncated with full bytes in spill. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, emit, nonce, spillSnapshot, wsl } from '../lib/oracle.mjs'
import { connectCdp, createAndSelectWorkspace, dismissDialogs, sendPrompt, sleep } from '../lib/l4-gui.mjs'

const HOST_URL = process.env.DSH_DRILL_HOST_URL
const CDP = process.env.DSH_DRILL_CDP ?? 'http://127.0.0.1:9241'
const STUB = process.env.DSH_DRILL_STUB_URL ?? 'http://127.0.0.1:4455'
const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'

function toolMessage(command, id) {
  return { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'L4 truncation probe' }) } }] }
}

const sha = buf => createHash('sha256').update(buf).digest('hex')

async function main() {
  if (!HOST_URL) { emit('S5-TRUNCATION', { ok: false, skipped: true, reason: 'set DSH_DRILL_HOST_URL' }); return }
  const token = nonce()
  const wsName = `dsh-l4-s5-${token}`
  const wsLinux = `/tmp/${wsName}`
  const refFile = `${wsLinux}/expected.txt`
  const generator = `awk 'BEGIN{for(i=1;i<=12000;i++) printf "%06d %s\\n", i, "${token}"}'`
  await wsl(`mkdir -p '${wsLinux}'`)
  const ref = await wsl(`${generator} > '${refFile}'; wc -c < '${refFile}'; sha256sum '${refFile}'`)
  const expectedBytes = Number(ref.text.trim().split(/\s+/)[0])
  const expectedHash = ref.text.trim().split(/\s+/)[1]
  expect(expectedBytes > 256 * 1024 && /^[a-f0-9]{64}$/.test(expectedHash),
    { expectedBytes, expectedHash }, 'deterministic reference output not above truncation threshold')

  const q = await fetch(`${STUB}/__queue`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [
      toolMessage(generator, 'call_s5_1'),
      { role: 'assistant', content: 'S5_UI_DONE' },
    ] }),
  }).then(r => r.json())
  expect(q.queued === 2, q, 'stub queue failed')

  const before = spillSnapshot()
  const captured = new Map()
  const gui = await connectCdp(CDP, HOST_URL)
  try {
    await dismissDialogs(gui)
    const ws = await createAndSelectWorkspace(gui, `\\\\wsl.localhost\\${DISTRO}\\tmp\\${wsName}`, wsName)
    expect(ws.selected, ws, 'workspace not selected')
    const sent = await sendPrompt(gui, 'run the S5 truncation check')
    expect(sent.ok, sent, 'composer send failed')

    let uiSignal = false
    for (let i = 0; i < 120 && !uiSignal; i += 1) {
      const text = await gui.evaluate(`document.body?.innerText || ''`)
      uiSignal = text.includes('S5_UI_DONE')
      for (const [path, size] of spillSnapshot()) {
        if (!before.has(path) && size >= expectedBytes) {
          try { captured.set(path, sha(readFileSync(path))) } catch { /* host may clean up */ }
        }
      }
      if (!uiSignal) await sleep(250)
    }
    expect(uiSignal, { uiSignal }, 'S5 completion signal never reached UI')

    const toolState = await fetch(`${STUB}/__last_tool`).then(r => r.json())
    const toolText = (toolState.texts ?? []).join('\n')
    const classic = /output truncated; full output: (\S+)/i.exec(toolText)
    const omitted = /Omitted (\d+) bytes\. Full formatted result stored at: (.+?)\. Use read/i.exec(toolText)
    const truncationMarked = Boolean(classic || omitted)
    const fullPath = classic?.[1] ?? omitted?.[2]
    if (fullPath) {
      try { captured.set(fullPath, sha(readFileSync(fullPath))) } catch { /* already cleaned */ }
    }
    const exact = [...captured.entries()].filter(([, hash]) => hash === expectedHash)
    expect(truncationMarked, { truncationMarked, toolTextTail: toolText.slice(-300) },
      'oversized output was not labelled truncated with a full-output path')
    expect(exact.length > 0,
      { expectedBytes, expectedHash, captured: [...captured.entries()], fullPath },
      'no spill file matched the independent reference sha256 of the full output')
    emit('S5-TRUNCATION', { ok: true, reading: {
      expectedBytes, truncationMarked: true, fullPathHint: Boolean(fullPath), spillHashMatches: exact.length,
    } })
  } finally {
    gui.close()
    await wsl(`rm -rf '${wsLinux}'`)
  }
}

main().catch(error => emit('S5-TRUNCATION', { ok: false, error: error.message, reading: error.reading ?? null }))
