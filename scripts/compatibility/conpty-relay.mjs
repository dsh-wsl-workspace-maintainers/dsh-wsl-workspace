// #40. The interpreter chosen for packaged Desktop must give the actual
// host's ConPTY backend a live bash prompt. Electron can start yet write
// nothing. Pass the release's runtime.json to use its own node-pty.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { root as plugin } from '../gate-files.mjs';
import { escapeRegExp, uncOf } from './share.mjs';
import { resolveRelayNode } from '../../src/shared/relay-node.ts';
import { CONTROLLED_PROMPT, readinessContract } from '../../src/shared/wsl-env.ts';

const manifest = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
const cwd = process.env.WSL_COMPAT_RELAY_CWD || uncOf('/home/mille/symprobe/ws');
const relay = path.join(plugin, 'lib', 'wsl-relay.js');

function nodePtyPath(runtimeRoot) {
  const candidates = [
    path.join(runtimeRoot, 'node_modules', '.pnpm', 'node_modules', 'node-pty'),
    path.join(runtimeRoot, 'node_modules', '@deepseek-ai', 'dsh-subprocess-local', 'node_modules', 'node-pty'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'lib', 'index.js'))) return candidate;
  }
  throw new Error(`conpty-relay: no node-pty under ${runtimeRoot} (tried ${candidates.join(', ')})`);
}

// Reproduce the host's scrubbed environment before adding its overrides.
function childEnvironment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) =>
    value !== undefined && !/KEY|PASSWORD|SECRET|TOKEN|^DSH_/i.test(key)));
  return {
    ...env,
    TERM: 'dumb',
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    // check-host-prompt-parity compares the exact declaration to the host.
    ...readinessContract(),
    BASH_SILENCE_DEPRECATION_WARNING: '1',
    DSH_SHELL: '1',
    DSH_SESSION_ID: 'compat-session',
    DSH_PTY_SESSION_ID: 'compat-pty',
    ...process.env.WSL_COMPAT_USER === undefined ? {} : { DSH_WSL_USER: process.env.WSL_COMPAT_USER },
  };
}

async function underConpty(pty, exe) {
  const terminal = pty.spawn(exe, [relay], {
    name: 'xterm-256color', cols: 80, rows: 24, cwd, env: childEnvironment(),
  });
  const started = Date.now();
  const chunks = [];
  const done = Promise.withResolvers();
  let exit;
  terminal.onData(data => { chunks.push(data) });
  terminal.onExit(event => { exit = event; done.resolve() });
  const timer = setTimeout(done.resolve, 10_000);
  await done.promise;
  clearTimeout(timer);
  const output = chunks.join('');
  try { terminal.kill() } catch { /* already gone */ }
  return { output, exit, ms: Date.now() - started };
}

const pty = createRequire(import.meta.url)(nodePtyPath(manifest.runtimeRoot));
const resolution = await resolveRelayNode();
assert.equal(resolution.fallback, false, `no real node interpreter was found: ${resolution.source}`);
console.log(`conpty-relay: interpreter ${resolution.path} (${resolution.source})`);

const run = await underConpty(pty, resolution.path);
// OSC 133 must be present on the wire. Strip control sequences only for
// the literal host prompt, which a distribution's default prompt cannot satisfy.
const printable = run.output.replace(/\u001b\][^\u0007]*\u0007/g, '').replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '');
assert.ok(
  run.output.length > 0,
  `the interpreter wrote nothing to the ConPTY (exit ${JSON.stringify(run.exit)} after ${run.ms}ms) — this is the issue #40 failure`,
);
assert.equal(run.exit, undefined, `the shell exited instead of staying up: ${JSON.stringify(run.exit)}`);
assert.ok(run.output.includes(']133;D;'),
  `no OSC 133;D readiness marker reached the wire — PROMPT_COMMAND did not cross into the distribution: ${JSON.stringify(printable.slice(0, 200))}`);
assert.match(printable, new RegExp(escapeRegExp(CONTROLLED_PROMPT.trimEnd())),
  `the host's controlled prompt never appeared — the readiness contract is not in effect: ${JSON.stringify(printable.slice(0, 200))}`);

console.log(`PASS conpty-relay: ${resolution.path} gives the host's controlled prompt under a real ConPTY (${run.output.length} bytes, marker + ${JSON.stringify(CONTROLLED_PROMPT)} both present)`);
console.log('PASS conpty-relay: the interpreter is not the Electron executable, and the resolution reported no fallback');
