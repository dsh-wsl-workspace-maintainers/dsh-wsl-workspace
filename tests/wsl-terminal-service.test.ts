/**
 * The terminal-door realm's registry override (issue #70). Runs in `test:node`, which has
 * the pinned host closure; `test:unit` must stay free of `@deepseek-ai/*` imports.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { TerminalSessionService } from '@deepseek-ai/dsh-terminal'
import WslTerminalService from '../src/host/wsl-terminal-service.ts'

test('the door\'s terminal registry never reports owner activity to the host PTY fence', () => {
  assert.equal(Object.getPrototypeOf(WslTerminalService.prototype), TerminalSessionService.prototype, 'every other terminal behaviour is inherited unchanged')
  assert.notEqual(WslTerminalService.prototype.hasOwnerActivity, TerminalSessionService.prototype.hasOwnerActivity, 'owner activity is the only override')
  assert.equal(WslTerminalService.prototype.hasOwnerActivity.call(null), false, 'the host ensureSandboxModeFence never fires in this realm')
})
