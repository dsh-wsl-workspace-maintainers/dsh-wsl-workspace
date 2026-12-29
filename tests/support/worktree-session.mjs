// Explicit opt-in. All changes are in a new temporary repository.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { SessionDataService, ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import Projections from '@deepseek-ai/dsh-session-projection'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import Policy from '@deepseek-ai/dsh-sandbox-policy'
import Sandbox from '@deepseek-ai/dsh-sandbox-local'
import Forge from '@deepseek-ai/dsh-experimental-forge'
import * as Tools from '@deepseek-ai/dsh-experimental-tool-worktree'
import Worktrees from '../../lib/wsl-worktree.js'
import Panel from '../../lib/wsl-forge-panel.js'

const distro = process.env.DSH_TEST_WSL_DISTRO
if (process.platform !== 'win32') throw new Error('This integration check requires Windows')
if (distro && !process.env.DSH_WSL_LANDLOCK) throw new Error('Set DSH_WSL_LANDLOCK for the restricted WSL test')
const hostDir = mkdtempSync(join(tmpdir(), 'test-worktrees-'))
const wsl = (...args) => execFileSync('wsl.exe', ['-d', distro, '--cd', '/tmp', '--exec', ...args], {
  encoding: 'utf8', windowsHide: true, timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
}).trim()
const linux = distro ? wsl('/usr/bin/mktemp', '-d', '/tmp/dsh-worktree-XXXXXXXXXX') : undefined
if (linux && !/^\/tmp\/dsh-worktree-[A-Za-z0-9]{10}$/.test(linux)) throw Error('Unexpected temporary directory')
const root = distro ? '\\\\wsl.localhost\\' + distro + linux.replaceAll('/', '\\') : hostDir
const git = (...args) => distro ? wsl('/usr/bin/git', '-C', linux, ...args)
  : execFileSync('git', args, {cwd:hostDir, encoding:'utf8', windowsHide:true,stdio:['ignore','pipe','pipe']}).trim()
const ctx = new Context()
const tools = new Map(), agents = new Map()
const signal = AbortSignal.timeout(120000)
async function mount(plugin, config) {
  const fiber = ctx.plugin(plugin, config)
  await fiber
  if (fiber.state !== 2) throw Error('inactive plugin ' + plugin.name + ' ' + fiber.state)
}
function fixture(id) {
  const header = { version: SESSION_FORMAT_VERSION, id, createdAt: Date.now(), isSeeded: false, cwd:root }
  const data = new ArraySessionData({header,events:[],inheritedEventCount:0},ctx.sessionData)
  const session = Session.fromData(data, {mode:'create'})
  const agent = {id, session, ctx, inject(){}, inbox:{nextStep:[],nextTurn:[]}, runMaintenance: w => w(signal)}
  agents.set(id,agent)
  return agent
}
try {
  git('init','-q','-b','main')
  writeFileSync(join(root, 'example.txt'),'base\n')
  git('add','example.txt')
  git('-c','user.name=fixture','-c','user.email=test@example.invalid','commit','-q','-m','initial')
  ctx.provide('tools',{register(tool){tools.set(tool.name,tool);return ()=>tools.delete(tool.name)}})
  ctx.provide('agents',agents)
  ctx.provide('forgeSession',{})
  for (const plugin of [SessionDataService,Projections,LocalFs,Subprocess,WorkingDirectory,Sandbox,Forge]) await mount(plugin)
  await mount(Policy,{mode:distro?'workspace-write':'danger-full-access',workspaceRoot:root})
  await mount(Worktrees)
  await mount(Tools)
  await mount(Panel)
  const agent=fixture('worktree-test')
  const call=(name,params)=>tools.get(name).execute(params,{agent,signal})
  const panel=ctx.forgePanel
  const created=await call('enter_worktree',{name:'tool-first',from:'HEAD'})
  assert.equal(created.created,true)
  assert.equal(created.path,join(root,'.agents','worktrees','tool-first'))
  assert.equal(ctx.workingDirectory.get(agent.session),created.path)
  assert.equal(git('-C','.agents/worktrees/tool-first','branch','--show-current'),'tool-first')
  assert.doesNotMatch(git('worktree','list','--porcelain'),/prunable/)
  console.log('tool create, Git registration OK')
  await call('exit_worktree',{})
  assert.equal(ctx.workingDirectory.get(agent.session),root)
  assert.equal((await call('enter_worktree',{name:'tool-first'})).created,false)
  await call('exit_worktree',{})
  console.log('exit and existing checkout OK')
  const other=fixture('panel-test')
  const session=other.session
  await panel.requestWorktree(session,null,'cancelled',signal)
  await panel.cancelWorktree(session,signal)
  assert.doesNotMatch(git('branch','--list'),/cancelled/)
  await panel.requestWorktree(session,null,'panel-first',signal)
  await ctx.waterfall('agent/pre-step',{agent:other,step:1,signal},async()=>({kind:'accept',messages:[]}))
  const path=ctx.workingDirectory.get(session)
  assert.equal(path,join(root,'.agents','worktrees','panel-first'))
  assert.equal(git('-C','.agents/worktrees/panel-first','branch','--show-current'),'panel-first')
  console.log('native panel request, cancellation and checkout OK')
  writeFileSync(join(path,'example.txt'),'panel change\n')
  writeFileSync(join(path,'added.txt'),'new\n')
  const diff=await panel.localDiff(session,{kind:'unstaged'},signal)
  assert.match(JSON.stringify(diff),/example\.txt/)
  assert.match(JSON.stringify(diff),/added\.txt/)
  assert.equal(git('show','HEAD:example.txt'),'base')
  assert.doesNotMatch(git('worktree','list','--porcelain'),/prunable/)
  console.log('native panel diff OK')
  git('-C','.agents/worktrees/panel-first','restore','example.txt')
  if(distro) wsl('/bin/rm','--',linux+'/.agents/worktrees/panel-first/added.txt')
  else rmSync(join(path,'added.txt'))
  git('worktree','remove','--','.agents/worktrees/panel-first')
  await panel.restoreWorktree(session,signal)
  assert.equal(git('-C','.agents/worktrees/panel-first','branch','--show-current'),'panel-first')
  assert.doesNotMatch(git('worktree','list','--porcelain'),/prunable/)
  console.log('native panel restore OK')
} finally {
  if(linux) wsl('/bin/rm','-rf','--',linux)
  rmSync(hostDir,{recursive:true,force:true})
  console.log('fixture removed')
}
