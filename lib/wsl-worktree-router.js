import { S as parseWslUnc } from "./wsl-credentials-DpeVWtmr.js";
import { t as previewFiles } from "./wsl-preview-CUXsVIx2.js";
import { t as worktreeContext } from "./wsl-worktree-context-CiaLMbxw.js";
import { Context } from "@deepseek-ai/cordis";
//#region src/host/wsl-skill-watches.ts
/**
* Desktop can look up the catalog in the standard preset before switching to
* its WSL variant. The native provider then retains a watchFile on each
* absent project root, even after switching. Keep its candidates, ranks and
* shared roots, excluding only WSL projects from its watcher registrations.
*/
function registryFor(native) {
	return { registerProvider(create) {
		return native.registerProvider((control) => {
			const provider = create(control);
			const manager = provider.watchManager;
			if (typeof manager?.observeRoots === "function") {
				const observe = manager.observeRoots.bind(manager);
				manager.observeRoots = (roots) => observe(roots.filter((root) => !root.projectRoot || !parseWslUnc(root.projectRoot)));
			}
			return provider;
		});
	} };
}
/** Preset plugins are fibers, not necessarily top-level loader entries. */
function routeSkillWatches(host) {
	const attached = /* @__PURE__ */ new Map();
	const update = (fiber) => {
		if (fiber.uid === null) {
			attached.get(fiber)?.();
			attached.delete(fiber);
			return;
		}
		if (fiber.runtime?.name !== "skill-filesystem" || !("skills" in fiber.inject) || attached.has(fiber)) return;
		const ctx = fiber.ctx;
		const previous = ctx[Context.isolate];
		if (previous.skills !== host[Context.isolate].skills) return;
		const native = ctx.get("skills");
		if (!native?.registerProvider) return;
		const scope = host.isolate("skills");
		const dispose = scope.provide("skills", registryFor(native));
		const local = Object.create(previous);
		local.skills = scope[Context.isolate].skills;
		ctx[Context.isolate] = local;
		attached.set(fiber, () => {
			if (ctx[Context.isolate] === local) ctx[Context.isolate] = previous;
			if (fiber.uid !== null) host.reflect.notify(["skills"], (context) => context === ctx);
			dispose();
		});
		if (fiber.state !== 0) scope.reflect.notify(["skills"], (context) => context === ctx);
	};
	host.effect(() => () => {
		for (const detach of attached.values()) detach();
		attached.clear();
	});
	host.on("internal/plugin", update);
	for (const runtime of host.registry.values()) if (runtime.name === "skill-filesystem") for (const fiber of runtime.fibers) update(fiber);
}
//#endregion
//#region src/host/wsl-worktree-router.ts
/**
* Private Cordis contexts for the native consumers that run in the host
* plane, outside the WSL preset. Mounting a second worktree service would
* split projections and reclamation. Static patches miss later installs.
*/
const name = "wsl-worktree-router";
const consumers = /* @__PURE__ */ new Set(["@deepseek-ai/dsh-experimental-worktree", "@deepseek-ai/dsh-experimental-client-ui-forge"]);
const services = [
	"fs",
	"sandbox",
	"subprocess"
];
function route(host, loader, routed, names, keys) {
	const labels = routed[Context.isolate];
	const attached = /* @__PURE__ */ new Set();
	const update = (entry) => {
		const local = entry.ctx[Context.isolate];
		if (entry.disabled || !names.has(entry.options.name ?? "")) return;
		if (local === host[Context.isolate] || local === host[Context.root][Context.isolate]) return;
		if (keys.some((key) => local[key] !== host[Context.isolate][key] && local[key] !== labels[key])) return;
		if (keys.every((key) => local[key] === labels[key])) return;
		for (const key of keys) local[key] = labels[key];
		attached.add(entry);
		routed.reflect.notify([...keys], (scope) => scope[Context.isolate] === local);
	};
	host.effect(() => () => {
		for (const entry of attached) {
			const local = entry.ctx[Context.isolate];
			for (const key of keys) if (local[key] === labels[key]) delete local[key];
			host.reflect.notify([...keys], (scope) => scope[Context.isolate] === local);
		}
		attached.clear();
	});
	host.on("loader/patch-context", async (entry, next) => {
		await next();
		update(entry);
	});
	for (const entry of loader.entries()) update(entry);
	return (name) => [...attached].some((entry) => !entry.disabled && entry.options.name === name && keys.every((key) => entry.ctx[Context.isolate][key] === labels[key]));
}
function apply(ctx) {
	if (process.platform !== "win32") return;
	const loader = ctx.get("loader");
	if (!loader?.entries || !ctx.reflect.notify) return;
	ctx.inject(["skills"], routeSkillWatches);
	ctx.inject(["fs"], (host) => {
		const scope = host.isolate("fs");
		scope.provide("fs", previewFiles(host.fs));
		route(host, loader, scope, /* @__PURE__ */ new Set(["@deepseek-ai/dsh-api-workspace-files"]), ["fs"]);
	});
	ctx.inject([...services], (host) => {
		const active = route(host, loader, worktreeContext(host), consumers, services);
		host.provide("wslWorktreeRouting", { active: () => active("@deepseek-ai/dsh-experimental-worktree") });
	});
}
//#endregion
export { apply, name };

//# sourceMappingURL=wsl-worktree-router.js.map