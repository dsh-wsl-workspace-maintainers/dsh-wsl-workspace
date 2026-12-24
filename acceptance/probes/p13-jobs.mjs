/** P13 / F2,F3,F5: background job output equals the independently observed WSL bytes. */
import { join } from 'node:path'
import { expect, nonce, readBytes, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { fileUrl } from '../lib/subject.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await runProbe('P13-JOBS', async () => {
  const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'
  const { Context } = await import(fileUrl(join(ROOT, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')))
  const { default: LocalJobRegistry } = await import(fileUrl(join(ROOT, 'ci', 'deps', 'node_modules', '@deepseek-ai', 'dsh-jobs-local', 'lib', 'index.js')))
  const { startBackgroundJob } = await import(fileUrl(join(ROOT, 'lib', 'wsl-jobs.js')))
  const { mountShell } = await import('../lib/subject.mjs')
  const { ctx: base } = await mountShell(ROOT, { distro: DISTRO, maxOutputBytes: 2048 })
  // Re-mount with the real jobs registry on the same context chain.
  await base.plugin(LocalJobRegistry)
  const jobs = base.get('jobs')
  expect(Boolean(jobs && typeof jobs.start === 'function'), { jobs: Boolean(jobs) }, 'jobs registry not mounted')
  const retireController = jobs.attachController('l3-jobs-probe')

  const token = nonce()
  const payload = `JOB_${token}_${token}`
  const marker = `/tmp/dsh-drill-p13-${token}`
  const { jobId } = startBackgroundJob(base, {
    command: `printf '%s' '${payload}' > '${marker}'; printf '%s' '${payload}'`,
    workdir: `\\\\wsl.localhost\\${DISTRO}\\tmp`,
  }, {})
  expect(typeof jobId === 'string' && jobId.length > 0, { jobId }, 'startBackgroundJob returned no jobId')

  let view
  for (let i = 0; i < 60; i += 1) {
    view = jobs.get(jobId)
    if (view?.status === 'completed' || view?.status === 'failed' || view?.status === 'killed') break
    await sleep(100)
  }
  expect(view?.status === 'completed', { view }, `job did not complete (status=${view?.status})`)
  const read = jobs.read(jobId)
  const text = typeof read === 'string' ? read : JSON.stringify(read)
  expect(text.includes(payload), { readSnippet: text.slice(0, 400), expected: payload }, 'job_output did not contain the full output')

  const disk = (await readBytes(marker)).toString('utf8')
  expect(disk === payload, { disk, payload }, 'independent WSL file differs from job output')
  await wsl(`rm -f '${marker}'`)
  await retireController()
  return { jobId, status: view.status, outputMatchesDisk: true }
})
