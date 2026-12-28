import { TerminalSessionService } from "@deepseek-ai/dsh-terminal";
//#region src/host/wsl-terminal-service.ts
/**
* The terminal-door realm's own terminal registry.
*
* The host's `@deepseek-ai/dsh-terminal-bash` installs `ensureSandboxModeFence` on the first
* spawn of one of its PTY backends: while `ctx.terminals.hasOwnerActivity(owner)` is true for an
* Agent, any `sandbox/mode` change for that Agent's session throws (issue #70). On a WSL session
* the door's PTY runs this plugin's relay, and its confinement is decided by `sandbox-wsl`, not
* by the host's Windows sandbox mode — a Windows permission switch cannot invalidate it.
*
* Mounting this subclass in the door's `isolate: { terminals: true }` realm keeps `wsl_terminal`
* on the host's exact `TerminalSessionService` implementation while scoping the fence's `state.pty`
* to a registry that never reports owner activity. The host's root terminal registry — and the
* fence protecting its own PTYs — is untouched.
*
* @module dsh-wsl-workspace/host/wsl-terminal-service
*/
var WslTerminalService = class extends TerminalSessionService {
	hasOwnerActivity() {
		return false;
	}
};
//#endregion
export { WslTerminalService as default };

//# sourceMappingURL=wsl-terminal-service.js.map