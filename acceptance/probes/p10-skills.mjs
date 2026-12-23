/** P10 / F1,F4: nested/symlinked WSL skills are discovered, cached, and invalidated by real file changes. */
import { join } from 'node:path'
import { expect, nonce, wsl } from '../lib/oracle.mjs'
import { runProbe, ROOT } from '../lib/probe.mjs'
import { fileUrl } from '../lib/subject.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

await runProbe('P10-SKILLS', async () => {
  const DISTRO = process.env.DSH_DRILL_DISTRO ?? 'Ubuntu'
  const { Context } = await import(fileUrl(join(ROOT, 'node_modules', '@deepseek-ai', 'cordis', 'lib', 'index.js')))
  const mod = await import(fileUrl(join(ROOT, 'lib', 'index.js')))
  const ctx = new Context()
  // Host service seams only: the oracle is the real WSL filesystem.
  ctx.provide('webServer', { register: () => () => {} })
  let provider = null
  ctx.provide('skills', {
    registerProvider: create => {
      provider = create({ signal: new AbortController().signal, invalidate() {} })
      return () => {}
    },
  })
  mod.apply(ctx, {})
  expect(provider !== null, { provider }, 'plugin did not register the WSL skills provider')

  const token = nonce()
  const root = `/tmp/dsh-drill-p10-${token}`
  const skill = (dir, name, body) => `mkdir -p '${dir}/${name}'; printf -- '---\\nname: ${name}\\ndescription: ${body}\\n---\\n${body}_BODY\\n' > '${dir}/${name}/SKILL.md'`
  await wsl([
    `mkdir -p '${root}/nested' '${root}/other-project'`,
    skill(`${root}/.dsh/skills`, 'alpha', `ALPHA_${token}`),
    skill(`${root}/nested/.agents/skills`, 'beta', `BETA_${token}`),
    skill(`${root}/other-project/.dsh/skills`, 'gamma', `GAMMA_${token}`),
    `ln -s '${root}/other-project' '${root}/linked'`,
  ].join('; '))

  const cwd = `\\\\wsl.localhost\\${DISTRO}\\tmp\\dsh-drill-p10-${token}`
  try {
    const list = await provider.list({ cwd })
    const names = list.map(s => s.name)
    expect(['alpha', 'beta', 'gamma'].every(n => names.includes(n)), { names }, 'nested/symlinked skills missing')
    const alpha = list.find(s => s.name === 'alpha')
    const body = await provider.get(alpha, { cwd })
    expect(JSON.stringify(body).includes(`ALPHA_${token}_BODY`), { body: JSON.stringify(body).slice(0, 300) }, 'skill body did not match the real file')

    const nonWsl = await provider.list({ cwd: process.cwd() })
    expect(nonWsl.length === 0, { nonWsl }, 'non-WSL cwd returned skills')

    // Real file change under an existing scan root must invalidate the cache.
    await wsl(skill(`${root}/.dsh/skills`, 'delta', `DELTA_${token}`))
    let refreshed = []
    for (let i = 0; i < 30; i += 1) {
      refreshed = (await provider.list({ cwd })).map(s => s.name)
      if (refreshed.includes('delta')) break
      await sleep(250)
    }
    expect(refreshed.includes('delta'), { refreshed }, 'new skill was not observed after cache invalidation')
    return { discovered: names, bodyMatched: true, nonWslEmpty: true, cacheInvalidated: true }
  } finally {
    await wsl(`rm -rf '${root}'`)
  }
})
