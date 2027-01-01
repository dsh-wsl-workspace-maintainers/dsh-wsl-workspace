window.__ModuleLoader__.load({
	id: "dsh-wsl-workspace",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_dom_client = require("react-dom/client");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/client/api.ts
		/**
		* Thin fetch client for the Host plugin route. The browser calls
		* POST /wsl-workspace/api with a `{ method, params }` envelope and the Host
		* answers `{ ok: true, value }` or `{ ok: false, error }`.
		*/
		/** Relative route the Host half registers (same-origin with the web server). */
		const ENDPOINT = "/wsl-workspace/api";
		async function referenceSession(sessionId, signal) {
			return call("referenceSession", {
				sessionId,
				wait: true
			}, signal);
		}
		/** Human text for an unknown rejection, reusing the repository's idiom. */
		function errorMessage(value) {
			return value instanceof Error ? value.message : String(value);
		}
		/**
/**
		* How long one call may take before it is abandoned.
		*
		* Without a ceiling a request that never settles is indistinguishable from a slow one, and the
		* dialog's Retry button is the only way out — a user who opened the Add-workspace dialog on a host
		* that is not answering has to click it to learn nothing. 30s is far above any measured local call
		* (the slowest, a `describe` that boots a profile, is well under 2 s) and far below the point where a
		* spinner becomes indistinguishable from a hang.
		*/
		const CALL_TIMEOUT_MS = 3e4;
		/**
		* The text of a refusal. A host that answers `{ok:false}` without a usable
		* `error` (a proxy inventing an envelope, a future host shape) must still
		* produce a sentence: `new Error(undefined)` renders as the word "undefined",
		* which tells the reader nothing about what went wrong.
		* @param error - whatever the envelope carried in `error`.
		* @param method - the Host method name, used when the envelope had no reason.
		* @returns the refusal text, never empty.
		*/
		function refusalText(error, method) {
			if (typeof error === "string" && error !== "") return error;
			if (error === void 0 || error === null) return `wsl-workspace ${method} was refused without a reason`;
			if (typeof error === "object") {
				const message = error.message;
				if (typeof message === "string" && message !== "") return message;
			}
			return `wsl-workspace ${method} was refused: ${errorMessage(error)}`;
		}
		/**
		* Perform one POST call and unwrap the envelope.
		*
		* Three failure shapes are answered in words rather than in shape. **`response.ok` is checked before
		* the body is trusted**: a 500 from a proxy answers HTML, and parsing it would report "non-JSON" —
		* naming the symptom and hiding the status that says what happened. The status leads even when the
		* body IS readable, because an `ok:true` on a 404 is exactly the hole this closes; the envelope's own
		* `error` is appended as detail when there is one, and never allowed to replace the status.
		* **The fetch carries a timeout**, so a request that never settles reports that instead of leaving the
		* caller waiting on a promise that cannot resolve (issue #44 §6, `T8`). **An `ok:true` with no
		* `value` is refused too**: returning `undefined` as a value would push the discovery into every
		* caller, none of which can tell it apart from an empty answer.
		* @param method - the Host method name.
		* @param params - the method payload.
		* @returns the unwrapped value, or throws an Error on transport, timeout, non-2xx, or `ok:false`.
		*/
		async function call(method, params = {}, lifetime) {
			let response;
			const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
			const signal = lifetime === void 0 ? timeout : AbortSignal.any([timeout, lifetime]);
			try {
				response = await fetch(ENDPOINT, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						method,
						params
					}),
					signal
				});
			} catch (error) {
				if (signal.aborted) throw new Error(`wsl-workspace: ${method} did not answer within ${CALL_TIMEOUT_MS / 1e3}s (${ENDPOINT})`);
				throw new Error(`wsl-workspace request failed: ${errorMessage(error)}`);
			}
			if (!response.ok) {
				let detail = "";
				try {
					const body = await response.json();
					const answered = typeof body === "object" && body !== null ? body : void 0;
					if (answered?.ok === false) detail = `: ${refusalText(answered.error, method)}`;
				} catch {}
				throw new Error(`wsl-workspace: ${method} answered HTTP ${response.status}${detail}`);
			}
			let envelope;
			try {
				envelope = await response.json();
			} catch {
				throw new Error(`wsl-workspace answered non-JSON on 2xx (${response.status}) — ${ENDPOINT}`);
			}
			if (!envelope.ok) throw new Error(refusalText(envelope.error, method));
			if (!("value" in envelope)) throw new Error(`wsl-workspace ${method} answered ok without a value`);
			return envelope.value;
		}
		/**
		* List the WSL distros installed on the host.
		* @returns distro names in registry order.
		*/
		async function listDistros(signal) {
			return call("listDistros", {}, signal);
		}
		/**
		* List one directory level inside a distro.
		* @param distro - distro name.
		* @param path - absolute Linux directory to list.
		* @returns the level's listing with ancestry.
		*/
		async function listDir(distro, path, signal) {
			return call("listDir", {
				distro,
				path
			}, signal);
		}
		/**
		* Check whether a Linux path exists and is a directory.
		* @param distro - distro name.
		* @param path - absolute Linux path.
		* @returns existence and directory facts.
		*/
		async function check(distro, path) {
			return call("check", {
				distro,
				path
			});
		}
		/**
		* Store (or clear, with an empty string) the username of one WSL workspace.
		* @param path - the workspace UNC path.
		* @param username - the Linux username; empty string clears the stored value.
		*/
		async function setWorkspaceUser(path, username) {
			return call("setUser", {
				path,
				username
			});
		}
		/**
		* Register a `/mnt/<drive>` WSL workspace under its Windows drive path,
		* recording the distro (and optional username) for the session env.
		* @param linuxPath - the `/mnt/<drive>/…` Linux path.
		* @param distro - the WSL distribution the workspace belongs to.
		* @param username - optional Linux username.
		*/
		async function registerWindows(linuxPath, distro, username) {
			return call("registerWindows", {
				linuxPath,
				distro,
				username
			});
		}
		/**
		* Remove one workspace's registration — the exit `registerWindows` had no
		* partner for (issue #129). A `/mnt/<drive>` workspace is stored under its
		* Windows drive key, and the store's only delete resolved UNC keys, so the
		* record outlived the session, the workspace and the directory itself.
		* @param path - the store key: a canonical Windows drive path or a WSL UNC path.
		* @returns the canonical key the host removed from the store.
		*/
		async function removeWorkspace(path, disableAutoBind = false) {
			return call("removeWorkspace", {
				path,
				...disableAutoBind ? { disableAutoBind } : {}
			});
		}
		/**
		* List every registered WSL workspace with its stored credentials.
		*
		* File-reference translation needs the distribution behind a `/mnt/<drive>`
		* workspace, which the key list alone does not carry.
		* @returns one record per registered workspace.
		*/
		async function listWorkspaceRecords() {
			return call("listWorkspaceRecords", { includeDisabled: true });
		}
		/**
		* Read the plugin build version and its declared DSH compatibility matrix,
		* for the dialog help panel.
		* @returns the self-description reported by the host plugin.
		*/
		async function describe(signal) {
			return call("describe", {}, signal);
		}
		/** Run the connection probe for this selection; no DeepSeek account or model is consulted. */
		async function wslConnectionCheck(distro, username = "") {
			const user = username.trim();
			const result = await call("wslConnectionCheck", {
				distro,
				...user === "" ? {} : { username: user }
			});
			if (result === null || typeof result !== "object" || !["connected", "failed"].includes(String(result.status)) || result.distro !== distro || (result.username ?? "") !== user || result.reason !== void 0 && ![
				"timeout",
				"unavailable",
				"connection-failed"
			].includes(result.reason)) throw new Error("invalid WSL connection response");
			return result;
		}
		/**
		* Read how this boot's variant generation ended.
		*
		* A host without this case answers `{ok:false, error:'unknown method
		* "variantStatus"'}` — the rejection IS the signal that the roster is the only
		* source available, so callers must treat it as a fallback rather than a fault.
		* @returns the host's outcome record.
		*/
		async function variantStatus(signal) {
			return call("variantStatus", {}, signal);
		}
		//#endregion
		//#region src/client/session-optout.ts
		/**
		* Per-session opt-out from the WSL world.
		*
		* The mode-variant binding in `./index.ts` scans **blank** sessions and recomposes
		* any whose cwd names a registered WSL workspace onto its `wsl-<mode>` variant. That
		* late-input pass is what makes a workspace registered after the page loaded take
		* effect without a reload — and it is also why a session-level "exit WSL mode"
		* cannot be a single `select(standard)`: the next scan would bind the session right
		* back. (Measured on a real instance 2026-10-30: a session that was still blank
		* flipped back to `wsl-standard` once its workspace was re-registered.)
		*
		* So the exit is recorded here, per session id, and the binder skips it. The
		* workspace-level exit is a different thing — it clears the registration, so
		* sessions created afterwards are never candidates in the first place.
		*
		* `sessionStorage` (not `localStorage`): the decision belongs to the tab that made
		* it, and a new tab on the same workspace should get the workspace's own answer.
		* @module dsh-wsl-workspace/client/session-optout
		*/
		const KEY = "dsh-wsl-workspace:session-exits";
		/** Where the list lives when there is no session storage (node, a worker, privacy mode). */
		let memory = null;
		function store() {
			let backing = null;
			try {
				const candidate = typeof window !== "undefined" ? window.sessionStorage : void 0;
				if (candidate !== void 0 && candidate !== null) {
					candidate.getItem(KEY);
					backing = candidate;
				}
			} catch {
				backing = null;
			}
			if (backing === null) return {
				read: () => memory ?? [],
				write: (ids) => {
					memory = ids;
				}
			};
			const site = backing;
			return {
				read: () => {
					try {
						const parsed = JSON.parse(site.getItem(KEY) ?? "[]");
						return Array.isArray(parsed) ? parsed.filter((v) => typeof v === "string") : [];
					} catch {
						return [];
					}
				},
				write: (ids) => {
					try {
						site.setItem(KEY, JSON.stringify(ids));
					} catch {
						memory = ids;
					}
				}
			};
		}
		/** Whether this session was taken out of the WSL world by choice. */
		function hasOptedOut(sessionId) {
			return store().read().includes(sessionId);
		}
		/**
		* Take one session out of the WSL world, so the binder stops recomposing it.
		* @param sessionId - the session the user exited from.
		*/
		function optOutSession(sessionId) {
			const ids = store().read();
			if (ids.includes(sessionId)) return;
			store().write([...ids, sessionId]);
		}
		//#endregion
		//#region src/client/panel-wake.ts
		function wrap(api, key, intercept) {
			const descriptor = Object.getOwnPropertyDescriptor(api, key);
			const read = descriptor?.get;
			if (!read || !descriptor.configurable || descriptor.set) return;
			let attached = true;
			const get = function() {
				const original = read.call(this);
				if (typeof original !== "function") return original;
				const caller = Reflect.get(this, "ctx");
				const owner = caller?.fiber ?? caller ?? this;
				const invoke = (...args) => original.apply(this, args);
				return (...args) => attached ? intercept(invoke, args, owner) : invoke(...args);
			};
			Object.defineProperty(api, key, {
				...descriptor,
				get
			});
			return () => {
				attached = false;
				if (Object.getOwnPropertyDescriptor(api, key)?.get === get) Object.defineProperty(api, key, descriptor);
			};
		}
		function deferredStream(invoke, wait, signal) {
			const closed = new AbortController();
			const lifetime = AbortSignal.any([signal, closed.signal]);
			let inner;
			async function* frames() {
				await wait(lifetime);
				if (lifetime.aborted) return;
				inner = invoke();
				yield* inner;
			}
			return Object.assign(frames(), { dispose() {
				closed.abort();
				inner?.dispose();
			} });
		}
		function panelWake(api, kind, options) {
			const { events } = options;
			let passive = false;
			const waiting = /* @__PURE__ */ new Set();
			const lifetime = new AbortController();
			const wait = (signal) => new Promise((resolve) => {
				if (!passive || signal.aborted) return resolve();
				const done = () => {
					waiting.delete(done);
					signal.removeEventListener("abort", done);
					resolve();
				};
				waiting.add(done);
				signal.addEventListener("abort", done, { once: true });
			});
			const pause = (event) => {
				if (event.type === "visibilitychange" || event.target === events) passive = true;
			};
			const resume = (event) => {
				if (!event.isTrusted) return;
				passive = false;
				for (const done of waiting) done();
			};
			const onSession = (value) => typeof value === "string" && options.session(value);
			const later = async (invoke, args) => {
				const last = args.at(-1);
				const signal = last instanceof AbortSignal ? AbortSignal.any([last, lifetime.signal]) : lifetime.signal;
				await wait(signal);
				signal.throwIfAborted();
				return invoke(...args);
			};
			const pending = /* @__PURE__ */ new WeakMap();
			const enqueue = (owner, invoke, args) => {
				if (args.length !== 1) return later(invoke, args);
				const key = JSON.stringify(args[0]);
				const calls = pending.get(owner) ?? /* @__PURE__ */ new Map();
				const previous = calls.get(key);
				if (previous) return previous;
				const result = later(invoke, args).finally(() => {
					calls.delete(key);
				});
				result.catch(() => {});
				pending.set(owner, calls);
				calls.set(key, result);
				return result;
			};
			const detach = kind === "forge" ? [wrap(api, "follow", (invoke, args) => {
				const [id, signal] = args;
				if (!passive || !onSession(id) || !(signal instanceof AbortSignal)) return invoke(...args);
				return deferredStream(() => invoke(...args), wait, AbortSignal.any([signal, lifetime.signal]));
			}), wrap(api, "revisit", (invoke, args, owner) => passive && onSession(args[0]) ? enqueue(owner, invoke, args) : invoke(...args))] : [wrap(api, "checkResources", (invoke, args, owner) => {
				const resources = args[0]?.resources;
				if (!passive || !Array.isArray(resources) || !resources.some((resource) => resource?.kind === "dir" && typeof resource.path === "string" && options.path(resource.path))) return invoke(...args);
				return enqueue(owner, invoke, args);
			})];
			if (!detach.some(Boolean)) return () => {};
			const inputs = [
				"pointerdown",
				"keydown",
				"click",
				"beforeinput",
				"drop"
			];
			events.addEventListener("focus", pause, true);
			events.addEventListener("visibilitychange", pause, true);
			for (const name of inputs) events.addEventListener(name, resume, true);
			return () => {
				lifetime.abort();
				events.removeEventListener("focus", pause, true);
				events.removeEventListener("visibilitychange", pause, true);
				for (const name of inputs) events.removeEventListener(name, resume, true);
				for (const restore of detach) restore?.();
			};
		}
		//#endregion
		//#region node_modules/fuzzysort/fuzzysort.js
		function single(search, target) {
			if (!search || !target) return null;
			let query = getQuery(search);
			if (!isPrepared(target)) target = getPrepared(target);
			if ((query.bitflags & target._bitflags) !== query.bitflags) return null;
			let result = !query.hasSpace && query.lowerCodes.length === 2 ? algorithm2(query, target) : algorithm(query, target);
			return result && materialize(result);
		}
		function go(search, targets, options) {
			if (targets instanceof SnapshotTargets) return goSnapshot(search, targets, options);
			let key = options?.key;
			let keys = !key && options?.keys;
			let firstTarget = targets[0];
			if (!key && !keys && typeof firstTarget === "object" && firstTarget !== null && !isPrepared(firstTarget)) throw new Error("fuzzysort: key or keys is required when searching object targets");
			if (!search) return all(targets, options);
			let query = getQuery(search);
			if (keys) return goKeys(query, targets, options);
			let searchBitflags = query.bitflags;
			let twoChar = !query.hasSpace && query.lowerCodes.length === 2;
			let threshold = denormalizeScore(options?.threshold ?? .5);
			let limit = getLimit(options);
			let scoreFn = options?.scoreFn;
			let resultCount = 0;
			let limited = 0;
			let getter = key && makeGetter(key);
			for (let i = 0; i < targets.length; i++) {
				let obj = targets[i];
				let target = key ? getter === null ? obj[key] : getter(obj) : obj;
				if (!target) continue;
				if (!isPrepared(target)) target = getPrepared(target);
				if ((searchBitflags & target._bitflags) !== searchBitflags) continue;
				let result = twoChar ? algorithm2(query, target) : algorithm(query, target);
				if (result === null) continue;
				let resultScore = result._score;
				if (scoreFn) {
					result = materialize(result, key ? obj : void 0);
					resultScore = scoreFn(result);
					if (!resultScore) continue;
					result._score = resultScore = denormalizeScore(resultScore);
				}
				if (resultScore < threshold) continue;
				let room = resultCount < limit;
				if (room) resultCount++;
				else {
					limited++;
					if (resultScore <= heap.peek()._score) continue;
				}
				if (!scoreFn) result = materialize(result, key ? obj : void 0);
				room ? heap.add(result) : heap.replaceTop(result);
			}
			return finishResults(resultCount, limited);
		}
		function highlight(result, open = "<b>", close = "</b>", threshold = .5) {
			let callback = typeof open === "function" ? open : null;
			let target = result.target;
			if (result._bestKeyScore !== void 0 && normalizeScore(result._score) < normalizeScore(result._bestKeyScore) * threshold) return callback ? [target] : target;
			let raw = result._indexes;
			let indexes = raw === void 0 ? result.indexes : raw.slice(0, raw.len ?? raw.length).sort((a, b) => a - b);
			if (!indexes.length) return callback ? [target] : target;
			let output = callback ? [] : "";
			let lastIndex = 0;
			let matchI = 0;
			for (let i = 0; i < indexes.length;) {
				let start = indexes[i++];
				let end = start + 1;
				while (indexes[i] === end) {
					i++;
					end++;
				}
				let before = target.slice(lastIndex, start);
				let match = target.slice(start, end);
				if (callback) output.push(before, callback(match, matchI++));
				else output += before + open + match + close;
				lastIndex = end;
			}
			if (callback) output.push(target.slice(lastIndex));
			else output += target.slice(lastIndex);
			return output;
		}
		function score(result) {
			let value = result.score;
			return value === void 0 ? normalizeScore(result._score) : value;
		}
		function remap(mappings) {
			for (let char in mappings) {
				remappings[char] = mappings[char];
				if (char.charCodeAt(0) < 128) customAsciiRemappings = true;
			}
			cleanup();
		}
		function prepare(target) {
			return prepTarget(target);
		}
		function snapshot(targets, options) {
			return new SnapshotTargets(targets, options);
		}
		function cleanup() {
			targetCache.clear();
			searchCache.clear();
			heap.clear();
			simpleMatch = [];
			strictMatch = [];
			seen = [];
			seenAt = [];
			changes = [];
			partials = [];
			spaceScores = [];
			partIndexes = [];
			winnerIndexes = [];
			winnerScores = [];
			winnerKeys = [];
			keyTargets = [];
			keyResults = [];
			candidateBitOffsets = [];
			seenGeneration = 0;
		}
		function goSnapshotValues(search, snapshot, options, singleChar) {
			let targets = snapshot._targets;
			let objects = snapshot._objects;
			let threshold = denormalizeScore(options?.threshold ?? .5);
			let limit = getLimit(options);
			let scoreFn = options?.scoreFn;
			let searchLen = search.lowerCodes.length;
			let shortSearch = !search.hasSpace && searchLen <= 3;
			let twoChar = !search.hasSpace && searchLen === 2;
			let rows = snapshot._candidateRows;
			let rowsLength = snapshot._candidateLength;
			let matchedRows = snapshot._rows;
			let matchedCount = 0;
			let resultCount = 0;
			let limited = 0;
			for (let n = 0; n < rowsLength; n++) {
				let i = rows === null ? n : rows[n];
				let target = targets[i];
				if (target === noTarget || (search.bitflags & target._bitflags) !== search.bitflags) continue;
				let targetShort = shortSearch && target.target.length < 65535;
				let cutoff = !scoreFn && threshold === -INF && resultCount >= limit ? heap.peek()._score : -INF;
				let result;
				if (singleChar && targetShort) result = algorithm1(search, target, snapshot._first, i);
				else if (twoChar && targetShort) {
					let start = snapshot._offsets[i];
					let end = snapshot._offsets[i + 1];
					result = algorithm2(search, target, snapshot._beginnings, start, end, cutoff);
				} else if (twoChar) result = algorithm2(search, target, null, 0, 0, cutoff);
				else if (targetShort) {
					let start = snapshot._offsets[i];
					let end = snapshot._offsets[i + 1];
					result = algorithm(search, target, false, false, false, true, snapshot._beginnings, start, end, cutoff);
				} else result = algorithm(search, target, false, false, false, true, null, 0, 0, cutoff);
				if (result === null) continue;
				matchedRows[matchedCount++] = i;
				if (result === prunedMatch) {
					limited++;
					continue;
				}
				let resultScore = result._score;
				if (scoreFn) {
					result = materialize(result, objects?.[i]);
					resultScore = scoreFn(result);
					if (!resultScore) continue;
					result._score = resultScore = denormalizeScore(resultScore);
				}
				if (resultScore < threshold) continue;
				let room = resultCount < limit;
				if (room) resultCount++;
				else {
					limited++;
					if (resultScore <= heap.peek()._score) continue;
				}
				if (objects && !scoreFn) result = materialize(result, objects[i]);
				room ? heap.add(result) : heap.replaceTop(result);
			}
			snapshot._matchedRowsLen = matchedCount;
			return finishResults(resultCount, limited, !objects && !scoreFn && materialize);
		}
		function goSnapshot(search, snapshot, options) {
			if (options?.key || options?.keys) throw new Error("fuzzysort: key/keys must be provided to snapshot(), not go()");
			snapshot._finish();
			if (!search) return allSnapshot(snapshot, options);
			let query = getQuery(search);
			let backtrack = snapshot._backtrack(query, options);
			if (backtrack) return backtrack;
			snapshot._beginSearch(query);
			try {
				let results;
				if (snapshot._mode < 2) {
					let searchLen = query.lowerCodes.length;
					let code = query.lowerCodes[0];
					results = goSnapshotValues(query, snapshot, options, searchLen === 1 && code >= 97 && code <= 122);
				} else results = goKeys(query, snapshot._objects, options, snapshot);
				snapshot._endSearch(query);
				snapshot._remember(query, results, options);
				return results;
			} catch (error) {
				snapshot._resetSearch();
				throw error;
			}
		}
		function goKeys(query, objects, options, snapshot) {
			let indexed = snapshot !== void 0;
			let keys = indexed ? null : options.keys;
			let getters = indexed ? null : keys.map(makeGetter);
			let targets = indexed ? snapshot._targets : null;
			let keysLength = indexed ? snapshot._keysLength : keys.length;
			let searchBitflags = query.bitflags;
			let hasSpace = query.hasSpace;
			let spaceCount = query.parts.length;
			let threshold = denormalizeScore(options?.threshold ?? .5);
			let limit = getLimit(options);
			let searchLen = query.lowerCodes.length;
			let short = indexed && !hasSpace && searchLen <= 3;
			let twoChar = !hasSpace && searchLen === 2;
			let code = query.lowerCodes[0];
			let singleChar = short && searchLen === 1 && code >= 97 && code <= 122;
			let scoreFn = options?.scoreFn;
			let deferMaterialization = indexed && !scoreFn && (limit !== INF || threshold > -INF);
			let rows = indexed ? snapshot._candidateRows : null;
			let rowsLength = indexed ? snapshot._candidateLength : objects.length;
			let matchedRows = indexed ? snapshot._rows : null;
			let matchedCount = 0;
			let resultCount = 0;
			let limited = 0;
			outer: for (let n = 0; n < rowsLength; n++) {
				let i = rows === null ? n : rows[n];
				let row = i * keysLength;
				if (indexed) {
					if ((searchBitflags & snapshot._bitflags[i]) !== searchBitflags) continue;
				} else {
					let obj = objects[i];
					let keysBitflags = 0;
					for (let k = 0; k < keysLength; k++) {
						let target = getters[k] === null ? obj[keys[k]] : getters[k](obj);
						if (!target) target = noTarget;
						else if (!isPrepared(target)) target = getPrepared(target);
						keyTargets[k] = target;
						keysBitflags |= target._bitflags;
					}
					if ((searchBitflags & keysBitflags) !== searchBitflags) continue;
				}
				if (hasSpace) for (let s = 0; s < spaceCount; s++) {
					spaceScores[s] = winnerScores[s] = -INF;
					winnerKeys[s] = -1;
				}
				for (let k = 0; k < keysLength; k++) {
					let target = indexed ? targets[row + k] : keyTargets[k];
					if (target === noTarget) {
						keyResults[k] = noTarget;
						continue;
					}
					if (hasSpace && indexed) {
						let possible = false;
						for (let s = 0; s < spaceCount; s++) {
							let partBitflags = query.parts[s].bitflags;
							if ((partBitflags & target._bitflags) === partBitflags) {
								possible = true;
								break;
							}
						}
						if (!possible) {
							keyResults[k] = noTarget;
							continue;
						}
					} else if (!hasSpace && (searchBitflags & target._bitflags) !== searchBitflags) {
						keyResults[k] = noTarget;
						continue;
					}
					let match;
					if (indexed) {
						let valueRow = row + k;
						let targetShort = short && target.target.length < 65535;
						if (singleChar && targetShort) match = algorithm1(query, target, snapshot._first, valueRow);
						else if (twoChar && targetShort) {
							let start = snapshot._offsets[valueRow];
							let end = snapshot._offsets[valueRow + 1];
							match = algorithm2(query, target, snapshot._beginnings, start, end);
						} else if (twoChar) match = algorithm2(query, target);
						else if (targetShort) {
							let start = snapshot._offsets[valueRow];
							let end = snapshot._offsets[valueRow + 1];
							match = algorithm(query, target, false, false, false, true, snapshot._beginnings, start, end);
						} else match = algorithm(query, target, false, hasSpace);
					} else match = twoChar ? algorithm2(query, target) : algorithm(query, target, false, hasSpace);
					if (match === null) {
						keyResults[k] = noTarget;
						continue;
					}
					keyResults[k] = deferMaterialization ? match : materialize(match);
					if (hasSpace) {
						mergePartScores(spaceCount);
						for (let s = 0; s < spaceCount; s++) {
							let partScore = partials[s];
							if (partScore <= winnerScores[s]) continue;
							winnerScores[s] = partScore;
							winnerKeys[s] = k;
							let source = partIndexes[s];
							let winner = winnerIndexes[s] ||= [];
							winner.length = source.length;
							for (let j = 0; j < source.length; j++) winner[j] = source[j];
						}
					}
				}
				if (hasSpace) {
					for (let s = 0; s < spaceCount; s++) if (winnerKeys[s] !== -1) appendIndexes(keyResults[winnerKeys[s]]._indexes, winnerIndexes[s]);
				}
				let resultScore;
				if (hasSpace) {
					resultScore = 0;
					for (let s = 0; s < spaceCount; s++) {
						let partScore = spaceScores[s];
						if (partScore === -INF) continue outer;
						resultScore += partScore;
					}
				} else {
					resultScore = mergeScores(keyResults, keysLength);
					if (resultScore === -INF) continue;
				}
				if (indexed) matchedRows[matchedCount++] = i;
				let result = deferMaterialization ? null : captureKeysResult(keyResults, keysLength, objects[i], resultScore, hasSpace);
				if (scoreFn) {
					resultScore = scoreFn(result);
					if (!resultScore) continue;
					result._score = resultScore = denormalizeScore(resultScore);
				}
				if (resultScore < threshold) continue;
				let room = resultCount < limit;
				if (room) resultCount++;
				else {
					limited++;
					if (resultScore <= heap.peek()._score) continue;
				}
				if (result === null) result = captureKeysResult(keyResults, keysLength, objects[i], resultScore, hasSpace);
				room ? heap.add(result) : heap.replaceTop(result);
			}
			if (indexed) snapshot._matchedRowsLen = matchedCount;
			return finishResults(resultCount, limited, deferMaterialization && materializeKeys);
		}
		function allSnapshot(snapshot, options) {
			let results = [];
			let targets = snapshot._targets;
			let objects = snapshot._objects;
			let keysLength = snapshot._keysLength;
			let total = keysLength === void 0 ? targets.length : objects.length;
			results.total = total;
			let limit = getLimit(options);
			for (let i = 0, length = Math.min(total, limit); i < length; i++) {
				if (keysLength === void 0) {
					results.push(newResult(targets[i].target, -INF, objects?.[i]));
					continue;
				}
				let row = i * keysLength;
				for (let k = 0; k < keysLength; k++) {
					let target = targets[row + k];
					keyResults[k] = target === noTarget ? noTarget : newResult(target.target, -INF);
				}
				results.push(captureKeysResult(keyResults, keysLength, objects[i], -INF));
			}
			return results;
		}
		function all(targets, options) {
			let results = [];
			results.total = targets.length;
			let limit = getLimit(options);
			let key = options?.key;
			let keys = !key && options?.keys;
			if (keys) {
				let getters = keys.map(makeGetter);
				for (let obj of targets) {
					for (let k = keys.length - 1; k >= 0; k--) {
						let target = getters[k] === null ? obj[keys[k]] : getters[k](obj);
						if (!target) keyResults[k] = noTarget;
						else {
							if (!isPrepared(target)) target = getPrepared(target);
							target._score = -INF;
							target._indexes.len = 0;
							keyResults[k] = target;
						}
					}
					results.push(captureKeysResult(keyResults, keys.length, obj, -INF));
					if (results.length >= limit) break;
				}
				return results;
			}
			let getter = key && makeGetter(key);
			for (let obj of targets) {
				let target = key ? getter === null ? obj[key] : getter(obj) : obj;
				if (target == null) continue;
				if (!isPrepared(target)) target = getPrepared(target);
				if (key) target = newResult(target.target, -INF, obj);
				else {
					target._score = -INF;
					target._indexes.len = 0;
				}
				results.push(target);
				if (results.length >= limit) break;
			}
			return results;
		}
		function finishResults(length, limited, transform) {
			if (!length) return noResults;
			let results = new Array(length);
			for (let i = length - 1; i >= 0; i--) {
				let result = heap.poll();
				if (transform) result = transform(result);
				if (result instanceof KeysResult && !result._partWinners) markBestKeyScore(result);
				results[i] = result;
			}
			results.total = length + limited;
			return results;
		}
		function materializeKeys(result) {
			for (let k = 0; k < result.length; k++) if (result[k] !== noTarget) result[k] = materialize(result[k]);
			return result;
		}
		function algorithm1(search, target, firstTable, row) {
			let matchI = target._targetLower.indexOf(search._lower);
			if (matchI === -1) return null;
			let beginning = firstTable[row * 26 + search.lowerCodes[0] - 97];
			let strict = beginning !== 0;
			if (strict) matchI = beginning - 1;
			let score = matchI === 0 ? 0 : -matchI * matchI * .2;
			if (!strict) score *= 1e3;
			else if (target._beginningsLen > 24) score *= (target._beginningsLen - 24) * 10;
			target._score = score - target._targetLowerCodes.length + 1;
			target._indexes[0] = matchI;
			target._indexes.len = 1;
			return target;
		}
		function algorithm2(search, target, beginnings = null, start = 0, end = 0, cutoff = -INF) {
			let targetCodes = target._targetLowerCodes;
			let targetLen = targetCodes.length;
			let firstCode = search.lowerCodes[0];
			let secondCode = search.lowerCodes[1];
			let first = 0;
			while (targetCodes[first] !== firstCode) if (++first >= targetLen) return null;
			let second = first + 1;
			while (targetCodes[second] !== secondCode) if (++second >= targetLen) return null;
			if (cutoff !== -INF && scoreCeiling(2, targetLen) <= cutoff) return prunedMatch;
			if (beginnings === null) {
				beginnings = target._beginnings;
				if (beginnings === null) target._beginnings = beginnings = makeBeginnings(target);
				end = beginnings.length;
			}
			let substringI = target._targetLower.indexOf(search._lower, first);
			let substring = substringI !== -1;
			let low = lowerBound(beginnings, start, end, substringI);
			let substringStart = substring && low < end && beginnings[low] === substringI;
			let strict = substringStart && substringI === first;
			if (!strict) {
				let firstBeginning = start;
				while (firstBeginning < end && beginnings[firstBeginning] < first) firstBeginning++;
				for (let backtracks = 0; firstBeginning < end;) {
					let strictFirst = beginnings[firstBeginning];
					if (targetCodes[strictFirst] !== firstCode) {
						firstBeginning++;
						continue;
					}
					let consecutive = strictFirst + 1;
					if (targetCodes[consecutive] === secondCode) {
						first = strictFirst;
						second = consecutive;
						strict = true;
						break;
					}
					let secondBeginning = firstBeginning + 1;
					while (secondBeginning < end && beginnings[secondBeginning] <= consecutive) secondBeginning++;
					while (secondBeginning < end && targetCodes[beginnings[secondBeginning]] !== secondCode) secondBeginning++;
					if (secondBeginning < end) {
						first = strictFirst;
						second = beginnings[secondBeginning];
						strict = true;
						break;
					}
					if (++backtracks > 200) break;
					firstBeginning++;
				}
			}
			if (substring && !substringStart) {
				while (low < end && beginnings[low] <= substringI) low++;
				for (; low < end; low++) {
					let index = beginnings[low];
					if (targetCodes[index] === firstCode && targetCodes[index + 1] === secondCode) {
						substringI = index;
						substringStart = true;
						break;
					}
				}
			}
			if (substring && (!strict || substringStart)) {
				first = substringI;
				second = substringI + 1;
			}
			let resultScore = second - first === 1 ? 0 : first - second * 2 - 11;
			if (first) resultScore -= first * first * .2;
			if (!strict) resultScore *= 1e3;
			else if (end - start > 24) resultScore *= (end - start - 24) * 10;
			let lengthPenalty = (targetLen - 2) / 2;
			resultScore -= lengthPenalty;
			if (substring) resultScore /= 5;
			if (substringStart) resultScore /= 5;
			resultScore -= lengthPenalty;
			target._score = substring && second === first + 1 && (second + 1 === targetLen || isBeginning(beginnings, start, end, second + 1)) ? resultScore + Math.min(4, -resultScore / 2) : resultScore;
			target._indexes[0] = first;
			target._indexes[1] = second;
			target._indexes.len = 2;
			return target;
		}
		function algorithm(search, target, spaces = false, partial = false, changed = false, singleMatch = true, beginnings = null, start = 0, end = 0, cutoff = -INF) {
			if (!spaces && search.hasSpace) return algorithmSpaces(search, target, partial);
			let searchCodes = search.lowerCodes;
			let targetCodes = target._targetLowerCodes;
			let searchLen = searchCodes.length;
			let targetLen = targetCodes.length;
			let searchCode = searchCodes[0];
			let searchI = 0;
			let targetI = 0;
			for (;;) {
				if (searchCode === targetCodes[targetI]) {
					simpleMatch[searchI] = targetI;
					if (++searchI === searchLen) break;
					searchCode = searchCodes[searchI];
				}
				if (++targetI >= targetLen) return null;
			}
			if (cutoff !== -INF && searchLen > 1 && scoreCeiling(searchLen, targetLen) <= cutoff) return prunedMatch;
			if (searchLen === 1 && !changed && singleMatch) {
				let matchI;
				let strict;
				if (target._singleMatchCode === searchCode) {
					matchI = target._singleMatchIndex;
					strict = target._singleMatchStrict;
				} else if (target._nextBeginningIndexes !== null) {
					let next = target._nextBeginningIndexes;
					targetI = simpleMatch[0] === 0 ? 0 : next[simpleMatch[0] - 1];
					while (targetI < targetLen && searchCode !== targetCodes[targetI]) targetI = next[targetI];
					strict = targetI < targetLen;
					matchI = strict ? targetI : simpleMatch[0];
				} else {
					prepareSingleMatch(target, searchCode, simpleMatch[0]);
					matchI = target._singleMatchIndex;
					strict = target._singleMatchStrict;
				}
				let resultScore = matchI === 0 ? 0 : -matchI * matchI * .2;
				if (!strict) resultScore *= 1e3;
				else if (target._beginningsLen > 24) resultScore *= (target._beginningsLen - 24) * 10;
				target._score = resultScore - (targetLen - 1);
				target._indexes[0] = matchI;
				target._indexes.len = 1;
				return target;
			}
			searchI = 0;
			let strict = false;
			let strictLen = 0;
			let next = target._nextBeginningIndexes;
			if (beginnings === null && next === null) next = target._nextBeginningIndexes = makeNextBeginnings(target);
			let beginningLen = beginnings === null ? changed ? 0 : target._beginningsLen : end - start;
			if (!beginningLen) {
				beginningLen = 1;
				for (let i = next[0]; i < targetLen; i = next[i]) beginningLen++;
				if (!changed) target._beginningsLen = beginningLen;
			}
			let substringI = searchLen <= 1 ? -1 : target._targetLower.indexOf(search._lower, simpleMatch[0]);
			let isSubstring = substringI !== -1;
			let substringStart = isSubstring && (substringI === 0 || (beginnings ? isBeginning(beginnings, start, end, substringI) : next[substringI - 1] === substringI));
			if (substringStart && substringI === simpleMatch[0]) strict = true;
			else {
				targetI = simpleMatch[0] === 0 ? 0 : beginnings ? nextBeginning(beginnings, start, end, simpleMatch[0] - 1, targetLen) : next[simpleMatch[0] - 1];
				let backtracks = 0;
				if (targetI !== targetLen) for (;;) if (targetI >= targetLen) {
					if (searchI <= 0 || ++backtracks > 200) break;
					searchI--;
					let previous = strictMatch[--strictLen];
					targetI = beginnings ? nextBeginning(beginnings, start, end, previous, targetLen) : next[previous];
				} else if (searchCodes[searchI] === targetCodes[targetI]) {
					strictMatch[strictLen++] = targetI;
					if (++searchI === searchLen) {
						strict = true;
						break;
					}
					targetI++;
				} else targetI = beginnings ? nextBeginning(beginnings, start, end, targetI, targetLen) : next[targetI];
			}
			if (isSubstring && !substringStart) {
				if (beginnings) for (let b = start; b < end; b++) {
					let i = beginnings[b];
					if (i <= substringI) continue;
					let s = 0;
					for (; s < searchLen && searchCodes[s] === targetCodes[i + s]; s++);
					if (s === searchLen) {
						substringI = i;
						substringStart = true;
						break;
					}
				}
				else for (let i = 0; i < next.length; i = next[i]) {
					if (i <= substringI) continue;
					let s = 0;
					for (; s < searchLen && searchCodes[s] === targetCodes[i + s]; s++);
					if (s === searchLen) {
						substringI = i;
						substringStart = true;
						break;
					}
				}
			}
			let matches;
			if (!strict) {
				if (isSubstring) for (let i = 0; i < searchLen; i++) simpleMatch[i] = substringI + i;
				matches = simpleMatch;
			} else if (substringStart) {
				for (let i = 0; i < searchLen; i++) simpleMatch[i] = substringI + i;
				matches = simpleMatch;
			} else matches = strictMatch;
			let matchEnd = matches[searchLen - 1] + 1;
			let substringEnd = isSubstring && matchEnd - matches[0] === searchLen && (matchEnd === targetLen || (beginnings ? isBeginning(beginnings, start, end, matchEnd) : next[matchEnd - 1] === matchEnd));
			target._score = calculateScore(matches, searchLen, targetLen, strict, beginningLen, isSubstring, substringStart, substringEnd);
			for (let i = 0; i < searchLen; i++) target._indexes[i] = matches[i];
			target._indexes.len = searchLen;
			return target;
		}
		function mergePartScores(length) {
			for (let i = 0; i < length; i++) {
				let partial = partials[i];
				let best = spaceScores[i];
				if (partial > -1e3 && best > -INF) best = Math.max(best, (best + partial) / 4);
				spaceScores[i] = Math.max(best, partial);
			}
		}
		function appendIndexes(indexes, additions) {
			let length = indexes.len;
			outer: for (let i = 0; i < additions.length; i++) {
				let index = additions[i];
				for (let j = 0; j < length; j++) if (indexes[j] === index) continue outer;
				indexes[length++] = index;
			}
			indexes.len = length;
		}
		function mergeScores(results, length) {
			let total = -INF;
			for (let i = 0; i < length; i++) {
				let score = results[i]._score;
				if (score > -1e3 && total > -INF) total = Math.max(total, (total + score) / 4);
				if (score > total) total = score;
			}
			return total;
		}
		function calculateScore(matches, searchLen, targetLen, strict, beginningLen, substring, substringStart, substringEnd) {
			let score = 0;
			let groups = 0;
			for (let i = 1; i < searchLen; i++) if (matches[i] - matches[i - 1] !== 1) {
				score -= matches[i];
				groups++;
			}
			let unmatchedDistance = matches[searchLen - 1] - matches[0] - (searchLen - 1);
			score -= (12 + unmatchedDistance) * groups;
			if (matches[0] !== 0) score -= matches[0] * matches[0] * .2;
			if (!strict) score *= 1e3;
			else if (beginningLen > 24) score *= (beginningLen - 24) * 10;
			let lengthPenalty = (targetLen - searchLen) / 2;
			score -= lengthPenalty;
			let substringBonus = 1 + searchLen * searchLen;
			if (substring) score /= substringBonus;
			if (substringStart) score /= substringBonus;
			score -= lengthPenalty;
			return substringEnd ? score + Math.min(4, -score / 2) : score;
		}
		function algorithmSpaces(search, target, partial) {
			let seenLen = 0;
			let generation = ++seenGeneration;
			let score = 0;
			let result = null;
			let previousFirst = 0;
			let searches = search.parts;
			let changesLen = 0;
			let matched = false;
			for (let i = 0; i < searches.length; i++) {
				partials[i] = -INF;
				if (partial) (partIndexes[i] ||= []).length = 0;
				result = algorithm(searches[i], target, false, false, changesLen !== 0, false);
				if (result === null) {
					if (partial) continue;
					resetBeginnings(target, changesLen);
					return null;
				}
				matched = true;
				if (i < searches.length - 1) {
					let indexes = result._indexes;
					let consecutive = true;
					for (let j = 0; j < indexes.len - 1; j++) if (indexes[j + 1] - indexes[j] !== 1) {
						consecutive = false;
						break;
					}
					if (consecutive) {
						let beginning = indexes[indexes.len - 1] + 1;
						let previous = target._nextBeginningIndexes[beginning - 1];
						for (let j = beginning - 1; j >= 0 && target._nextBeginningIndexes[j] === previous; j--) {
							target._nextBeginningIndexes[j] = beginning;
							changes[changesLen * 2] = j;
							changes[changesLen * 2 + 1] = previous;
							changesLen++;
						}
					}
				}
				if (partial) {
					let indexes = partIndexes[i];
					indexes.length = result._indexes.len;
					for (let j = 0; j < indexes.length; j++) indexes[j] = result._indexes[j];
				}
				let partScore = result._score / searches.length;
				score += partScore;
				partials[i] = partScore;
				if (result._indexes[0] < previousFirst) score -= (previousFirst - result._indexes[0]) * 2;
				previousFirst = result._indexes[0];
				if (!partial) for (let j = 0; j < result._indexes.len; j++) {
					let index = result._indexes[j];
					if (seenAt[index] === generation) continue;
					seenAt[index] = generation;
					seen[seenLen++] = index;
				}
			}
			if (partial && !matched) return null;
			resetBeginnings(target, changesLen);
			if (target._bitflags & SPACE_BIT) {
				let spacedResult = algorithm(search, target, true);
				if (spacedResult !== null && spacedResult._score > score) {
					if (partial) {
						let searchFrom = 0;
						for (let i = 0; i < searches.length; i++) {
							partials[i] = spacedResult._score / searches.length;
							let part = searches[i]._lower;
							let searchI = search._lower.indexOf(part, searchFrom);
							let indexes = partIndexes[i];
							indexes.length = part.length;
							for (let j = 0; j < part.length; j++) indexes[j] = spacedResult._indexes[searchI + j];
							searchFrom = searchI + part.length;
						}
						if (spacedResult._score < GOOD_PART_SCORE) spacedResult._indexes.len = 0;
					}
					return spacedResult;
				}
			}
			if (partial) {
				result = target;
				let targetLower = target._targetLower;
				for (let i = 1; i < searches.length; i++) {
					let previous = partIndexes[i - 1];
					if (!previous.length || !partIndexes[i].length) continue;
					let previousEnd = previous[previous.length - 1] + 1;
					let at = previousEnd;
					let code;
					while ((code = targetLower.charCodeAt(at)) === 32 || code >= 9 && code <= 13) at++;
					let part = searches[i]._lower;
					if (!targetLower.startsWith(part, at)) continue;
					for (let j = previousEnd; j < at; j++) previous.push(j);
					let indexes = partIndexes[i];
					indexes.length = part.length;
					for (let j = 0; j < part.length; j++) indexes[j] = at + j;
				}
				result._indexes.len = 0;
				for (let i = 0; i < searches.length; i++) if (partials[i] * searches.length >= GOOD_PART_SCORE) appendIndexes(result._indexes, partIndexes[i]);
			} else {
				for (let i = 0; i < seenLen; i++) result._indexes[i] = seen[i];
				result._indexes.len = seenLen;
			}
			result._score = score;
			return result;
		}
		function resetBeginnings(target, changesLen) {
			for (let i = changesLen - 1; i >= 0; i--) target._nextBeginningIndexes[changes[i * 2]] = changes[i * 2 + 1];
		}
		var SnapshotTargets = class {
			constructor(targets, options) {
				this._mode = options?.keys ? 2 : options?.key ? 1 : 0;
				this._keys = this._mode === 2 ? options.keys.slice() : [options?.key];
				this._input = targets.slice();
				this._index = 0;
				this._done = false;
				this._error = null;
				this._scheduled = null;
				if (targets.length === 0) this._finish();
				else this._schedule();
			}
			_schedule() {
				if (this._scheduled !== null) return;
				this._scheduled = scheduleTask((deadline) => {
					this._scheduled = null;
					this._run(deadline);
				});
			}
			_cancel() {
				if (this._scheduled !== null) this._scheduled();
				this._scheduled = null;
			}
			_initialize() {
				if (this._targets) return;
				let keysLength = this._mode === 2 ? this._keys.length : 1;
				let valueCount = this._input.length * keysLength;
				let rowCount = this._input.length;
				this._targets = new Array(valueCount);
				this._first = new Uint16Array(valueCount * 26);
				this._offsets = new Uint32Array(valueCount + 1);
				this._buildingBeginnings = [];
				this._rowCount = rowCount;
				this._rowWords = rowCount + 31 >> 5;
				this._rowBits = new Uint32Array(this._rowWords * 32);
				this._rows = new Uint32Array(rowCount);
				this._lastRowsLen = 0;
				this._matchedRowsLen = 0;
				this._lastQuery = null;
				this._candidateRows = null;
				this._candidateLength = rowCount;
				this._history = [];
				if (this._mode) {
					this._objects = this._input;
					this._getters = this._keys.map(makeGetter);
				}
				if (this._mode === 2) {
					this._keysLength = keysLength;
					this._bitflags = new Int32Array(rowCount);
				}
			}
			_run(deadline) {
				if (this._done || this._error) return;
				let end = Date.now() + 4;
				let hasTime = () => deadline && !deadline.didTimeout ? deadline.timeRemaining() > 1 : Date.now() < end;
				try {
					this._initialize();
					do
						this._prepareOne();
					while (this._index < this._input.length && hasTime());
					if (this._index === this._input.length) this._complete();
					else this._schedule();
				} catch (error) {
					this._error = error;
					this._done = true;
				}
			}
			_indexRow(row, bitflags) {
				let flags = bitflags >>> 0;
				let word = row >> 5;
				let mask = 1 << (row & 31);
				let words = this._rowWords;
				let bits = this._rowBits;
				while (flags) {
					let lowest = flags & -flags;
					let bit = 31 - Math.clz32(lowest);
					bits[bit * words + word] |= mask;
					flags = (flags & flags - 1) >>> 0;
				}
			}
			_prepareOne() {
				let i = this._index++;
				let mode = this._mode;
				let obj = this._input[i];
				let keysLength = mode === 2 ? this._keysLength : 1;
				let bitflags = 0;
				for (let k = 0; k < keysLength; k++) {
					let value = mode === 0 ? obj : this._getters[k] === null ? obj[this._keys[k]] : this._getters[k](obj);
					let row = mode === 2 ? i * keysLength + k : i;
					let prepared = this._targets[row] = value ? prepTarget(value) : noTarget;
					if (prepared !== noTarget) indexBeginnings(prepared, this._first, row, this._buildingBeginnings);
					this._offsets[row + 1] = this._buildingBeginnings.length;
					bitflags |= prepared._bitflags;
				}
				if (mode === 2) this._bitflags[i] = bitflags;
				this._indexRow(i, bitflags);
			}
			_complete() {
				this._beginnings = Uint16Array.from(this._buildingBeginnings);
				this._buildingBeginnings = this._input = this._getters = this._keys = null;
				this._done = true;
			}
			_bitOffsets(bitflags) {
				let offsetsLen = 0;
				let words = this._rowWords;
				for (let bit = 0; bit < 32; bit++) if (bitflags & 1 << bit) candidateBitOffsets[offsetsLen++] = bit * words;
				return offsetsLen;
			}
			_matchRows(bitflags, fill = false, stop = INF) {
				let offsetsLen = this._bitOffsets(bitflags);
				if (!offsetsLen) {
					if (fill) {
						this._candidateRows = null;
						this._candidateLength = this._rowCount;
					}
					return this._rowCount;
				}
				let bits = this._rowBits;
				let words = this._rowWords;
				let rowsLen = 0;
				for (let word = 0; word < words; word++) {
					let matches = bits[candidateBitOffsets[0] + word];
					for (let i = 1; i < offsetsLen && matches; i++) matches &= bits[candidateBitOffsets[i] + word];
					if (!fill) {
						rowsLen += bitCount(matches);
						if (rowsLen >= stop) return rowsLen;
						continue;
					}
					while (matches) {
						let lowest = matches & -matches;
						this._rows[rowsLen++] = (word << 5) + 31 - Math.clz32(lowest);
						matches = (matches & matches - 1) >>> 0;
					}
				}
				if (fill) {
					this._candidateRows = this._rows;
					this._candidateLength = rowsLen;
				}
				return rowsLen;
			}
			_beginSearch(query) {
				this._matchedRowsLen = 0;
				let previousQuery = this._lastQuery;
				let previousLength = this._lastRowsLen;
				this._lastQuery = null;
				let bitflags = query.bitflags >>> 0;
				if (previousQuery !== null && query._lower.startsWith(previousQuery)) {
					if (previousLength <= this._matchRows(bitflags, false, previousLength)) {
						this._candidateRows = this._rows;
						this._candidateLength = previousLength;
						return;
					}
				}
				this._matchRows(bitflags, true);
			}
			_endSearch(query) {
				this._lastRowsLen = this._matchedRowsLen;
				this._matchedRowsLen = 0;
				this._lastQuery = query._lower || null;
				this._candidateRows = null;
				this._candidateLength = 0;
			}
			_backtrack(query, options) {
				let history = this._history;
				if (history.length < 2 || options?.scoreFn || options?.threshold !== void 0) return null;
				let limit = getLimit(options);
				if (limit === INF) return null;
				let current = history[history.length - 1];
				let value = query._lower;
				if (current.query === value && current.limit === limit && current.results) return copyResults(current.results);
				if (value.length >= current.query.length || !current.query.startsWith(value)) return null;
				let i = history.length - 2;
				while (i >= 0 && history[i].query.length > value.length) i--;
				let entry = history[i];
				if (!entry || entry.query !== value || entry.limit !== limit) return null;
				history.length = i + 1;
				if (!entry.results) return null;
				this._resetSearch();
				return copyResults(entry.results);
			}
			_remember(query, results, options) {
				let history = this._history;
				let limit = getLimit(options);
				if (options?.scoreFn || options?.threshold !== void 0 || limit === INF || results.length > 256) {
					history.length = 0;
					return;
				}
				let value = query._lower;
				let last = history[history.length - 1];
				if (last && !value.startsWith(last.query)) history.length = 0;
				else if (last?.query === value && last.limit === limit) history.pop();
				history.push({
					query: value,
					limit,
					results: value.length <= 32 ? copyResults(results) : null
				});
			}
			_resetSearch() {
				this._lastQuery = null;
				this._lastRowsLen = this._matchedRowsLen = this._candidateLength = 0;
				this._candidateRows = null;
			}
			_finish() {
				if (this._error) throw this._error;
				if (this._done) return;
				this._cancel();
				try {
					this._initialize();
					while (this._index < this._input.length) this._prepareOne();
					this._complete();
				} catch (error) {
					this._error = error;
					this._done = true;
					throw error;
				}
			}
		};
		function copyResult(result) {
			if (result === noTarget) return noTarget;
			if (result instanceof KeysResult) {
				let copy = result.map(copyResult);
				copy.obj = result.obj;
				copy._score = result._score;
				if (result._partWinners) copy._partWinners = true;
				return copy;
			}
			let copy = materialize(result, result.obj);
			if (result._bestKeyScore !== void 0) copy._bestKeyScore = result._bestKeyScore;
			let indexes = result._indexes;
			copy._indexes = indexes.slice(0, indexes.len ?? indexes.length);
			copy._indexes.len = copy._indexes.length;
			return copy;
		}
		function copyResults(results) {
			let copies = results.map(copyResult);
			copies.total = results.total;
			return copies;
		}
		function prepTarget(target) {
			if (isPrepared(target)) target = target.target;
			else if (typeof target === "number") target = "" + target;
			else if (typeof target !== "string") target = "";
			let info = lowerInfo(target);
			return newResult(target, -INF, null, info._lower, info.lowerCodes, info.bitflags);
		}
		function prepQuery(search) {
			if (typeof search === "number") search = "" + search;
			else if (typeof search !== "string") search = "";
			search = remapChars(search).trim();
			let info = lowerInfoRemapped(search);
			info.bitflags &= ~SPACE_BIT;
			info.parts = info.hasSpace ? [...new Set(info._lower.split(/\s+/))].map(prepQuery) : [];
			return info;
		}
		function getPrepared(target) {
			if (target.length > 999) return prepTarget(target);
			let prepared = targetCache.get(target);
			if (prepared === void 0) targetCache.set(target, prepared = prepTarget(target));
			return prepared;
		}
		function getQuery(search) {
			if (search.length > 999) return prepQuery(search);
			let prepared = searchCache.get(search);
			if (prepared === void 0) {
				if (searchCache.size >= 512) searchCache.clear();
				searchCache.set(search, prepared = prepQuery(search));
			}
			return prepared;
		}
		function scanBeginnings(prepared, visit) {
			let target = remapChars(prepared.target);
			let wasUpper = false;
			let wasAlnum = false;
			let count = 0;
			for (let i = 0; i < target.length; i++) {
				let code = target.charCodeAt(i);
				let upper = code >= 65 && code <= 90;
				let alnum = upper || code >= 97 && code <= 122 || code >= 48 && code <= 57;
				let beginning = upper && !wasUpper || !wasAlnum || !alnum;
				wasUpper = upper;
				wasAlnum = alnum;
				if (beginning) {
					count++;
					visit(i);
				}
			}
			prepared._beginningsLen = count;
		}
		function indexBeginnings(prepared, firstTable, row, packed) {
			if (prepared.target.length >= 65535) return;
			let target = remapChars(prepared.target);
			let lowerCodes = prepared._targetLowerCodes;
			let offset = row * 26;
			let wasUpper = false;
			let wasAlnum = false;
			let count = 0;
			for (let i = 0; i < target.length; i++) {
				let code = target.charCodeAt(i);
				let upper = code >= 65 && code <= 90;
				let alnum = upper || code >= 97 && code <= 122 || code >= 48 && code <= 57;
				let beginning = upper && !wasUpper || !wasAlnum || !alnum;
				wasUpper = upper;
				wasAlnum = alnum;
				if (!beginning) continue;
				count++;
				packed.push(i);
				code = lowerCodes[i];
				if (code >= 97 && code <= 122) {
					let slot = offset + code - 97;
					if (firstTable[slot] === 0) firstTable[slot] = i + 1;
				}
			}
			prepared._beginningsLen = count;
		}
		function prepareSingleMatch(prepared, searchCode, fallbackIndex) {
			let matchI = fallbackIndex;
			let strict = false;
			scanBeginnings(prepared, (i) => {
				if (!strict && searchCode === prepared._targetLowerCodes[i]) {
					matchI = i;
					strict = true;
				}
			});
			prepared._singleMatchCode = searchCode;
			prepared._singleMatchIndex = matchI;
			prepared._singleMatchStrict = strict;
		}
		function makeBeginnings(prepared) {
			let beginnings = [];
			scanBeginnings(prepared, (i) => beginnings.push(i));
			return beginnings;
		}
		function makeNextBeginnings(prepared) {
			let next = [];
			let fill = 0;
			scanBeginnings(prepared, (i) => {
				for (; fill < i; fill++) next[fill] = i;
			});
			for (; fill < prepared.target.length; fill++) next[fill] = prepared.target.length;
			return next;
		}
		function remapCharacter(char) {
			let remapped = remappings[char];
			if (remapped !== void 0) return remapped;
			if (char.charCodeAt(0) < 128) return char;
			remapped = char.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
			return remapped.length === 1 ? remapped : char;
		}
		function remapChars(value) {
			if (customAsciiRemappings) return value.replace(/[\s\S]/g, remapCharacter);
			return /[^\x00-\x7F]|[\\"`]/.test(value) ? value.replace(/[^\x00-\x7F]|[\\"`]/g, remapCharacter) : value;
		}
		function lowerInfo(value) {
			return lowerInfoRemapped(remapChars(value));
		}
		function lowerInfoRemapped(value) {
			let lower = value.toLowerCase();
			let lowerCodes = [];
			let bitflags = 0;
			let hasSpace = false;
			for (let i = 0; i < lower.length; i++) {
				let code = lowerCodes[i] = lower.charCodeAt(i);
				if (code === 32) {
					hasSpace = true;
					bitflags |= SPACE_BIT;
					continue;
				}
				let bit = code >= 97 && code <= 122 ? code - 97 : code >= 48 && code <= 57 ? 26 : code <= 127 ? 30 : 31;
				bitflags |= 1 << bit;
			}
			return {
				lowerCodes,
				bitflags,
				hasSpace,
				_lower: lower
			};
		}
		var Result = class {
			get ["indexes"]() {
				return this._indexes.slice(0, this._indexes.len).sort((a, b) => a - b);
			}
			set ["indexes"](value) {
				this._indexes = value;
			}
			["highlight"](open, close, threshold) {
				return highlight(this, open, close, threshold);
			}
			get ["score"]() {
				return normalizeScore(this._score);
			}
		};
		var KeysResult = class extends Array {
			get ["score"]() {
				return normalizeScore(this._score);
			}
		};
		function newResult(target, score = -INF, obj = null, lower = "", lowerCodes = null, bitflags = 0) {
			let result = new Result();
			result.target = target;
			result.obj = obj;
			result._score = score;
			result._indexes = [];
			result._targetLower = lower;
			result._targetLowerCodes = lowerCodes;
			result._nextBeginningIndexes = null;
			result._beginnings = null;
			result._beginningsLen = 0;
			result._singleMatchCode = result._singleMatchIndex = -1;
			result._singleMatchStrict = false;
			result._bitflags = bitflags;
			return result;
		}
		function materialize(prepared, obj = null) {
			let result = new Result();
			result.target = prepared.target;
			result.obj = obj;
			result._score = prepared._score;
			result._indexes = prepared._indexes;
			return result;
		}
		function markBestKeyScore(result) {
			let best = -INF;
			for (let i = 0; i < result.length; i++) if (result[i] !== noTarget && result[i]._score > best) best = result[i]._score;
			for (let i = 0; i < result.length; i++) if (result[i] !== noTarget) result[i]._bestKeyScore = best;
			return result;
		}
		function captureKeysResult(matches, keysLength, obj, score, partWinners = false) {
			let result = new KeysResult(keysLength);
			for (let k = 0; k < keysLength; k++) result[k] = matches[k];
			result.obj = obj;
			result._score = score;
			if (partWinners) result._partWinners = true;
			return result;
		}
		let normalizeScore = (value) => value === -INF ? 0 : value > 1 ? value : Math.E ** (((-value + 1) ** .04307 - 1) * -2);
		let denormalizeScore = (value) => value === 0 ? -INF : value > 1 ? value : 1 - Math.pow(Math.log(value) / -2 + 1, 1 / .04307);
		let GOOD_PART_SCORE = denormalizeScore(.5);
		let isPrepared = (value) => typeof value === "object" && typeof value?._bitflags === "number";
		function makeGetter(key) {
			if (typeof key === "function") return key;
			let path = Array.isArray(key) ? key : typeof key === "string" && key.includes(".") ? key.split(".") : null;
			if (path === null) return null;
			return (obj) => {
				if (path !== key) {
					let direct = obj[key];
					if (direct !== void 0) return direct;
				}
				for (let i = 0; obj && i < path.length; i++) obj = obj[path[i]];
				return obj;
			};
		}
		function scoreCeiling(searchLen, targetLen) {
			let lengthPenalty = (targetLen - searchLen) / 2;
			let bonus = 1 + searchLen * searchLen;
			let score = -lengthPenalty - lengthPenalty / (bonus * bonus);
			return score + Math.min(4, -score / 2);
		}
		function bitCount(value) {
			value -= value >>> 1 & 1431655765;
			value = (value & 858993459) + (value >>> 2 & 858993459);
			return (value + (value >>> 4) & 252645135) * 16843009 >>> 24;
		}
		function lowerBound(values, start, end, value) {
			while (start < end) {
				let middle = start + end >> 1;
				if (values[middle] < value) start = middle + 1;
				else end = middle;
			}
			return start;
		}
		function nextBeginning(indexes, start, end, index, targetLen) {
			let next = lowerBound(indexes, start, end, index + 1);
			return next < end ? indexes[next] : targetLen;
		}
		function isBeginning(indexes, start, end, index) {
			let found = lowerBound(indexes, start, end, index);
			return found < end && indexes[found] === index;
		}
		function getLimit(options) {
			return (options?.limit ?? 10) || INF;
		}
		function scheduleTask(run) {
			let id;
			if (typeof requestIdleCallback === "function") {
				id = requestIdleCallback(run, { timeout: 100 });
				return () => typeof cancelIdleCallback === "function" && cancelIdleCallback(id);
			}
			if (typeof setImmediate === "function") {
				id = setImmediate(run);
				return () => typeof clearImmediate === "function" && clearImmediate(id);
			}
			id = setTimeout(run);
			return () => clearTimeout(id);
		}
		function createHeap() {
			let items = [];
			let length = 0;
			function down() {
				let index = 0;
				let item = items[0];
				for (let child = 1; child < length; child = 1 + index * 2) {
					let right = child + 1;
					index = right < length && items[right]._score < items[child]._score ? right : child;
					items[index - 1 >> 1] = items[index];
				}
				for (let parent = index - 1 >> 1; index > 0 && item._score < items[parent]._score; parent = (index = parent) - 1 >> 1) items[index] = items[parent];
				items[index] = item;
			}
			return {
				add(item) {
					let index = length++;
					for (let parent = index - 1 >> 1; index > 0 && item._score < items[parent]._score; parent = (index = parent) - 1 >> 1) items[index] = items[parent];
					items[index] = item;
				},
				poll() {
					if (!length) return;
					let root = items[0];
					let last = items[--length];
					items[length] = void 0;
					if (length) {
						items[0] = last;
						down();
					}
					return root;
				},
				peek() {
					return length ? items[0] : void 0;
				},
				replaceTop(item) {
					items[0] = item;
					down();
				},
				clear() {
					items.length = length = 0;
				}
			};
		}
		let INF = Infinity;
		let SPACE_BIT = 1 << 27;
		let noResults = [];
		noResults.total = 0;
		let targetCache = /* @__PURE__ */ new Map();
		let searchCache = /* @__PURE__ */ new Map();
		let simpleMatch = [];
		let strictMatch = [];
		let seen = [];
		let seenAt = [];
		let changes = [];
		let partials = [];
		let spaceScores = [];
		let partIndexes = [];
		let winnerIndexes = [];
		let winnerScores = [];
		let winnerKeys = [];
		let keyTargets = [];
		let keyResults = [];
		let candidateBitOffsets = [];
		let seenGeneration = 0;
		let remappings = {};
		let remapFrom = "\\\"`‘’‚‛“”„‟«»‹›‐–—−⁄∕…øØłŁđĐðÐıħĦŧŦ";
		let remapTo = "/''''''''''''''----//.oOlLdDdDihHtT";
		for (let i = 0; i < 35; i++) remappings[remapFrom[i]] = remapTo[i];
		let customAsciiRemappings = false;
		let heap = createHeap();
		let noTarget = prepTarget("");
		let prunedMatch = {};
		var fuzzysort_default = {
			single,
			go,
			highlight,
			score,
			remap,
			prepare,
			snapshot,
			cleanup
		};
		//#endregion
		//#region node_modules/@deepseek-ai/dsh-util-text-search/lib/index.js
		/**
		* Multilingual fuzzy search over an in-memory list.
		*
		* A {@link TextSearchIndex} prepares every key of a list once, then answers
		* any number of queries over that list. `fuzzy` keys (names, titles, labels,
		* readable ids) match as substrings or as fuzzysort subsequences that start at
		* a word start, so `cpt` finds `compact` while `fab` does not match inside
		* `Refactor build`. `substring` keys (descriptions, prompts, paths, opaque
		* ids) match only as a contiguous substring of each query term: a subsequence
		* scattered across a long sentence is noise. Every key may carry several
		* values, such as every language of a localized title. Both key kinds ignore
		* case, width (NFKC), U+0300–U+036F diacritics, and the stroke of letters such
		* as `ł` and `ø`. Matching requires every whitespace-separated query term to
		* match some key of the item.
		*
		* Each term scores by its best tier: a fuzzy-key prefix, then a fuzzy-key
		* substring, then a fuzzy subsequence ordered by fuzzysort score, then a
		* substring-key hit. Equal scores keep the build order, so a term that
		* prefixes every name leaves the list in product order.
		*
		* @module @deepseek-ai/dsh-util-text-search
		*/
		/** Tier bases; a fuzzy subsequence hit adds its fuzzysort score in [0, 1) to its base. */
		const FUZZY_PREFIX = 4;
		const FUZZY_SUBSTRING = 3;
		const FUZZY_SUBSEQUENCE = 2;
		const SUBSTRING = 1;
		const WORD_CHAR = /[\p{L}\p{N}]/u;
		const UPPER = /\p{Lu}/u;
		const LOWER = /\p{Ll}/u;
		/** Scripts written without spaces between words; each of their characters starts a word. */
		const UNSPACED = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}]/u;
		/** The code point starting at UTF-16 offset `index`, which callers keep inside `text`. */
		function codePointAt(text, index) {
			return String.fromCodePoint(text.codePointAt(index));
		}
		/** The code point ending just before UTF-16 offset `index`. */
		function codePointBefore(text, index) {
			const low = text.charCodeAt(index - 1);
			return codePointAt(text, low >= 56320 && low <= 57343 && index >= 2 ? index - 2 : index - 1);
		}
		/**
		* Whether the code point at UTF-16 offset `index` of `text` starts a word: after a separator,
		* at a camel-case hump, or in an unspaced script.
		*/
		function wordStart(text, index) {
			if (index === 0) return true;
			const char = codePointAt(text, index);
			const previous = codePointBefore(text, index);
			return !WORD_CHAR.test(previous) || UNSPACED.test(char) || UPPER.test(char) && LOWER.test(previous);
		}
		const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
		/** Combining diacritical marks; other scripts' combining marks, such as kana voicing or Indic vowel signs, change the letter and stay. */
		const DIACRITIC = /[\u0300-\u036f]/gu;
		/** Letters with a built-in stroke that decomposition leaves intact, mapped to their base letter. */
		const STROKED = {
			"ø": "o",
			"Ø": "O",
			"ł": "l",
			"Ł": "L",
			"đ": "d",
			"Đ": "D",
			"ð": "d",
			"Ð": "D",
			"ı": "i",
			"ħ": "h",
			"Ħ": "H",
			"ŧ": "t",
			"Ŧ": "T"
		};
		const STROKED_CHAR = /[øØłŁđĐðÐıħĦŧŦ]/gu;
		/** Width- and diacritic-insensitive form that keeps case, so camel-case humps survive for word starts. */
		function strip(value) {
			if (PRINTABLE_ASCII.test(value)) return value;
			return value.normalize("NFKD").replace(DIACRITIC, "").normalize("NFKC").replace(STROKED_CHAR, (char) => STROKED[char]);
		}
		/** Case-, width-, and diacritic-insensitive form used for substring tests. */
		function fold(value) {
			return strip(value).toLowerCase();
		}
		/**
		* Prepare one item's keys, reusing an earlier index's preparation of the same string.
		* @param keys - the item's search text.
		* @param reuse - preparations of the index being updated, if any.
		* @param into - preparations of the index being built; receives every string this item uses.
		*/
		function prepareKeys(keys, reuse, into) {
			return {
				fuzzy: (keys.fuzzy ?? []).flatMap((value) => {
					if (value === void 0 || value === "") return [];
					let name = into.fuzzy.get(value) ?? reuse?.fuzzy.get(value);
					if (name === void 0) {
						const stripped = strip(value);
						name = {
							stripped,
							folded: stripped.toLowerCase(),
							starts: void 0,
							tails: /* @__PURE__ */ new Map()
						};
					}
					into.fuzzy.set(value, name);
					return [name];
				}),
				substring: (keys.substring ?? []).flatMap((value) => {
					if (value === void 0 || value === "") return [];
					const folded = into.substring.get(value) ?? reuse?.substring.get(value) ?? fold(value);
					into.substring.set(value, folded);
					return [folded];
				})
			};
		}
		/** Prepare every item's keys. */
		function build(items, keys, reuse) {
			const preparations = {
				fuzzy: /* @__PURE__ */ new Map(),
				substring: /* @__PURE__ */ new Map()
			};
			return {
				keys: items.map((item) => prepareKeys(keys(item), reuse, preparations)),
				preparations
			};
		}
		/** Whether every character of `term` occurs in `text` in order; a cheap filter before fuzzysort. */
		function inOrder(term, text) {
			let at = 0;
			for (const char of term) {
				at = text.indexOf(char, at);
				if (at === -1) return false;
				at += char.length;
			}
			return true;
		}
		/**
		* The best fuzzysort score of a term over the subsequences of `name` that start at a word start.
		* fuzzysort reports one alignment per target, so each word start whose character equals the term's
		* first character is tried as its own target.
		*/
		function fuzzyNameScore(term, name) {
			if (!inOrder(term.folded, name.folded)) return void 0;
			if (name.starts === void 0) {
				const starts = [];
				let index = 0;
				for (const char of name.stripped) {
					if (wordStart(name.stripped, index)) starts.push(index);
					index += char.length;
				}
				name.starts = starts;
			}
			const first = codePointAt(term.stripped, 0).toLowerCase();
			let best;
			for (const start of name.starts) {
				if (codePointAt(name.stripped, start).toLowerCase() !== first) continue;
				let tail = name.tails.get(start);
				if (tail === void 0) {
					tail = fuzzysort_default.prepare(name.stripped.slice(start));
					name.tails.set(start, tail);
				}
				const result = fuzzysort_default.single(term.stripped, tail);
				if (result !== null && wordStart(name.stripped, start + result.indexes[0])) best = best === void 0 ? result.score : Math.max(best, result.score);
			}
			return best;
		}
		/** The best score of one term over one item's keys, or undefined when no key matches. */
		function termScore(term, keys) {
			let best;
			const take = (score) => {
				best = best === void 0 ? score : Math.max(best, score);
			};
			for (const name of keys.fuzzy) {
				const at = name.folded.indexOf(term.folded);
				if (at === 0) take(FUZZY_PREFIX);
				else if (at > 0) take(FUZZY_SUBSTRING);
				else {
					const score = fuzzyNameScore(term, name);
					if (score !== void 0) take(FUZZY_SUBSEQUENCE + Math.min(score, .99));
				}
			}
			for (const text of keys.substring) if (text.includes(term.folded)) take(SUBSTRING);
			return best;
		}
		/**
		* Search index over one list. The constructor prepares every key of every
		* item; {@link TextSearchIndex.search} then answers queries without
		* re-reading the items or their keys. An index holds its list by reference and
		* never changes: callers must not mutate the list or its items, and call
		* {@link TextSearchIndex.update} with a new list when the list or any item's
		* keys change.
		*/
		var TextSearchIndex = class TextSearchIndex {
			#items;
			#keys;
			#preparations;
			/**
			* Prepare every key of every item.
			* @param items - candidates in their display order, which ties keep.
			* @param keys - the search text of one item, called once per item here.
			*/
			constructor(items, keys) {
				const built = build(items, keys, void 0);
				this.#items = items;
				this.#keys = built.keys;
				this.#preparations = built.preparations;
			}
			/**
			* Build the index of a changed list. Items added, removed, reordered, or
			* changed are all expressed by the complete new list; a key string that this
			* index already prepared is reused instead of prepared again, and strings no
			* item uses any more are not carried over. This index stays valid.
			* @param items - the complete new list in display order.
			* @param keys - the search text of one item, called once per item here.
			* @returns a new index over `items`.
			*/
			update(items, keys) {
				const next = new TextSearchIndex([], keys);
				const built = build(items, keys, this.#preparations);
				next.#items = items;
				next.#keys = built.keys;
				next.#preparations = built.preparations;
				return next;
			}
			/**
			* Filter and rank the indexed items by a query.
			* @param query - the user's search text.
			* @returns the build list itself when the query is blank or holds only
			* combining marks; otherwise the items matching every query term, best total
			* score first and build order on ties.
			*/
			search(query) {
				const terms = query.trim().split(/\s+/u).map((term) => ({
					stripped: strip(term),
					folded: fold(term)
				})).filter((term) => term.folded !== "");
				if (terms.length === 0) return this.#items;
				const ranked = [];
				this.#keys.forEach((itemKeys, index) => {
					let score = 0;
					for (const term of terms) {
						const hit = termScore(term, itemKeys);
						if (hit === void 0) return;
						score += hit;
					}
					ranked.push({
						index,
						score
					});
				});
				ranked.sort((left, right) => right.score - left.score || left.index - right.index);
				return ranked.map((entry) => this.#items[entry.index]);
			}
		};
		//#endregion
		//#region src/shared/reference-trace.ts
		/** Minimal path-resolution diagnostics. Never accept a context, options, body,
		* environment, error object or document contents here. */
		function traceReference(fields) {
			const browserDebug = globalThis.__DSH_WSL_REFERENCE_DEBUG__ === true;
			const hostDebug = typeof process !== "undefined" && process.env.DSH_WSL_REFERENCE_DEBUG === "1";
			if (browserDebug || hostDebug) console.debug("[wsl-reference]", fields);
		}
		//#endregion
		//#region src/shared/paths.ts
		/** The two UNC hosts WSL exposes a distribution's filesystem under. */
		const UNC_HOSTS = ["wsl.localhost", "wsl$"];
		/**
		* Parse a WSL UNC path into its distro and Linux path. Accepts the WSL2
		* `\\wsl.localhost\<distro>\<linux>` form, the legacy `\\wsl$\<distro>\<linux>`
		* interop form, and forward-slash spellings of either.
		* @param raw - candidate absolute path.
		* @returns the parsed target, or null when the path is not a WSL UNC.
		*/
		function parseWslUnc(raw) {
			const normalized = raw.replace(/\\/g, "/").replace(/\/\/+/g, "//");
			if (!normalized.startsWith("//")) return null;
			const segments = normalized.slice(2).split("/");
			const host = (segments[0] ?? "").toLowerCase();
			if (!UNC_HOSTS.includes(host)) return null;
			const distro = segments[1] ?? "";
			if (distro === "") return null;
			return {
				distro,
				linuxPath: `/${segments.slice(2).filter((segment) => segment.length > 0).join("/")}`
			};
		}
		/**
		* Whether a path resolves into a WSL distro through either UNC form.
		* @param raw - candidate absolute path.
		* @returns whether the path parses as a WSL UNC.
		*/
		function isWslUnc(raw) {
			return parseWslUnc(raw) !== null;
		}
		/**
		* Normalize a Linux absolute path for the Host: collapse repeated slashes and
		* strip a trailing slash (root becomes `/`).
		* @param path - absolute Linux path.
		* @returns the normalized path.
		*/
		function normalizeLinuxPath(path) {
			const collapsed = path.replace(/\/+/g, "/");
			return collapsed === "/" ? "/" : collapsed.replace(/\/$/, "");
		}
		/**
		* Rewrite a path's separators to `/`, the spelling every comparison and the
		* address grammar use. Windows spellings reach this plugin from workspace roots,
		* tool arguments and the workspace store, so the rewrite lives here with the
		* other spelling pairs instead of being repeated by each caller.
		* @param value - the path to normalize.
		* @returns the same path with `\` written as `/`.
		*/
		function toPosixSpelling(value) {
			return value.replace(/\\/g, "/");
		}
		/**
		* Whether a path is an absolute, non-empty Linux path.
		* @param path - candidate.
		* @returns whether it starts with `/` and contains no NUL.
		*/
		function isAbsoluteLinuxPath(path) {
			return path.startsWith("/") && !path.includes("\0");
		}
		/**
		* Refuse a Linux backslash in a path being converted into backslash-separated UNC segments:
		* `\` is an ordinary filename character in Linux but a segment separator in UNC, so mapping
		* `/a/back\slash.txt` names a *different* file (`/a/back/slash.txt`) and breaks round-trip
		* (`uncToLinux(joinUnc(p)) === p`). Extended-length paths do not escape this.
		*/
		function assertNoBackslash(linuxPath) {
			if (!linuxPath.includes("\\")) return;
			throw new Error(`wsl-workspace: a Linux path may not contain a backslash — the Windows share reads it as a directory separator, so this path would name a different file; use '/' in Linux paths: ${JSON.stringify(linuxPath)}`);
		}
		/**
		* Join a distro and a Linux absolute path into the WSL2 UNC form used as the
		* workspace identity (`\\wsl.localhost\<distro>\<linux>`, backslash segments).
		* @param distro - distro name.
		* @param linuxPath - absolute Linux path (leading `/`).
		* @returns the UNC path.
		*/
		function joinUnc(distro, linuxPath) {
			if (!isAbsoluteLinuxPath(linuxPath)) throw new Error(`wsl-workspace: cannot map a non-absolute Linux path "${linuxPath}" to UNC`);
			assertNoBackslash(linuxPath);
			if (distro === "" || distro === "." || distro === ".." || /[\\/]/.test(distro)) throw new Error(`wsl-workspace: invalid distribution name "${distro}"`);
			const normalized = linuxPath.replace(/\/+/g, "/").replace(/\/$/, "");
			const windowsSegments = (normalized.startsWith("/") ? normalized.slice(1) : normalized).replace(/\//g, "\\");
			return `\\\\wsl.localhost\\${distro}${windowsSegments === "" ? "" : `\\${windowsSegments}`}`;
		}
		/**
		* Translate a `/mnt/<drive>/…` path back to its Windows drive path.
		* @param linuxPath - the candidate Linux path.
		* @returns the `X:\…` drive path, or `null` when the path is not a drvfs mount.
		*/
		function mntToWindowsPath(linuxPath) {
			const match = /^\/mnt\/([a-zA-Z])(?:\/(.*))?$/.exec(linuxPath);
			if (match === null) return null;
			const rest = (match[2] ?? "").replace(/\//g, "\\");
			return `${(match[1] ?? "").toUpperCase()}:\\${rest}`;
		}
		/**
		* The spelling of an absolute Linux path that the HARNESS HOST can open.
		*
		* A file reference in a WSL session carries the path exactly as the model wrote
		* it — an absolute Linux path — and the client hands that path to the host,
		* which resolves it with `node:path.resolve(cwd, path)`. On Windows a POSIX
		* absolute path is root-relative there, so `/mnt/d/x` becomes
		* `<cwd drive>:\mnt\d\x` and `/etc/hosts` becomes `<cwd drive>:\etc\hosts`;
		* when the cwd is itself a UNC share the path lands under that share's root
		* instead. Neither is the file the model named, so the document preview reports
		* it missing. This maps the path onto a spelling that names the same file for
		* the host: a drvfs mount back to its drive letter, and anything else through
		* the distribution's UNC share.
		*
		* `/mnt/<drive>` needs no distribution: the mount name IS the drive. Every
		* other path is inside the distribution's own filesystem, so it needs one —
		* from the session's UNC cwd, or from the registered workspace of a drive cwd.
		*
		* @param linuxPath - the absolute Linux path a reference carries.
		* @param distro - the session's WSL distribution, when known.
		* @returns the host-readable spelling, or `null` when the path cannot be translated.
		*/
		function hostPathForLinuxReference(linuxPath, distro) {
			if (!isAbsoluteLinuxPath(linuxPath)) return null;
			if (linuxPath.startsWith("//")) return null;
			const drive = mntToWindowsPath(linuxPath);
			if (drive !== null) return drive;
			if (distro === void 0 || distro === "") return null;
			return joinUnc(distro, linuxPath);
		}
		/**
		* Canonical Windows drive path for store keys and cross-realm identity:
		* separators unified to `\`, trailing separator stripped, and the WHOLE path
		* lowercased — Windows paths compare case-insensitively, and the workspace
		* registry may realpath a different casing than the caller spelled (8.3 or
		* on-disk casing), so the store key must collide across casings.
		* @param path - candidate Windows drive path.
		* @returns the canonical form, or `null` when not drive-shaped.
		*/
		function canonicalWindowsPath(path) {
			const match = /^([A-Za-z]):[\\/]+(.*)$/.exec(path);
			if (match === null) return null;
			const rest = (match[2] ?? "").replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase();
			return `${(match[1] ?? "").toLowerCase()}:\\${rest}`;
		}
		/** Resolve drive registrations identically on the host and in the browser.
		* An exact key wins. A lone legacy spelling is usable, competing ones are not. */
		function preferredDrivePaths(paths) {
			const selected = /* @__PURE__ */ new Map();
			for (const path of paths) {
				const key = canonicalWindowsPath(path);
				if (key === null) continue;
				const previous = selected.get(key);
				if (previous === key || previous === path) continue;
				selected.set(key, path === key || previous === void 0 ? path : null);
			}
			return selected;
		}
		/** Compare aliases without folding Linux path segments or rewriting a stored key. */
		function workspaceKey(path) {
			const unc = parseWslUnc(path);
			return unc ? joinUnc(unc.distro.toLowerCase(), unc.linuxPath) : canonicalWindowsPath(path) ?? path;
		}
		/** Linux username shape for `wsl.exe -u`: starts with a letter or underscore, then letters/digits/`_`/`.`/`-` (max 64). */
		const WSL_USERNAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
		/**
		* Whether a value is a safe Linux username for `wsl.exe -u`. The check is
		* strict on purpose: a value starting with `-` could be parsed as a wsl.exe
		* option instead of a username.
		* @param value - candidate username.
		* @returns whether it matches the Linux username shape.
		*/
		function isValidWslUsername(value) {
			return WSL_USERNAME_PATTERN.test(value);
		}
		//#endregion
		//#region src/client/references.ts
		/**
		* File-reference path translation for the client half.
		*
		* A conversation's file references, the Files panel, and a turn tail's produced
		* files all open a file through the right Sidebar's navigation controller:
		* `ctx.sidebarRight.openResource(address)`. The address is a
		* `dsh-resource://file/session/<sessionId>/<path>` URL carrying the path EXACTLY
		* as it was written, and for a WSL session the model writes absolute LINUX
		* paths. The host decodes that address and resolves the path with
		* `node:path.resolve(cwd, path)`, where a POSIX absolute path is root-relative:
		* `/mnt/d/x` lands on the workspace drive (`D:\mnt\d\x`) and an in-distribution
		* path lands under the cwd share's root. Neither is the file the model named, so
		* the document pane reports `error.notFound` — or `EPERM`, for the drvfs mount
		* 9P cannot serve.
		*
		* The plugin cannot repair this on the host plane: `fs` and the
		* `workspaceFiles` endpoint belong to other plugins, and cordis refuses a second
		* `provide` for a name another fiber owns (`ctx.provide` "throws if the name is
		* already provided in this scope"), while neither publishes a path-resolution
		* hook. What the client half CAN do is hand the Sidebar the address of the file
		* the model actually meant, which is what this module computes. One hook at the
		* single navigation entry point covers every reference surface, because the
		* address a tab carries is also the address its metadata is read under.
		*
		* @module dsh-wsl-workspace/client/references
		*/
		/** The scheme and type every file address opens with. */
		const FILE_ADDRESS_PREFIX = "dsh-resource://file/";
		/** The address scope whose path is resolved against one session's workspace. */
		const SESSION_SCOPE = "session";
		/**
		* Component-encode one id or path segment, keeping `:` literal for drive
		* letters — the same rule `@deepseek-ai/dsh-util-workspace-path` encodes with.
		* @param segment - one path segment or the session id.
		* @returns the encoded segment.
		*/
		function encodeSegment(segment) {
			return encodeURIComponent(segment).replace(/%3A/gi, ":");
		}
		/**
		* Build the address of a file read through one Session.
		*
		* Mirrors `sessionFileAddress` from `@deepseek-ai/dsh-util-workspace-path`,
		* which cannot be imported here: six of the eleven declared DSH releases
		* (0.1.0-rc.7 … 0.1.3-alpha.2) ship no such package, or ship it without the
		* address grammar — that arrived with the document preview itself, in
		* 0.1.5-rc.1. The grammar is the wire contract both halves already share.
		* @param sessionId - the Session whose workspace resolves the path.
		* @param path - absolute or workspace-relative path.
		* @returns the `dsh-resource://file/session/<sessionId>/<path>` address.
		*/
		function sessionFileAddress(sessionId, path) {
			const encoded = toPosixSpelling(path).replace(/^(?:\.\/)+/, "").split("/").map(encodeSegment).join("/");
			return `${FILE_ADDRESS_PREFIX}${SESSION_SCOPE}/${encodeSegment(sessionId)}/${encoded}`;
		}
		/**
		* Read a `session`-scoped file address back into its parts.
		*
		* Mirrors `parseFileAddress` from `@deepseek-ai/dsh-util-workspace-path` for the
		* one scope this hook rewrites. Query and fragment suffixes are ignored, so a
		* caller that appended navigation parameters still matches.
		* @param address - a candidate address.
		* @returns the parts, or `null` for anything this hook does not understand.
		*/
		function parseSessionFileAddress(address) {
			if (!address.startsWith(FILE_ADDRESS_PREFIX)) return null;
			const end = address.search(/[?#]/);
			const [scope, ...rest] = address.slice(20, end === -1 ? void 0 : end).split("/");
			if (scope !== SESSION_SCOPE) return null;
			const [id, ...segments] = rest;
			if (id === void 0 || id === "" || segments.length === 0) return null;
			try {
				return {
					sessionId: decodeURIComponent(id),
					path: segments.map(decodeURIComponent).join("/")
				};
			} catch {
				return null;
			}
		}
		/** Whether a path is absolute in either spelling the host accepts. */
		function isAbsolutePath(path) {
			return path.startsWith("/") || /^[A-Za-z]:[/\\]/.test(path) || path.startsWith("\\\\");
		}
		/**
		* Mirror the host Files panel. Desktop needs absolute paths for previews.
		* Keep the translated drive or UNC root even for files inside the current
		* checkout, so an existing tab cannot drift when the session changes trees.
		* @param sessionId - the Session the path is read in.
		* @param cwd - that Session's workspace root.
		* @param path - the path to address.
		* @returns the `dsh-resource://file/…` address.
		*/
		function fileAddressFor(sessionId, cwd, path) {
			const normalized = toPosixSpelling(path);
			if (!cwd || isAbsolutePath(normalized)) return sessionFileAddress(sessionId, normalized);
			return sessionFileAddress(sessionId, toPosixSpelling(cwd).replace(/\/+$/, "") + "/" + normalized.replace(/^(?:\.\/)+/, ""));
		}
		/**
		* The address of the file a WSL session's reference actually names.
		*
		* Anything the hook does not fully understand is returned untouched: an address
		* outside this scope, a path that is already host-readable, a session the plugin
		* does not know, or a path whose distribution is unknown. Rewriting is only
		* worth doing when the result is certain to name the same file, so a
		* non-matching address is a pass-through rather than a guess.
		* @param address - the address a caller is about to open.
		* @param sessionOf - the lookup answering each address's session.
		* @returns the address to open: the translated one, or the caller's own.
		*/
		function rewriteReferenceAddress(address, sessionOf) {
			const parsed = parseSessionFileAddress(address);
			if (parsed === null) return address;
			const original = sessionFileAddress(parsed.sessionId, parsed.path);
			const suffix = address.slice(original.length);
			if (!address.startsWith(original) || suffix !== "" && !/^[?#]/.test(suffix)) return address;
			const session = sessionOf(parsed.sessionId);
			if (session === void 0) return address;
			const translated = hostPathForLinuxReference(parsed.path, session.distro);
			if (translated === null) return address;
			return fileAddressFor(parsed.sessionId, session.cwd, translated) + suffix;
		}
		const navigationHooks = /* @__PURE__ */ new WeakMap();
		/** Install one reversible translation layer, without clobbering later hooks. */
		function mountReferenceNavigation(controller, sessionOf, loadSession, onUnavailable) {
			navigationHooks.get(controller)?.();
			const { openResource, openResourceIn } = controller;
			let active = true;
			const lifetime = new AbortController();
			const navigate = (address, send) => {
				if (!active) {
					send(address);
					return;
				}
				const parsed = parseSessionFileAddress(address);
				if (loadSession !== void 0 && parsed !== null && parsed.path.startsWith("/") && !parsed.path.startsWith("//") && hostPathForLinuxReference(parsed.path, void 0) === null) {
					traceReference({
						sourceSessionId: parsed.sessionId,
						stage: "open-internal",
						path: parsed.path
					});
					loadSession(parsed.sessionId, lifetime.signal).then((session) => {
						if (active) send(rewriteReferenceAddress(address, () => session));
					}, () => {
						if (!active) return;
						traceReference({
							sourceSessionId: parsed.sessionId,
							stage: "unavailable",
							path: parsed.path
						});
						onUnavailable?.();
					});
					return;
				}
				send(rewriteReferenceAddress(address, sessionOf));
			};
			const handoff = (address, method) => {
				const parsed = parseSessionFileAddress(address);
				if (parsed !== null) traceReference({
					sourceSessionId: parsed.sessionId,
					stage: "handoff",
					method,
					path: parsed.path
				});
			};
			const open = (address, options) => {
				navigate(address, (translated) => {
					handoff(translated, "openResource");
					openResource.call(controller, translated, options);
				});
			};
			const openIn = (sessionId, address, options) => {
				navigate(address, (translated) => {
					handoff(translated, "openResourceIn");
					openResourceIn.call(controller, sessionId, translated, options);
				});
			};
			controller.openResource = open;
			controller.openResourceIn = openIn;
			const dispose = () => {
				active = false;
				lifetime.abort();
				if (controller.openResource === open) controller.openResource = openResource;
				if (controller.openResourceIn === openIn) controller.openResourceIn = openResourceIn;
				if (navigationHooks.get(controller) === dispose) navigationHooks.delete(controller);
			};
			navigationHooks.set(controller, dispose);
			return dispose;
		}
		/**
		* The distribution a session's workspace belongs to.
		*
		* A UNC cwd names it directly. A drive cwd is a `/mnt/<drive>` workspace, whose
		* distribution the host stored at registration time and the client caches; when
		* that cache is empty the answer is `undefined` and in-distribution references
		* stay untranslated rather than being rewritten to a wrong share.
		* @param cwd - the session's workspace root.
		* @param driveDistros - registered Windows drive workspaces, by canonical key.
		* @returns the distribution name, or undefined when it is not known.
		*/
		function distroOfWorkspace(cwd, driveDistros) {
			const unc = parseWslUnc(cwd);
			if (unc !== null) return unc.distro;
			const canonical = canonicalWindowsPath(cwd);
			return canonical === null ? void 0 : driveDistros.get(canonical);
		}
		/**
		* Whether a workspace is registered for WSL auto-binding: a WSL UNC path, or a
		* Windows drive path registered as a `/mnt/<drive>` workspace (9P cannot serve
		* drvfs, so those workspaces carry drive cwds). This is not an execution-world
		* test: an ordinary Windows workspace may independently select a WSL preset.
		* @param cwd - the session's workspace root.
		* @param wslWindowsPaths - canonical drive keys of the registered `/mnt/<drive>` workspaces.
		* @returns whether the workspace is registered for WSL auto-binding.
		*/
		function isWslWorkspace(cwd, wslWindowsPaths) {
			if (isWslUnc(cwd)) return true;
			const canonical = canonicalWindowsPath(cwd);
			return canonical !== null && wslWindowsPaths.has(canonical);
		}
		/**
		* Whether a session's references are translated, from the two kinds of evidence the browser has.
		*
		* The roster of healthy `wsl-*` variants decides when it is known. While it is NOT known — a
		* generation still running, or a roster read that failed — an empty variant set is not evidence
		* that the session is native: the pre-#142 name rule decides instead, so a session that translated
		* fine a moment ago does not become "native" because the roster is late. A plain `standard` host
		* preset stays native either way.
		* @param input - the session's cwd/preset plus what the client knows about the roster.
		* @returns `wsl` when the source session runs a WSL world, `native` when it does not.
		*/
		function referenceSourceWorld(input) {
			const { preset, rosterReady, variants, legacyPresetId, registered } = input;
			if (preset === void 0) return registered ? "wsl" : "native";
			if (rosterReady) return variants.has(preset) || preset === legacyPresetId ? "wsl" : "native";
			return preset === legacyPresetId || preset.startsWith("wsl-") ? "wsl" : "native";
		}
		/**
		* The distribution a click on an internal path should resolve against, or why it must refuse.
		*
		* A `bound` binding is the answer. `unknown` (the host carries the method but has not published the
		* session's world yet — a restored session, or a composition that never heard `agent/created`) falls
		* back to the workspace's own registration, which is still a definite coordinate; only a plain
		* Windows workspace has none and must refuse rather than guess. `ambiguous` is a real conflict and
		* always refuses.
		* @param input - the binding the host answered with, and the workspace's registered distro.
		* @returns the coordinate to use (with the trace stage that explains it), or the refusal stage.
		*/
		function referenceCoordinate(input) {
			const { binding, workspaceDistro } = input;
			if (binding === void 0) return workspaceDistro === void 0 ? {
				kind: "refuse",
				stage: "binding-unavailable"
			} : {
				kind: "use",
				distro: workspaceDistro,
				stage: "legacy-host-workspace-distro"
			};
			if (binding.status === "bound" && typeof binding.distro === "string") return {
				kind: "use",
				distro: binding.distro,
				stage: "binding-ready"
			};
			if (binding.status === "unknown" && workspaceDistro !== void 0) return {
				kind: "use",
				distro: workspaceDistro,
				stage: "binding-unknown-workspace-distro"
			};
			return {
				kind: "refuse",
				stage: `binding-${binding.status || "unavailable"}`
			};
		}
		//#endregion
		//#region src/client/skill-menu.ts
		/**
		* The Desktop skill source caches its initial catalog until a preset change.
		* Refresh on a WSL slash query, using the same retained-session API and search
		* index. Never start a request on a timer or from a lexicon read.
		*/
		/** Reconcile the optional trigger service when its consumers load or unload. */
		function skillMenu(host) {
			const triggers = host.get("inputTriggers");
			const sessions = host.get("sessions");
			let current;
			let detach = () => {};
			const attach = (source) => {
				const original = {
					candidates: source.candidates,
					lexicon: source.lexicon,
					openReference: source.openReference
				};
				const catalogs = /* @__PURE__ */ new WeakMap();
				const pending = /* @__PURE__ */ new WeakMap();
				const lifetime = new AbortController();
				const lookup = (id) => {
					const workspace = host.workspace(id);
					if (!workspace || sessions.subagentAddress(id) !== void 0) return;
					const session = sessions.binding(id)?.session;
					if (!session) return;
					const saved = catalogs.get(session);
					const catalog = saved?.cwd === workspace.cwd && saved.preset === workspace.preset ? saved.skills : void 0;
					return {
						...workspace,
						session,
						catalog
					};
				};
				const candidates = async (projection, options) => {
					const { sessionId } = projection;
					const api = host.get("remote.skills");
					if (!host.workspace(sessionId) || typeof api?.list !== "function") return original.candidates.call(source, projection, options);
					const context = lookup(sessionId);
					if (!context || options.signal.aborted) return [];
					const { session, cwd, preset } = context;
					const signal = AbortSignal.any([options.signal, lifetime.signal]);
					pending.set(session, signal);
					const skills = await sessions.using(sessionId, {
						source: "skillCatalog",
						signal
					}, async (reference) => {
						if (reference.binding.session !== session || session.getSnapshot().openState !== "open" || signal.aborted) return;
						const result = await api.list({ sessionId }, signal);
						if (!result.ok) throw new Error("WSL skill catalog unavailable");
						return result.value.skills;
					});
					const live = lookup(sessionId);
					if (!skills || signal.aborted || pending.get(session) !== signal || live?.session !== session || live.cwd !== cwd || live.preset !== preset) return [];
					const previous = source.lexicon(projection);
					catalogs.set(session, {
						cwd,
						preset,
						skills
					});
					if (previous?.length !== skills.length || skills.some((skill, i) => skill.name !== previous[i])) {
						const scope = sessions.scope?.(sessionId);
						if (scope) triggers?.sessionOf?.(scope)?.refreshLexicon?.();
					}
					return new TextSearchIndex(skills, (skill) => ({ fuzzy: [skill.name] })).search(options.query).map((skill) => ({
						name: skill.name,
						description: skill.modelInvocable ? skill.description : host.userOnly() + " · " + skill.description
					}));
				};
				const lexicon = (projection) => lookup(projection.sessionId)?.catalog?.map((skill) => skill.name) ?? original.lexicon.call(source, projection);
				const openReference = (projection, options) => {
					const { sessionId } = projection;
					const live = lookup(sessionId);
					if (!live?.catalog) return original.openReference.call(source, projection, options);
					const path = live.catalog.find((skill) => "/" + skill.name === options.ref)?.path;
					const sidebar = host.get("sidebarRight");
					if (!path || !sidebar?.openResourceIn) return false;
					sidebar.openResourceIn(sessionId, fileAddressFor(sessionId, live.cwd, path));
					return true;
				};
				Object.assign(source, {
					candidates,
					lexicon,
					openReference
				});
				return () => {
					lifetime.abort();
					if (source.candidates === candidates) source.candidates = original.candidates;
					if (source.lexicon === lexicon) source.lexicon = original.lexicon;
					if (source.openReference === openReference) source.openReference = original.openReference;
				};
			};
			const sync = () => {
				const sources = triggers?.live?.sources;
				const source = Array.isArray(sources) ? sources.find((row) => row.trigger === "/" && row.name === "skill") : void 0;
				if (source === current) return;
				detach();
				current = source;
				if (!source || typeof source.candidates !== "function" || typeof source.lexicon !== "function" || typeof source.openReference !== "function" || typeof sessions?.using !== "function" || typeof sessions.binding !== "function" || typeof sessions.subagentAddress !== "function" || !Object.isExtensible(source)) return;
				detach = attach(source);
			};
			return {
				sync,
				dispose: () => detach()
			};
		}
		//#endregion
		//#region src/client/reference-ready.ts
		/** Await actual store notifications, not a polling loop or a guessed default.
		* undefined = not ready; null may be used by a caller for a confirmed native
		* session. Subscribe before the second read to avoid losing a ready transition.
		*/
		function waitForReferenceReady(read, subscribe, signal) {
			return new Promise((resolve, reject) => {
				let release = () => {};
				let settled = false;
				const finish = (value) => {
					settled = true;
					release();
					signal.removeEventListener("abort", abort);
					resolve(value);
				};
				const abort = () => {
					if (settled) return;
					settled = true;
					release();
					signal.removeEventListener("abort", abort);
					reject(/* @__PURE__ */ new Error("source-session-not-ready"));
				};
				const check = () => {
					if (settled) return;
					if (signal.aborted) {
						abort();
						return;
					}
					const value = read();
					if (value !== void 0) finish(value);
				};
				signal.addEventListener("abort", abort, { once: true });
				release = subscribe(check);
				if (settled) release();
				check();
			});
		}
		//#endregion
		//#region src/client/hostEntryButton.tsx
		/**
		* One icon button in the Workspaces header, carrying the shell's tooltip.
		* @param props - class list, label and opener.
		* @returns the wrapped button.
		*/
		function HostEntryButton({ className, label, open }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
				label,
				side: "bottom",
				delayMs: 500,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: `${className} dww-header-entry`,
					"aria-haspopup": "dialog",
					"aria-label": label,
					onClick: open,
					children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dww-letter",
						"aria-hidden": "true",
						children: "W"
					})
				})
			});
		}
		//#endregion
		//#region src/client/hostEntry.ts
		/**
		* Join the host's own workspace UI instead of standing beside it.
		*
		* The shell exposes exactly one seat to a third-party client plugin
		* (`sidebar.footer.action`), and neither the browsing region nor the workspace
		* picker offers one: the "add workspace" control in the Workspaces section
		* header and the "Add workspace…" row in that control's menu are host-private
		* markup. The two entries mounted here are runtime mirrors of those two seats —
		* the shipped control's own `className` is copied (so size, radius, hover and
		* focus are the shipped behaviours rather than lookalikes), the header button is
		* drawn through the same Tooltip primitive the shipped control uses (so its
		* hover bubble is the shipped bubble rather than a native `title` box), and the
		* menu row is a clone of the shipped row (so its icon and item classes come with
		* it).
		*
		* Nothing in the host is patched: no module is wrapped and no service is
		* replaced. Every mount is a plain DOM node whose lifecycle this plugin owns,
		* and every mount falls back to the footer action when its seat is absent (rail
		* sidebar, a release that renames the region, a browser without the menu).
		*
		* Both seats mount late — the header with the Workspaces region, the menu on
		* first open — and both are re-rendered by React underneath us, so each mount is
		* kept in place by an observer plus a slow interval rather than assumed to
		* survive a render.
		*/
		/**
		* The shipped label of the row this menu entry follows, in every locale the
		* shell ships. Matching on the row's text is the only handle available: the
		* menu carries no stable id or data attribute for that item.
		*/
		const HOST_ADD_WORKSPACE_LABELS = ["添加工作区…", "Add workspace…"];
		/** How long the trimmed mode menu is held invisible while the host re-measures it. */
		const PRESET_SETTLE_MS = 80;
		/**
		* Mount the W entry in the Workspaces section header, immediately right of the
		* shipped "Add workspace" control.
		*
		* Discovery walks up from the footer slot (the one element this plugin owns)
		* looking for the section header it is mounted beside, then takes that header's
		* action strip and its last button — the add control. The entry is rendered into
		* a slot appended to the strip, so it inherits the strip's gap and the add
		* control's own class list, and it opens the same Tooltip bubble the add
		* control does.
		*
		* @param home - the footer slot's element, or null when it is not mounted.
		* @param options - the label getter and the dialog opener.
		* @param onSeat - told whenever the seat appears or disappears, so the caller
		*   can retire the footer copy while the header carries the entry.
		* @returns a disposer that removes the button and every observer.
		*/
		function mountHeaderEntry(home, options, onSeat) {
			if (typeof document === "undefined" || typeof window === "undefined" || home === null) return () => {};
			const Observer = window.MutationObserver;
			if (Observer === void 0) return () => {};
			const slot = document.createElement("span");
			slot.className = "dww-header-slot";
			let root = null;
			let drawn = null;
			/** The dialog opener, stable across renders, so a redraw with the same facts is a no-op commit. */
			const open = () => options.open();
			/**
			* Draw (or redraw) the entry with the facts of this pass.
			* @param className - the shipped add control's class list.
			* @param label - the localized entry label, which doubles as the tooltip text.
			*/
			const draw = (className, label) => {
				if (drawn !== null && drawn.className === className && drawn.label === label) return;
				drawn = {
					className,
					label
				};
				if (root === null) root = (0, react_dom_client.createRoot)(slot);
				root.render((0, react.createElement)(HostEntryButton, {
					className,
					label,
					open
				}));
			};
			/**
			* The header's action strip and its last button (the add control), found from
			* the footer slot upwards. A region that is not mounted (or a release whose
			* markup moved) answers null, which the caller reads as "no header seat".
			*/
			const find = () => {
				let node = home.parentElement;
				while (node !== null && node !== document.body) {
					const header = node.querySelector("[class*=\"_sectionHeader\"]");
					if (header !== null) {
						const actions = header.querySelector("[class*=\"_headerActions\"]");
						if (actions === null) return null;
						const add = [...actions.querySelectorAll("button")].filter((button) => !button.classList.contains("dww-header-entry")).at(-1);
						return add === void 0 ? null : {
							actions,
							add
						};
					}
					node = node.parentElement;
				}
				return null;
			};
			let observer = null;
			let observed = null;
			let present = false;
			const seat = (value) => {
				if (present === value) return;
				present = value;
				onSeat(value);
			};
			const ensure = () => {
				const found = find();
				if (found === null) {
					slot.remove();
					seat(false);
					if (observer !== null) {
						observer.disconnect();
						observer = null;
						observed = null;
					}
					return;
				}
				if (slot.parentElement !== found.actions) found.actions.appendChild(slot);
				draw(found.add.className, options.label());
				if (observed !== found.actions) {
					if (observer !== null) observer.disconnect();
					observed = found.actions;
					observer = new Observer(() => ensure());
					observer.observe(observed, { childList: true });
				}
				seat(true);
			};
			ensure();
			let queued = false;
			const schedule = () => {
				if (queued) return;
				queued = true;
				queueMicrotask(() => {
					queued = false;
					ensure();
				});
			};
			const bodyObserver = new Observer(schedule);
			bodyObserver.observe(document.body, {
				childList: true,
				subtree: true
			});
			return () => {
				bodyObserver.disconnect();
				if (observer !== null) observer.disconnect();
				if (root !== null) root.unmount();
				root = null;
				slot.remove();
			};
		}
		/**
		* Add the WSL entry to the workspace picker menu, directly under the shipped
		* "Add workspace…" row.
		*
		* The clone keeps that row's own icon and classes — only the label changes — so
		* the entry is indistinguishable from the shipped row. Clicking it raises the
		* same dialog as the header button; the menu's own click handler closes the
		* menu around it.
		*
		* The same pass trims the mode picker: a WSL session shows only this plugin's
		* `wsl-*` variants, every other session shows only the shipped modes. The host
		* builds the menu with the full list and measures it, so the untrimmed frame is
		* held invisible until the trimmed list has been placed — otherwise the menu
		* flashes above its anchor and jumps below it once the shorter list is measured.
		*
		* @param options - the label getter and the dialog opener.
		* @returns a disposer that stops the observation and removes the injected row.
		*/
		function mountWorkspaceMenuEntry(options) {
			if (typeof document === "undefined" || typeof window === "undefined") return () => {};
			const Observer = window.MutationObserver;
			if (Observer === void 0) return () => {};
			const releasePresets = (menu) => {
				if (menu.hasAttribute("data-dww-presets-ready") || menu.hasAttribute("data-dww-presets-pending")) return;
				menu.setAttribute("data-dww-presets-pending", "");
				document.body.setAttribute("data-dww-presets-pending", "");
				window.setTimeout(() => {
					document.body.removeAttribute("data-dww-presets-pending");
					if (!menu.isConnected) return;
					menu.setAttribute("data-dww-presets-ready", "");
				}, PRESET_SETTLE_MS);
			};
			const filterPresets = (menu, buttons) => {
				if (buttons.length === 0) {
					if (menu.querySelector("[class*=\"_itemName\"]") !== null) releasePresets(menu);
					return;
				}
				const rows = [...buttons].map((button) => ({
					button,
					name: (button.querySelector("[class*=\"_itemName\"]")?.textContent ?? "").trim(),
					checked: button.querySelector("[class*=\"_check\"]") !== null
				}));
				if (!rows.some((row) => row.name !== "")) {
					releasePresets(menu);
					return;
				}
				const selected = rows.find((row) => row.checked);
				if (selected === void 0) {
					releasePresets(menu);
					return;
				}
				if (options.untrim?.() === true) {
					releasePresets(menu);
					return;
				}
				const wslSelected = /^WSL\b/i.test(selected.name);
				if (wslSelected && !rows.some((row) => row !== selected && /^WSL\b/i.test(row.name))) {
					releasePresets(menu);
					return;
				}
				const wslOnly = wslSelected;
				for (const row of rows) {
					const wrap = row.button.parentElement;
					if (wrap === null) continue;
					const matches = /^WSL\b/i.test(row.name) === wslOnly;
					wrap.style.display = matches ? "" : "none";
					row.button.disabled = !matches;
				}
				releasePresets(menu);
			};
			const sync = () => {
				for (const menu of document.querySelectorAll("[role=\"menu\"]")) {
					const buttons = menu.querySelectorAll("button[role=\"menuitem\"]");
					let addWrap = null;
					for (const button of buttons) {
						const text = (button.querySelector("[class*=\"_itemLabel\"]")?.textContent ?? button.textContent ?? "").trim();
						if (HOST_ADD_WORKSPACE_LABELS.includes(text)) {
							addWrap = button.parentElement;
							break;
						}
					}
					if (addWrap !== null) {
						const label = options.label();
						let entry = menu.querySelector("[data-dww-menu-entry]");
						if (entry === null) {
							entry = addWrap.cloneNode(true);
							entry.setAttribute("data-dww-menu-entry", "");
							const created = entry.querySelector("button[role=\"menuitem\"]");
							if (created !== null) {
								created.removeAttribute("aria-keyshortcuts");
								created.addEventListener("click", () => options.open());
							}
						}
						const labelSpan = entry.querySelector("button[role=\"menuitem\"]")?.querySelector("[class*=\"_itemLabel\"]") ?? null;
						if (labelSpan !== null && labelSpan.textContent !== label) labelSpan.textContent = label;
						if (entry.parentElement === null || entry.previousElementSibling !== addWrap) addWrap.after(entry);
					}
					filterPresets(menu, buttons);
				}
			};
			/**
			* The hero workspace picker's menu is anchored by rect, so its trigger chip
			* sits outside the menu's root. The host closes the menu on an outside
			* pointerdown and the chip's click then toggles it open again, so a second
			* click could never close it. Keep that one press from reaching the outside
			* handler; the chip's click still closes the menu.
			*/
			const keepWorkspaceToggle = (event) => {
				const target = event.target;
				if (target === null || typeof target.closest !== "function") return;
				if (target.closest("button[aria-haspopup=\"menu\"][aria-expanded=\"true\"][class*=\"_workspace\"]") === null) return;
				event.stopPropagation();
			};
			for (const stale of document.querySelectorAll("[data-dww-menu-entry]")) stale.remove();
			document.addEventListener("pointerdown", keepWorkspaceToggle, true);
			const observer = new Observer(sync);
			observer.observe(document.body, {
				childList: true,
				subtree: true
			});
			sync();
			return () => {
				document.removeEventListener("pointerdown", keepWorkspaceToggle, true);
				observer.disconnect();
				for (const stale of document.querySelectorAll("[data-dww-menu-entry]")) stale.remove();
			};
		}
		//#endregion
		//#region src/client/help.tsx
		/**
		* Split one dictionary entry into its bullet lines.
		* @param value - the multi-line dictionary string.
		* @returns the non-empty lines, trimmed.
		*/
		function bullets(value) {
			return value.split("\n").map((line) => line.trim()).filter((line) => line !== "");
		}
		/** One titled section of the panel. */
		function Section({ title, children }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "dww-help-section",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
					className: "dww-help-title",
					children: title
				}), children]
			});
		}
		/**
		* Render the help panel shown behind the dialog's "?" button.
		* @param props - translate function plus the host's self-description.
		*/
		function WslHelp({ t, description }) {
			const releases = description?.releases ?? [];
			const version = description === null ? t("help.compat.unknown") : `${t("help.compat.versionLabel")} v${description.version}`;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dww-help",
				role: "region",
				"aria-label": t("help.button"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
						className: "dww-help-greeting",
						children: [
							t("help.greeting"),
							" ",
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
								className: "dww-help-link",
								href: "https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace",
								target: "_blank",
								rel: "noreferrer",
								children: t("help.greeting.repo")
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(Section, {
						title: t("help.compat.title"),
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dww-help-meta",
								children: version
							}),
							releases.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "dww-help-chips",
								children: releases.map((entry) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dww-help-chip",
									children: entry.id
								}, entry.id))
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
								className: "dww-help-list",
								children: bullets(t("help.compat.body")).map((line) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: line }, line))
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Section, {
						title: t("help.news.title"),
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
							className: "dww-help-list",
							children: bullets(t("help.news.body")).map((line) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: line }, line))
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Section, {
						title: t("help.usage.title"),
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
							className: "dww-help-list",
							children: bullets(t("help.usage.body")).map((line) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: line }, line))
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Section, {
						title: t("help.known.title"),
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
							className: "dww-help-list dww-help-list--known",
							children: bullets(t("help.known.body")).map((line) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", { children: line }, line))
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dww-help-footer",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
							className: "dww-help-link",
							href: "https://www.npmjs.com/package/dsh-wsl-workspace",
							target: "_blank",
							rel: "noreferrer",
							children: t("help.footer.npm")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("a", {
							className: "dww-help-link",
							href: "https://github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace",
							target: "_blank",
							rel: "noreferrer",
							children: t("help.footer.repo")
						})]
					})
				]
			});
		}
		//#endregion
		//#region src/client/WslConnectionStatus.tsx
		/** Re-check whenever the selected distribution or Linux user changes. */
		function WslConnectionStatus({ distro, username, t }) {
			const selectedDistro = distro.trim();
			const selectedUser = username.trim();
			const target = (0, react.useMemo)(() => ({
				distro: selectedDistro,
				username: selectedUser
			}), [selectedDistro, selectedUser]);
			const currentTarget = (0, react.useRef)(target);
			currentTarget.current = target;
			const requestSequence = (0, react.useRef)(0);
			const previousDistro = (0, react.useRef)("");
			const [result, setResult] = (0, react.useState)(null);
			const [expanded, setExpanded] = (0, react.useState)(false);
			const anchor = (0, react.useRef)(null);
			const validUsername = selectedUser === "" || isValidWslUsername(selectedUser);
			const canCheck = selectedDistro !== "" && validUsername;
			const connection = result?.target === target ? result.status : canCheck ? "checking" : "idle";
			const reason = result?.target === target ? result.reason : void 0;
			async function checkConnection() {
				if (!canCheck) return;
				const request = ++requestSequence.current;
				setResult({
					target,
					status: "checking"
				});
				try {
					const answer = await wslConnectionCheck(target.distro, target.username);
					if (request !== requestSequence.current || currentTarget.current !== target) return;
					setResult({
						target,
						status: answer.status,
						reason: answer.reason
					});
				} catch {
					if (request !== requestSequence.current || currentTarget.current !== target) return;
					setResult({
						target,
						status: "failed",
						reason: "connection-failed"
					});
				}
			}
			(0, react.useEffect)(() => {
				const distroChanged = previousDistro.current !== target.distro;
				previousDistro.current = target.distro;
				const delay = !distroChanged && target.username !== "" ? 300 : 0;
				let timer;
				if (canCheck) {
					if (delay === 0) checkConnection();
					else timer = setTimeout(() => {
						checkConnection();
					}, delay);
				}
				return () => {
					clearTimeout(timer);
					requestSequence.current += 1;
				};
			}, [target]);
			(0, react.useEffect)(() => {
				if (!expanded) return;
				const outside = (event) => {
					if (anchor.current !== null && !anchor.current.contains(event.target)) setExpanded(false);
				};
				document.addEventListener("mousedown", outside);
				return () => document.removeEventListener("mousedown", outside);
			}, [expanded]);
			const statusText = t(`connection.status.${!validUsername ? "invalid-user" : connection === "idle" ? "idle" : connection === "failed" && reason !== void 0 ? reason : connection}`);
			const targetText = `${target.distro || t("connection.noDistro")} · ${target.username || t("connection.defaultUser")}`;
			const escape = (event) => {
				if (event.key === "Escape" && expanded) {
					event.stopPropagation();
					setExpanded(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dww-connection",
				ref: anchor,
				onKeyDown: escape,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					className: "dww-connection-chip",
					"data-state": connection,
					title: `${targetText}: ${statusText}`,
					"aria-expanded": expanded,
					"aria-haspopup": "dialog",
					onClick: () => setExpanded((value) => !value),
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dww-connection-dot",
							"aria-hidden": "true"
						}),
						t("connection.chip"),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dww-connection-caret",
							"aria-hidden": "true",
							children: "▾"
						})
					]
				}), expanded ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
					className: "dww-connection-panel",
					role: "dialog",
					"aria-label": t("connection.title"),
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dww-connection-title",
							children: t("connection.title")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dww-connection-target",
							children: targetText
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dww-connection-row",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "dww-connection-status",
								"data-state": connection,
								role: "status",
								"aria-live": "polite",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dww-connection-dot",
									"aria-hidden": "true"
								}), statusText]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								className: "dww-check-btn dww-connection-check",
								type: "button",
								disabled: !canCheck || connection === "checking",
								onClick: () => {
									checkConnection();
								},
								children: t(connection === "checking" ? "connection.checking" : connection === "failed" ? "connection.retry" : "connection.check")
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dww-connection-note",
							children: t("connection.hint")
						})
					]
				}) : null]
			});
		}
		//#endregion
		//#region src/client/AddWslWorkspace.tsx
		/**
		* Build the Linux child path one level below a parent, for the breadcrumb/
		* browse drill.
		* @param parent - the currently listed absolute path (`/` for root).
		* @param name - the child directory name.
		* @returns the child's absolute Linux path.
		*/
		function dirChildPath(parent, name) {
			return parent === "/" ? `/${name}` : `${parent}/${name}`;
		}
		/** A tiny inline terminal glyph for the dialog's directory rows. */
		function WslGlyph({ size = 16 }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				"aria-hidden": "true",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
						x: "2.5",
						y: "4.5",
						width: "19",
						height: "15",
						rx: "2.5",
						stroke: "currentColor",
						strokeWidth: "1.6"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
						d: "M6 9l3.2 2.6L6 14",
						stroke: "currentColor",
						strokeWidth: "1.6",
						strokeLinecap: "round",
						strokeLinejoin: "round"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
						d: "M12 14h5",
						stroke: "currentColor",
						strokeWidth: "1.6",
						strokeLinecap: "round"
					})
				]
			});
		}
		/**
		* The "Add WSL workspace…" footer action and its dialog.
		* @param props - owner share + injected face.
		*/
		function AddWslWorkspace({ wide, t, describe, checkPreset, listDistros, listDir, check, createWorkspace, sessionSwitchable }) {
			const [open, setOpen] = (0, react.useState)(false);
			const [opening, setOpening] = (0, react.useState)(false);
			const [presetError, setPresetError] = (0, react.useState)(null);
			const [ready, setReady] = (0, react.useState)(false);
			const [distros, setDistros] = (0, react.useState)([]);
			const [distro, setDistro] = (0, react.useState)("");
			const [pathInput, setPathInput] = (0, react.useState)("/home/");
			const [username, setUsername] = (0, react.useState)("");
			const [listing, setListing] = (0, react.useState)(null);
			const [browsePath, setBrowsePath] = (0, react.useState)("/");
			const [browsing, setBrowsing] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(null);
			const [busy, setBusy] = (0, react.useState)(false);
			const [helpOpen, setHelpOpen] = (0, react.useState)(false);
			const [selfDescription, setSelfDescription] = (0, react.useState)(null);
			const browseSeq = (0, react.useRef)(0);
			const browseFailed = (0, react.useRef)(false);
			const homeRef = (0, react.useRef)(null);
			const openRef = (0, react.useRef)(() => {});
			const labelRef = (0, react.useRef)("");
			const switchableRef = (0, react.useRef)(() => false);
			labelRef.current = t("action.entry");
			switchableRef.current = sessionSwitchable;
			(0, react.useEffect)(() => {
				openRef.current = () => setOpen(true);
			});
			const [headerSeat, setHeaderSeat] = (0, react.useState)(false);
			(0, react.useEffect)(() => {
				if (!wide) {
					setHeaderSeat(false);
					return;
				}
				return mountHeaderEntry(homeRef.current, {
					label: () => labelRef.current,
					open: () => openRef.current()
				}, setHeaderSeat);
			}, [wide]);
			(0, react.useEffect)(() => mountWorkspaceMenuEntry({
				label: () => labelRef.current,
				open: () => openRef.current(),
				untrim: () => switchableRef.current()
			}), []);
			const refreshBrowse = async (root, targetDistro, signal) => {
				const seq = ++browseSeq.current;
				setBrowsing(true);
				setBrowsePath(root);
				try {
					const value = await listDir(targetDistro, root, signal);
					if (seq === browseSeq.current) {
						setListing(value);
						if (browseFailed.current) {
							browseFailed.current = false;
							setError((previous) => previous === t("error.loadDir") ? null : previous);
						}
					}
				} catch {
					if (seq === browseSeq.current) {
						setListing(null);
						browseFailed.current = true;
						setError((previous) => previous ?? t("error.loadDir"));
					}
				} finally {
					if (seq === browseSeq.current) setBrowsing(false);
				}
			};
			/**
			* The whole "open the dialog" pass: preset health, distro list, and the default browse root.
			*
			* Extracted from the open effect so **Retry can re-run it** (issue #44 §6, `T8`). It used to be an
			* inline `useEffect([open])` body, which left Retry with nothing to call but `setError(null)` — the
			* button cleared the message and the stale answer stayed, so the dialog reported the same failure
			* it had just been asked to re-check. A Retry that does not retry is worse than no button, because
			* it looks like the answer was refreshed.
			*
			* @param signal - cancels requests and ignores late responses on retry or close.
			*/
			const runOpenPass = (signal) => {
				describe(signal).then((value) => {
					if (!signal.aborted) setSelfDescription(value);
				}).catch(() => {
					if (!signal.aborted) setSelfDescription(null);
				});
				setOpening(true);
				setReady(false);
				setPresetError(null);
				(async () => {
					let presetIssue;
					try {
						presetIssue = await checkPreset(signal);
					} catch (error) {
						presetIssue = error instanceof Error ? error.message : t("error.presetMissing");
					}
					if (signal.aborted) return;
					setPresetError(presetIssue || null);
					let names;
					try {
						names = await listDistros(signal);
					} catch {
						if (signal.aborted) return;
						setOpening(false);
						setError(t("error.loadDistros"));
						return;
					}
					if (signal.aborted) return;
					setDistros(names);
					const first = names.includes(distro) ? distro : names[0] ?? "";
					setDistro(first);
					setOpening(false);
					setReady(first !== "" && !presetIssue);
					setBrowsing(first !== "");
					if (first !== "") refreshBrowse(first === distro ? browsePath : "/", first, signal);
				})();
			};
			const [retrySeq, setRetrySeq] = (0, react.useState)(0);
			(0, react.useEffect)(() => {
				if (!open) return;
				const controller = new AbortController();
				setError(null);
				runOpenPass(controller.signal);
				return () => {
					controller.abort();
					browseSeq.current++;
				};
			}, [open, retrySeq]);
			(0, react.useEffect)(() => {
				if (!open) return;
				const onKey = (event) => {
					if (event.key === "Escape" && !busy) setOpen(false);
				};
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [open, busy]);
			const trigger = /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
				ref: homeRef,
				type: "button",
				className: wide ? "dww-action dww-action--wide" : "dww-action dww-action--rail",
				title: t("action.title"),
				"aria-label": t("action.title"),
				"aria-hidden": open || headerSeat || void 0,
				hidden: headerSeat && wide,
				tabIndex: open ? -1 : void 0,
				onClick: () => setOpen(true),
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: "dww-letter",
					"aria-hidden": "true",
					children: "W"
				}), wide ? t("action.add") : null]
			});
			if (!open) return trigger;
			const onDrill = (name) => {
				const next = dirChildPath(listing?.path ?? browsePath, name);
				setPathInput(next);
				refreshBrowse(next, distro);
			};
			const onUp = () => {
				const parent = listing?.parent ?? null;
				if (parent === null) return;
				setPathInput(parent);
				refreshBrowse(parent, distro);
			};
			const onDistroChange = (value) => {
				setDistro(value);
				refreshBrowse(browsePath, value);
			};
			const onCheck = async () => {
				const path = normalizeLinuxPath(pathInput);
				setError(null);
				if (!isAbsoluteLinuxPath(path) || path === "/") {
					setError(t("error.invalidPath"));
					return;
				}
				let facts;
				try {
					facts = await check(distro, path);
				} catch {
					setError(t("error.pathNotFound"));
					return;
				}
				if (!facts.exists || !facts.isDirectory) {
					setError(t("error.pathNotFound"));
					return;
				}
				refreshBrowse(path, distro);
			};
			const onConfirm = async () => {
				if (!ready || busy || opening) return;
				const path = normalizeLinuxPath(pathInput);
				setError(null);
				if (!isAbsoluteLinuxPath(path) || path === "/") {
					setError(t("error.invalidPath"));
					return;
				}
				const user = username.trim();
				if (user !== "" && !isValidWslUsername(user)) {
					setError(t("error.invalidUsername"));
					return;
				}
				setBusy(true);
				try {
					let facts;
					try {
						facts = await check(distro, path);
					} catch {
						setError(t("error.pathNotFound"));
						return;
					}
					if (!facts.exists || !facts.isDirectory) {
						setError(t("error.pathNotFound"));
						return;
					}
					const failure = await createWorkspace(path, user, distro);
					if (failure !== void 0) {
						setError(failure);
						return;
					}
					setOpen(false);
				} finally {
					setBusy(false);
				}
			};
			const children = (listing?.entries.filter((entry) => entry.kind === "directory") ?? []).map((entry) => entry.name);
			const maskClick = () => {
				if (!busy) setOpen(false);
			};
			const listScroll = () => {};
			const dialog = /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dww-overlay",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "dww-overlay-mask",
					onClick: maskClick
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dww-card",
					role: "dialog",
					"aria-modal": "true",
					"aria-label": t("dialog.title"),
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dww-header",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
									className: "dww-title",
									children: t("dialog.title")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)(WslConnectionStatus, {
									distro,
									username,
									t
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dww-help-btn",
									title: t("help.button"),
									"aria-label": t("help.button"),
									"aria-pressed": helpOpen,
									onClick: () => setHelpOpen((value) => !value),
									children: "?"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dww-close",
									"aria-label": t("dialog.cancel"),
									onClick: maskClick,
									children: "✕"
								})
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dww-body",
							children: helpOpen ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(WslHelp, {
								t,
								description: selfDescription
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
								presetError || error ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dww-error",
									children: [presetError || error, /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "dww-retry",
										onClick: () => setRetrySeq((sequence) => sequence + 1),
										children: t("dialog.retry")
									})]
								}) : null,
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dww-field",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: "dww-field-label",
										htmlFor: "dww-distro",
										children: t("dialog.distro")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
										id: "dww-distro",
										className: "dww-select",
										value: distro,
										disabled: opening || busy,
										onChange: (event) => onDistroChange(event.target.value),
										children: distros.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: "",
											children: opening ? t("dialog.loading") : ""
										}) : distros.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
											value: name,
											children: name
										}, name))
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dww-field",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: "dww-field-label",
										htmlFor: "dww-path",
										children: t("dialog.path")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dww-input-row",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: "dww-path",
											className: "dww-input",
											value: pathInput,
											placeholder: t("dialog.pathPlaceholder"),
											disabled: opening || busy,
											onChange: (event) => setPathInput(event.target.value)
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: "dww-check-btn",
											disabled: opening || busy,
											onClick: () => void onCheck(),
											children: t("dialog.check")
										})]
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dww-field",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: "dww-field-label",
										htmlFor: "dww-username",
										children: t("dialog.username")
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										id: "dww-username",
										className: "dww-input",
										value: username,
										placeholder: t("dialog.usernamePlaceholder"),
										disabled: opening || busy,
										autoComplete: "off",
										spellCheck: false,
										onChange: (event) => setUsername(event.target.value)
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "dww-feedback",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "dww-breadcrumb",
										children: browsePath
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dww-dirlist",
										onScroll: listScroll,
										children: [browsing ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dww-dir-empty",
											children: t("dialog.loading")
										}) : listing?.parent !== null && listing !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
											type: "button",
											className: "dww-dir-row dww-dir-row--up",
											onClick: onUp,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(WslGlyph, { size: 14 }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("dialog.upLevel") })]
										}) : null, !browsing && children.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
											className: "dww-dir-empty",
											children: t("dialog.browseEmpty")
										}) : children.map((name) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
											type: "button",
											className: "dww-dir-row",
											onClick: () => onDrill(name),
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(WslGlyph, { size: 14 }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: name })]
										}, name))]
									})]
								})
							] })
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dww-actions",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dww-btn",
								disabled: busy,
								onClick: maskClick,
								children: t("dialog.cancel")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dww-btn dww-btn--primary",
								disabled: busy || opening || !ready,
								onClick: () => void onConfirm(),
								children: busy ? t("dialog.loading") : t("dialog.confirm")
							})]
						})
					]
				})]
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [trigger, dialog] });
		}
		//#endregion
		//#region src/client/notice.tsx
		/**
		* The plugin's own transient notice — the light receipt the exits and the
		* creation flow need.
		*
		* It renders through the shell's **own** `Toast` primitive (the same component
		* the workspace browser uses for "Session archived" and "Copy failed"), mounted
		* on the host's overlay seat (`shell.overlay`, a `list` slot and the documented
		* place for a surface of one's own). An earlier build drew its own card here and
		* guessed at the shell's colour tokens; on screen that came out as text with no
		* plate under it. Nothing is styled here now — the tone, the plate, the hold and
		* the dismissal all belong to the host.
		*
		* Why a notice at all: the workspace browser's own notices (`RowToast`) are a
		* closed set of kinds raised by its internal store, and the `workspace.toast`
		* dispatcher only renders while one of those is on screen, so a third-party
		* bundle cannot push a kind into it.
		* @module dsh-wsl-workspace/client/notice
		*/
		/** How long each level holds, in the shell's own `holdMs` currency. */
		const HOLD_MS = 5e3;
		const ERROR_HOLD_MS = 9e3;
		let current = null;
		let sequence = 0;
		const listeners = /* @__PURE__ */ new Set();
		/** Tell every subscriber the notice changed. */
		function emit() {
			for (const listener of listeners) listener();
		}
		/**
		* Put a notice on screen, replacing whatever was there.
		* @param level - `error` for a refusal, `info` for a receipt.
		* @param title - short line naming what happened.
		* @param body - the detail, including the host's own words when it refused.
		*/
		function raiseWslNotice(level, title, body) {
			current = {
				id: ++sequence,
				level,
				title,
				body
			};
			emit();
		}
		/**
		* Take a notice down, but only the one named — a newer notice must survive the
		* older one's hold.
		* @param id - the notice whose hold expired.
		*/
		function dismissWslNotice(id) {
			if (current === null || current.id !== id) return;
			current = null;
			emit();
		}
		/** The notice on screen, or none. */
		function peekWslNotice() {
			return current;
		}
		/**
		* Observe notice changes.
		* @param listener - called whenever the notice appears, changes or leaves.
		* @returns the unsubscribe.
		*/
		function subscribeWslNotice(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}
		/**
		* The `shell.overlay` entry that shows the notice.
		* @returns the shell's toast, or nothing while no notice is on screen.
		*/
		function WslNoticeOverlay() {
			const [notice, setNotice] = (0, react.useState)(peekWslNotice());
			(0, react.useEffect)(() => subscribeWslNotice(() => setNotice(peekWslNotice())), []);
			if (notice === null) return null;
			const text = notice.body === "" ? notice.title : `${notice.title}：${notice.body}`;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Toast, {
				text,
				tone: notice.level === "error" ? "danger" : "success",
				holdMs: notice.level === "error" ? ERROR_HOLD_MS : HOLD_MS,
				onDone: () => {
					dismissWslNotice(notice.id);
				}
			}, notice.id);
		}
		//#endregion
		//#region src/client/workspaceMenuExit.ts
		/**
		* The workspace's own exit from the WSL world, mirrored into the host's workspace menu.
		*
		* This is the **workspace** half of issue #129's answer: clear the registration
		* itself, so sessions created afterwards are never WSL candidates. The session
		* half has a documented seat (`./sessionMenuExit.tsx`); this one does not. The
		* workspace row's menu is built by the host from a private `items` array
		* (`rename`, `delete.workspace`) handed to ui-primitives' `Menu`, and the
		* browsing region exposes no entry point for it — so the row is mirrored the way
		* the header control and the picker row already are (see `./hostEntry.ts`).
		*
		* Which row the open menu belongs to is *not* guessed from text: the host marks
		* the row whose menu is open with its `menuOpen` class and gives every workspace
		* row a `data-row-key="workspace:<workspaceId>"`. That pair is the target, and
		* the entry is drawn only when the id resolves to a path the plugin's own store
		* carries. No title matching, so a renamed workspace and a duplicated name both
		* land on the right registration.
		* @module dsh-wsl-workspace/client/workspaceMenuExit
		*/
		/** The shipped row this entry follows, in every locale the shell ships. */
		const WORKSPACE_ANCHOR_LABELS = ["删除工作区", "Delete workspace"];
		/** The attribute marking the mirrored row; its value is the registration to clear. */
		const EXIT_ATTRIBUTE = "data-dww-ws-exit";
		/**
		* Which mount drew the row. A page can hold more than one plugin instance (a
		* hot reload, two windows over one DOM in a test), and two instances that
		* disagree about whether a workspace is registered would otherwise each undo the
		* other's row on every mutation — a loop no user needs to see.
		*/
		const EXIT_OWNER_ATTRIBUTE = "data-dww-ws-owner";
		let mountSequence = 0;
		/**
		* Read a menu row's visible label, preferring the shell's own name span because
		* a row may carry a shortcut hint beside it.
		* @param button - the shipped row.
		* @returns the trimmed label text.
		*/
		function rowLabel(button) {
			return (button.querySelector("[class*=\"_itemName\"]")?.textContent ?? button.querySelector("[class*=\"_itemLabel\"]")?.textContent ?? button.textContent ?? "").trim();
		}
		/**
		* The workspace whose row menu is open, from that row's own `data-row-key`.
		* @param root - the document to search.
		* @returns the workspace id, or null when the shell's markup is not this shape.
		*/
		function openWorkspaceId(root) {
			const key = root.querySelector("[class*=\"projectRow\"][class*=\"menuOpen\"]")?.getAttribute("data-row-key");
			if (key === void 0 || key === null || !key.startsWith("workspace:")) return null;
			const id = key.slice(10);
			return id === "" ? null : id;
		}
		/** React roots this mirror opens inside host markup, so a removed row unmounts its icon. */
		const iconRoots = /* @__PURE__ */ new WeakMap();
		/**
		* Fill an icon cell with the shell's own glyph.
		* @param cell - an empty element standing where the shipped row's `<svg>` was.
		*/
		function mountIcon(cell) {
			const root = (0, react_dom_client.createRoot)(cell);
			iconRoots.set(cell, root);
			root.render((0, react.createElement)(_deepseek_ai_dsh_client_ui_primitives.IconRightUpOutlineRegular));
		}
		/**
		* Take a mirrored row out of the menu, releasing the icon root it owns.
		* @param row - the row element, or nothing when none was drawn.
		*/
		function dropRow(row) {
			if (row === null || row === void 0) return;
			for (const cell of row.querySelectorAll(".dww-menu-icon")) {
				const root = iconRoots.get(cell);
				if (root !== void 0) {
					root.unmount();
					iconRoots.delete(cell);
				}
			}
			row.remove();
		}
		/**
		* Clone the shipped delete row into a mirror of our own, label and icon replaced.
		* The clone keeps the shipped wrapper and class list, so the entry inherits the
		* row geometry, hover and focus the host's own rows have.
		* @param anchor - the shipped row this entry follows.
		* @param text - the label to draw.
		* @param owner - the mount that is drawing it.
		* @returns the cloned row element and its button, already inserted after the anchor.
		*/
		function cloneRow(anchor, text, owner) {
			const parent = anchor.parentElement;
			const source = parent === null || parent.getAttribute("role") === "menu" ? anchor : parent;
			const row = source.cloneNode(true);
			const button = row.tagName === "BUTTON" ? row : row.querySelector("button[role=\"menuitem\"]");
			if (button === null) return null;
			row.setAttribute(EXIT_ATTRIBUTE, "");
			row.setAttribute(EXIT_OWNER_ATTRIBUTE, owner);
			button.setAttribute("role", "menuitem");
			button.removeAttribute("aria-keyshortcuts");
			for (const icon of [...button.querySelectorAll("svg")]) {
				const cell = document.createElement("span");
				cell.className = "dww-menu-icon";
				icon.replaceWith(cell);
				mountIcon(cell);
			}
			const label = button.querySelector("[class*=\"_itemName\"]") ?? button.querySelector("[class*=\"_itemLabel\"]");
			if (label === null) button.textContent = text;
			else label.textContent = text;
			source.after(row);
			return {
				row,
				button
			};
		}
		/**
		* Keep the workspace menu's exit row in place. An observer plus a slow interval,
		* because the host re-renders its menu underneath us.
		* @param options - label, target probe and the un-registration action.
		* @returns a disposer that stops the observation and drops the mirrored rows.
		*/
		function mountWorkspaceMenuExit(options) {
			if (typeof document === "undefined" || typeof window === "undefined") return () => {};
			const Observer = window.MutationObserver;
			if (Observer === void 0) return () => {};
			const owner = String(++mountSequence);
			const sync = () => {
				for (const menu of [...document.querySelectorAll("[role=\"menu\"]")]) {
					const drawn = menu.querySelector(`[${EXIT_ATTRIBUTE}]`);
					if (drawn !== null && drawn.getAttribute(EXIT_OWNER_ATTRIBUTE) !== owner) continue;
					const anchor = [...menu.querySelectorAll("button[role=\"menuitem\"]")].find((button) => WORKSPACE_ANCHOR_LABELS.includes(rowLabel(button)));
					if (anchor === void 0) {
						dropRow(drawn);
						continue;
					}
					const workspaceId = openWorkspaceId(document);
					const path = workspaceId === null ? void 0 : options.registeredPath(workspaceId);
					if (path === void 0) {
						dropRow(drawn);
						continue;
					}
					let row = drawn;
					let button = drawn === null ? null : drawn.tagName === "BUTTON" ? drawn : drawn.querySelector("button[role=\"menuitem\"]");
					if (row === null || button === null) {
						const cloned = cloneRow(anchor, options.label(), owner);
						if (cloned === null) continue;
						row = cloned.row;
						button = cloned.button;
						cloned.button.addEventListener("click", () => {
							const target = cloned.row.getAttribute(EXIT_ATTRIBUTE);
							if (target === null || target === "") return;
							options.onExit(target).then((message) => {
								if (message !== void 0) {
									raiseWslNotice("error", options.failedTitle(), message);
									return;
								}
								raiseWslNotice("info", options.doneTitle(), options.doneBody(target));
							});
						});
					}
					row.setAttribute(EXIT_ATTRIBUTE, path);
				}
			};
			let observer = null;
			try {
				observer = new Observer(sync);
				observer.observe(document.body, {
					childList: true,
					subtree: true
				});
			} catch {
				observer = null;
			}
			const timer = window.setInterval(sync, 1e3);
			sync();
			return () => {
				observer?.disconnect();
				window.clearInterval(timer);
				for (const stale of [...document.querySelectorAll(`[${EXIT_OWNER_ATTRIBUTE}="${owner}"]`)]) dropRow(stale);
			};
		}
		//#endregion
		//#region src/client/styles.ts
		/**
		* Third-party stylesheet injection for the WSL workspace UI (the plugin
		* builds no CSS bundle, so styles are injected as one idempotent `<style>`).
		* Colors derive exclusively from the `--dsw-*` design tokens.
		*/
		const STYLE_TAG_DATA_ATTRIBUTE = "data-plugin=\"dsh-wsl-workspace\"";
		const STYLES = `
/* Sidebar-foot icon action beside Settings (28px round in the wide sidebar,
   36px round in the rail), matching the shell's icon-button language. */
.dww-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: 50%;
  padding: 0;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
  transition:
    background-color 120ms var(--dsw-ease-in-out, ease-in-out),
    color 120ms var(--dsw-ease-in-out, ease-in-out);
}
.dww-action:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-secondary);
}
.dww-action:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-pressed, var(--dsw-alias-interactive-bg-hover));
}
.dww-action:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}
.dww-action:disabled { cursor: default; opacity: 0.6; }
.dww-action--rail {
  width: 36px;
  height: 36px;
}
/* Same box as the shell's own footer actions: the base rule's 50% radius resolves per axis,
   so a wide box needs the length restated or it draws an ellipse. */
.dww-action--wide {
  flex: 0 0 auto;
  width: 100%;
  height: 42px;
  padding: 0 10px 0 8px;
  justify-content: flex-start;
  border-radius: 12px;
  font-size: 14px;
  line-height: 22px;
  white-space: nowrap;
}
/* The base rule is the dimmed rail tone. */
.dww-action--rail,
.dww-action--wide { color: var(--dsw-alias-label-primary); }
.dww-action svg { flex: none; }

/* The W letter mark of the sidebar action (sized for wide/rail buttons). */
.dww-letter {
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.02em;
  user-select: none;
}
.dww-action--rail .dww-letter { font-size: 17px; }
/* The neighbours start their label at 8 + 16 + 8; a 16px box centres the W on that line. */
.dww-action--wide .dww-letter {
  flex: none;
  width: 16px;
  margin-right: 8px;
  text-align: center;
}

/* Full-viewport overlay + centered card (mirrors the platform Mask/Dialog). */
.dww-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}
.dww-overlay-mask {
  position: absolute;
  inset: 0;
  background: var(--dsw-alias-bg-mask-1);
  backdrop-filter: var(--dsw-mask-blur);
}
.dww-card {
  position: relative;
  z-index: 1;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: min(440px, 100%);
  max-height: min(640px, 90vh);
  padding: 0 0 20px;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-inverted);
  border-radius: 16px;
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: var(--dsw-shadow-lv3);
  font-family: var(--dsw-font-family);
}
.dww-header {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 18px 20px 12px;
}
.dww-title {
  flex: 1;
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.dww-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
}
.dww-close:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dww-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 0 20px;
  overflow: auto;
}
.dww-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.dww-field-label {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dww-select {
  box-sizing: border-box;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
}
.dww-input-row { display: flex; gap: 8px; align-items: center; }
.dww-input {
  box-sizing: border-box;
  flex: 1;
  height: 36px;
  min-width: 0;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
}
.dww-input:focus, .dww-select:focus {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.dww-check-btn {
  flex: none;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font-size: 12px;
}
.dww-check-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dww-check-btn:disabled { cursor: default; }

/* Directory browse list. */
.dww-dirlist {
  display: flex;
  flex-direction: column;
  gap: 2px;
  box-sizing: border-box;
  min-height: 120px;
  max-height: 200px;
  padding: 4px;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-3);
}
.dww-feedback {
  /* The browse block: the path above the listing, as one visual group. It carried a class in
     AddWslWorkspace.tsx and no rule here, so the breadcrumb sat flush against the list box with
     nothing tying them together — the two read as unrelated rows rather than as one path-and-tree
     control. The listing keeps its own border (.dww-dirlist below); this only groups them. */
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.dww-breadcrumb {
  padding: 0 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.dww-dir-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font-size: 13px;
  text-align: left;
}
.dww-dir-row:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dww-dir-row:disabled { cursor: default; color: var(--dsw-alias-label-tertiary); }
.dww-dir-row--up { color: var(--dsw-alias-label-secondary); }
.dww-dir-row svg { flex: none; color: var(--dsw-alias-label-tertiary); }
.dww-dir-empty {
  padding: 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

/* Error strip. */
.dww-error {
  box-sizing: border-box;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--dsw-alias-state-error-primary);
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}
.dww-retry {
  margin-left: 6px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-state-business-primary);
  cursor: pointer;
  font-size: 12px;
  text-decoration: underline;
}

/* Dialog footer actions. */
.dww-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 14px 20px 0;
}
.dww-btn {
  height: 36px;
  padding: 0 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
  font-size: 14px;
}
.dww-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dww-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}
.dww-btn--primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.dww-btn:disabled { cursor: default; opacity: 0.6; }
/* Help panel behind the dialog's "?" button. */
.dww-help-btn {
  flex: none;
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
}
.dww-help-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dww-help-btn[aria-pressed='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.dww-help {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: 52vh;
  overflow-y: auto;
  padding-right: 4px;
}
.dww-help-section { display: flex; flex-direction: column; gap: 6px; }
.dww-help-greeting {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-interactive-bg-hover);
  font-size: 13px;
  line-height: 1.5;
  color: var(--dsw-alias-label-primary);
}
.dww-help-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.dww-help-meta { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.dww-help-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.dww-help-chip {
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.dww-help-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary);
}
.dww-help-list--known { color: var(--dsw-alias-label-primary); }
/* A connection pill beside the title; the panel identifies the selected WSL target. */
.dww-connection { flex: none; display: flex; }
.dww-connection-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.dww-connection-chip:hover, .dww-connection-chip[aria-expanded='true'] { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.dww-connection-caret { font-size: 10px; opacity: 0.7; }
.dww-connection-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-tertiary); }
[data-state='checking'] > .dww-connection-dot { background: var(--dsw-alias-state-warn-primary); }
[data-state='connected'] > .dww-connection-dot { background: var(--dsw-alias-state-success-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-success-primary) 25%, transparent); }
[data-state='failed'] > .dww-connection-dot { background: var(--dsw-alias-state-error-primary); }
.dww-connection-panel {
  position: absolute;
  z-index: 2;
  top: calc(100% - 4px);
  left: 20px;
  right: 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-3);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}
.dww-connection-title { font-size: 13px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.dww-connection-target, .dww-connection-note { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.dww-connection-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.dww-connection-status { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.dww-connection-status[data-state='connected'] { color: var(--dsw-alias-label-primary); }
.dww-connection-check { flex: none; height: 30px; }
.dww-help-footer {
  display: flex;
  gap: 14px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.dww-help-link { font-size: 12px; color: var(--dsw-alias-label-tertiary); text-decoration: underline; }
.dww-help-link:hover { color: var(--dsw-alias-label-primary); }

/* The footer row stays mounted in a wide sidebar because the header entry
   discovers its seat from it; it is hidden, not removed, once that entry is
   in place. (A class rule beats the UA's [hidden] display:none.) */
.dww-action[hidden] { display: none !important; }

/* The header entry: the add control's own class list carries the box, so this
   seat only groups it with the strip. The strip caps at 60px for two 28px
   controls, so one more control needs the cap widened; the search-expanded
   state must still collapse it. */
.dww-header-slot {
  display: flex;
  flex: none;
  align-items: center;
}
[class*='_headerActions']:has(.dww-header-entry) { max-width: 92px; }
[class*='_headerActions'][class*='_headerActionsHidden']:has(.dww-header-entry) { max-width: 0; }

/* The mode menu is built and measured with every mode before this plugin trims
   it; hold that untrimmed frame (and its backdrop) invisible so it cannot
   flash above the anchor before the trimmed list has been placed. */
[role='menu']:has(button[role='menuitem'] [class*='_itemName']):not([data-dww-presets-ready]) {
  visibility: hidden !important;
}
body[data-dww-presets-pending] [data-menu-backing] {
  visibility: hidden !important;
}

/* The icon cell a mirrored row keeps where the shipped row's glyph was: the
   shell's own icon component renders into it, at the shipped 16px box. */
.dww-menu-icon {
  width: 16px;
  height: 16px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
`;
		/**
		* Idempotently inject the plugin stylesheet. No-op when a tag with the
		* plugin's data attribute already exists.
		*/
		function ensureStyles() {
			if (typeof document === "undefined") return;
			if (document.querySelector(`style[${STYLE_TAG_DATA_ATTRIBUTE}]`) !== null) return;
			const style = document.createElement("style");
			style.setAttribute("data-plugin", "dsh-wsl-workspace");
			style.textContent = STYLES;
			document.head.appendChild(style);
		}
		//#endregion
		//#region src/client/locales.ts
		/**
		* Bilingual dictionaries for the `wslWorkspace` locale namespace. Product copy
		* is Chinese; English is the parallel export for the standalone bundle.
		*/
		/**
		* The `wslWorkspace` translations (Chinese, the primary product copy).
		*/
		const zh = {
			"action.add": "WSL工作区",
			"action.title": "添加 WSL 工作区…",
			"action.entry": "添加WSL工作区",
			"exit.workspace": "退出 WSL 工作区",
			"exit.workspace.done": "已退出 WSL 工作区",
			"exit.workspace.done.body": "新会话不再自动使用 WSL 模式。路径：",
			"exit.workspace.failed": "删除 WSL 登记失败",
			"exit.toast": "已登记为 WSL 工作区",
			"exit.toast.body": "新会话默认用 WSL 模式。退出：模式选择器（单会话）／工作区菜单（整个工作区）。",
			"dialog.title": "添加 WSL 工作区",
			"dialog.distro": "发行版",
			"dialog.path": "路径",
			"dialog.pathPlaceholder": "/home/",
			"dialog.username": "用户名",
			"dialog.usernamePlaceholder": "留空则使用发行版默认用户",
			"dialog.loading": "正在加载…",
			"dialog.browseEmpty": "此目录没有子文件夹",
			"dialog.upLevel": "..（返回上级）",
			"dialog.browse": "浏览",
			"dialog.check": "检查",
			"dialog.confirm": "创建并打开",
			"dialog.cancel": "取消",
			"dialog.retry": "重试",
			"connection.chip": "WSL 连接",
			"connection.title": "WSL 连接状态",
			"connection.noDistro": "尚未选择发行版",
			"connection.defaultUser": "默认用户",
			"connection.status.idle": "请选择发行版后检查",
			"connection.status.checking": "检查中…",
			"connection.status.connected": "WSL 连接正常",
			"connection.status.failed": "WSL 连接失败",
			"connection.status.connection-failed": "WSL 连接失败，请检查发行版与用户名",
			"connection.status.unavailable": "WSL 不可用，请确认已安装并启用",
			"connection.status.timeout": "WSL 连接检查超时",
			"connection.status.invalid-user": "请输入有效的 Linux 用户名",
			"connection.check": "检查",
			"connection.checking": "检查中…",
			"connection.retry": "重试",
			"connection.hint": "仅检查 WSL 命令通道，不检查 DeepSeek 登录或模型。",
			"error.loadDistros": "无法获取 WSL 发行版列表，请确认已安装 WSL 且插件宿主端可用",
			"error.rateLimited": "操作过于频繁，请稍后重试",
			"error.loadDir": "无法浏览该目录",
			"error.defaultPresetMissing": "宿主未指定默认预设。请先选择默认预设，再重试创建 WSL 工作区。",
			"error.defaultPresetBroken": "默认预设不可用，请修复或更换后重试。",
			"error.presetMissing": "未找到健康的 wsl preset，请确认插件宿主端已安装并配置该 preset",
			"error.presetPending": "wsl 变体还在生成中，请稍后重试；若长时间没有变体请查看宿主端日志",
			"error.presetBroken": "部分 wsl 变体没有发布出来：",
			"error.presetBrokenCount": "已发布 ",
			"error.presetBrokenOne": "• ",
			"error.presetBrokenMore": "…… 未列出的失败变体数：",
			"error.invalidPath": "请输入以 / 开头的 Linux 绝对路径",
			"error.invalidUsername": "用户名无效：需以字母或下划线开头，仅含字母、数字、_、.、-",
			"error.pathNotFound": "该路径不存在或是文件，请选择一个文件夹",
			"error.createFailed": "创建工作区失败",
			"reference.failed": "WSL 文件引用尚未就绪",
			"reference.retry": "来源会话的模式或发行版尚未就绪，或无法唯一确定。未将原始 Linux 路径交给 Windows 读取，请等待会话模式加载后重试。",
			"help.button": "插件说明",
			"help.greeting": "当你看到这句话的时候，说明你的插件已经Cia进来llo～(∠・ω< )⌒★，star一下吗？",
			"help.greeting.repo": "github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace",
			"help.compat.title": "兼容性",
			"help.compat.versionLabel": "插件版本",
			"help.compat.unknown": "未能读取版本与兼容声明（宿主端没有响应）",
			"help.compat.body": "上方是这份构建声明兼容的 DSH 版本，每一条都在隔离实例上实测过（独立 DSH_HOME、依赖固定到该版本、跑满整套门禁，含真实 ConPTY 下的持久 shell）。\n插件在运行时自动识别 DSH 版本并选用对应的 API；两边都不支持时会明确报错，而不是留下一个空工作区。\n版本不在列表里通常仍然可用，但未经验证。",
			"help.news.title": "本次更新（0.7.16-drill.101.1203）",
			"help.news.body": "修复含 NUL 的奇数长度 UTF-8 输出被误当成 UTF-16LE 而悄悄丢尾字节的问题。\n修复宿主未提供 webServer 服务时插件加载崩溃的问题：现在仅跳过对话框路由并给出具名提示，其余能力继续可用。\n新增基于独立旁路事实的跨系统验收门禁，接入 PR、nightly 与发布前浏览器 E2E 和故障注入演练。",
			"help.usage.title": "用法与特性",
			"help.usage.body": "点击工作区区头的 W 按钮（或在「添加工作区」菜单里直接选「添加WSL工作区」）→ 选发行版 → 输入或浏览 Linux 路径 → 检查 → 创建并打开。\n创建出的会话里，bash 与文件工具都落在该发行版内，模型看到的路径全是 Linux 路径；Windows 盘可从会话内通过 /mnt/<盘符> 访问。\n四种模式（标准 / PTC / 极简 / 创造）各有 WSL 变体，在模式选择器里直接选即可，名字形如 WSL · Standard mode（标准模式）。\n用户名可选，等价于 wsl.exe -u <用户名>，只改变 bash 与 persistent-bash 的运行身份；文件工具走 Windows 侧共享，不受它影响。\n技能目录从会话 cwd 最近的 .git 祖先开始向下扫描 .dsh/skills 与 .agents/skills（含嵌套项目），上限 4 层目录 / 64 个技能目录 / 4096 个已访问目录。\n发行版运行时，约每 3 秒检查已知技能目录，每 30 秒重新扫描。检测到变化后，重新输入 / 查询即可刷新当前会话的技能菜单。9P 解不开的符号链接交给发行版 readlink 解析出真实路径（每次查找最多 32 条）后继续扫描，链接进来的项目与它下面的嵌套项目都能扫到。\n目录不再冻结：对 UNC 关闭文件监视之后，插件每 3 秒重查一次已发布的技能目录、并比对每个技能文件的修改时间与大小，所以新增、删除与改写都会在下一个回合生效；完整重新发现每 30 秒一次，用于找到此前不存在的技能目录（技能正文始终实时读取）。\n文件搜索由发行版内的 grep / glob 提供，源预设没有这两个工具的模式（极简）不会多出来：grep 用 GNU grep -E（\\d、\\w、(?i) 可用，环视与反向引用不支持），跳过隐藏项与 node_modules，不读 .gitignore；glob 用 GNU find 列文件、按 gitignore 风格匹配（* 不跨目录、** 跨、{a,b}、前导 ! 取反），按修改时间从旧到新排序。\n文件工具在链接处按真实路径工作，并按真实路径判策略：链接指向工作区外就等于工作区外。\nbash 由插件自持的会话 shell 提供（管道驱动，完成信号是本次调用独有的记录）：登录环境、起始目录就是会话工作区，cd / export / 别名 / 函数 / venv / 后台任务跨调用保留；shell 不再应答时按台账重建并重放。\n它会认出在等键盘输入的程序，停下并改用伪终端重跑一遍（正文写明跑过两次）；需要能敲键的终端时（sudo 密码、ssh 首次指纹、REPL、TUI）用 wsl_terminal 开一扇门。\n命令要读标准输入就传 stdin：上限 32 KiB，超了会点名拒绝且什么都不执行。宿主那条 PTY 常驻 shell 保留为对照档，只有 DSH_WSL_PTY_SHELL=1 才挂它。\n需要可跟踪的后台任务时，用 bash_background 或给 bash 传入 run_in_background: true。任务在单独的进程中运行，立即返回 job id。可通过 job_list、job_output（增量读取）和 job_kill 管理任务。job id 只在本次 DSH 进程内唯一，重启后会重新编号，引用前先用 job_list 确认。\nbash 与文件工具的 shell 都在发行版内运行、不受 DSH 文件策略约束；文件工具（read/write/edit）受策略约束，工作区内修改模式下只能写工作区内。\n图片用 read_image 读取：在发行版内解析路径、返回图像本身（PNG/JPEG/WebP/GIF，大图为宿主统一缩放），这条世界内的读取修好了 #54 里宿主 read_image 在 wsl 会话恒报 cannot get property \"fs\" without inject 的问题。",
			"help.known.title": "已知问题",
			"help.known.body": "grep 用的是发行版自带的 GNU grep：方言是 POSIX ERE（环视与反向引用不支持），且不读 .gitignore，被 git 忽略的文件照样会被搜到；只有隐藏项、node_modules 与版本库目录会被跳过。发行版没有 GNU grep（如 Alpine 的 busybox）时会明确报错，而不是给出错位的结果。\nglob 的\"按修改时间排序\"依赖 GNU find -printf，busybox 会退化成路径排序；含 / 的 include 在插件进程里过滤，因此那种调用会先扫描全部文件再筛。\n技能目录刷新仍是轮询：已发布目录内的增删改约 3 秒生效，而一个新项目里第一次出现的技能目录要等下一次完整重新发现（最多 30 秒）。\n0.1.0-rc.7 的宿主没有 Windows 进程检查器，PTY 承载的 shell 在那里起不来（宿主自己也这样）；那只影响 DSH_WSL_PTY_SHELL=1 那一档与 wsl_terminal，默认的会话 shell 不需要 PTY、也不需要中继解释器。\n极简模式本身不挂 job_* 工具，所以那个模式里也没有 bash_background（与宿主的极简模式一致）。\n在 DSH Desktop 上，wsl_terminal 与对照档用的中继跑的是 Desktop 自带的那个 node（`resources/runtime/primary-runtime/dependencies/node/bin/node.exe`）——Desktop 自己在启动时会 stat 这个文件，缺了就直接 `DesktopHostFatalError`，所以这条路径不是猜的。\n实测把它改名后，解析链会退到 PATH 上的 node（日志里写 `\"node.exe\" on PATH`）；只有连 PATH 也没有 node 时才退回 Electron 可执行文件，那时那一档的 bash 会以 PTY shell exited during startup 失败，启动日志里写明选中的解释器与被拒绝的候选；默认的会话 shell 不走中继，不受这件事影响。\n文件引用按链接来源会话的执行模式翻译：普通 Windows 工作区选择宿主名册中的健康 WSL 变体后，/mnt/<盘符> 路径也可预览，无需重新登记工作区。普通 Windows 模式不翻译；未报告模式时仅保留已登记 WSL 工作区的既有回退。\n发行版内部绝对路径使用来源会话的实际 WSL 执行记录（含执行时选中的默认发行版），不在点击时另猜默认值。新会话在 WSL 世界组合完成时初始化坐标，无需先调用文件工具；首次点击会等待来源摘要、模式和发行版就绪。超时或同一会话出现多个发行版时会明确提示，不把未解析的 Linux 路径交给 Windows。旧宿主没有查询接口时保留 UNC/已登记工作区规则。/mnt/<盘符>、Windows、显式 UNC 和相对路径不受影响。",
			"help.footer.npm": "npm 包",
			"help.footer.repo": "GitHub 仓库"
		};
		/**
		* The `wslWorkspace` translations (English).
		*/
		const en = {
			"action.add": "WSL Workspace",
			"action.title": "Add WSL workspace…",
			"action.entry": "Add WSL workspace",
			"exit.workspace": "Exit WSL workspace",
			"exit.workspace.done": "Left the WSL workspace",
			"exit.workspace.done.body": "New sessions will no longer switch to WSL automatically. Path: ",
			"exit.workspace.failed": "Could not delete the WSL registration",
			"exit.toast": "Registered as a WSL workspace",
			"exit.toast.body": "New sessions use a WSL mode by default. To leave: the mode picker (one session) or the workspace menu (the whole workspace).",
			"dialog.title": "Add WSL workspace",
			"dialog.distro": "Distro",
			"dialog.path": "Path",
			"dialog.pathPlaceholder": "/home/",
			"dialog.username": "Username",
			"dialog.usernamePlaceholder": "Leave empty to use the distro default user",
			"dialog.loading": "Loading…",
			"dialog.browseEmpty": "No subdirectories here",
			"dialog.upLevel": ".. (up)",
			"dialog.browse": "Browse",
			"dialog.check": "Check",
			"dialog.confirm": "Create & open",
			"dialog.cancel": "Cancel",
			"dialog.retry": "Retry",
			"connection.chip": "WSL connection",
			"connection.title": "WSL connection status",
			"connection.noDistro": "No distribution selected",
			"connection.defaultUser": "Default user",
			"connection.status.idle": "Select a distribution to check",
			"connection.status.checking": "Checking…",
			"connection.status.connected": "WSL connected",
			"connection.status.failed": "WSL connection failed",
			"connection.status.connection-failed": "WSL connection failed; check the distribution and username",
			"connection.status.unavailable": "WSL unavailable; confirm it is installed and enabled",
			"connection.status.timeout": "WSL connection check timed out",
			"connection.status.invalid-user": "Enter a valid Linux username",
			"connection.check": "Check",
			"connection.checking": "Checking…",
			"connection.retry": "Retry",
			"connection.hint": "Checks the WSL command connection only, not DeepSeek sign-in or a model.",
			"error.loadDistros": "Could not list WSL distros; confirm WSL is installed and the plugin host side is reachable",
			"error.rateLimited": "Too many attempts; retry in a moment",
			"error.loadDir": "Could not browse this directory",
			"error.defaultPresetMissing": "Select a default preset in the host, then retry creating the WSL workspace.",
			"error.defaultPresetBroken": "The default preset is unavailable. Repair it or choose another, then retry.",
			"error.presetMissing": "No healthy \"wsl\" preset found; confirm the plugin host side installed and configured it",
			"error.presetPending": "The wsl variants are still being generated; retry in a moment, and read the host log if none appear",
			"error.presetBroken": "Some wsl variants did not publish:",
			"error.presetBrokenCount": "Published ",
			"error.presetBrokenOne": "• ",
			"error.presetBrokenMore": "… further failures not listed: ",
			"error.invalidPath": "Enter an absolute Linux path starting with /",
			"error.invalidUsername": "Invalid username: start with a letter or underscore; only letters, digits, _ . -",
			"error.pathNotFound": "The path does not exist or is a file; choose a folder",
			"error.createFailed": "Failed to create the workspace",
			"reference.failed": "WSL file reference is not ready",
			"reference.retry": "The source session mode or distribution is not ready or is ambiguous. The raw Linux path was not sent to Windows. Retry after the session mode has loaded.",
			"help.button": "About this plugin",
			"help.greeting": "If you can read this, the plugin has already Cia~llo'd its way in～(∠・ω< )⌒★ Care to star the repo?",
			"help.greeting.repo": "github.com/dsh-wsl-workspace-maintainers/dsh-wsl-workspace",
			"help.compat.title": "Compatibility",
			"help.compat.versionLabel": "Plugin version",
			"help.compat.unknown": "Version and compatibility declaration unavailable (the host side did not answer)",
			"help.compat.body": "The chips above are the DSH releases this build declares, each verified on an isolated instance (own DSH_HOME, dependencies pinned to that release, full check suite).\nThe plugin detects the DSH generation at runtime and picks the matching API; a release exposing neither fails loudly instead of leaving an empty workspace.\nA release outside the list usually still works, but is unverified.",
			"help.news.title": "What's new in 0.7.16-drill.101.1203",
			"help.news.body": "Fixed odd-length UTF-8 output containing a NUL byte being misread as UTF-16LE and silently losing its final byte.\nFixed plugin load crashing on hosts without a webServer service: only the dialog route is skipped now, with a named warning, while other capabilities keep working.\nAdded cross-system acceptance gates built on independent side-channel facts, wired into PR, nightly, and pre-release browser E2E plus fault-injection drills.",
			"help.usage.title": "Usage and features",
			"help.usage.body": "Click the W button in the Workspaces section header (or pick “Add WSL workspace” in the “Add workspace…” menu), pick a distribution, type or browse to a Linux path, press Check, then Create & open.\nIn that session the bash tool and the file tools run inside the distribution, so every path the model sees is a Linux path; Windows drives stay reachable as /mnt/<drive>.\nEach mode (Standard / PTC / Minimal / Creator) has a WSL variant in the mode picker, named like WSL · Standard mode.\nThe optional username behaves like wsl.exe -u <user> for bash and persistent-bash; the file tools go through the Windows-side share and are unaffected.\nThe skill catalog is discovered from the nearest .git ancestor of the session cwd downwards (.dsh/skills and .agents/skills, nested projects included), bounded to 4 levels / 64 skill directories / 4096 visited directories.\nWhile the distribution is running, known skill directories are checked about every 3 seconds and discovery runs every 30 seconds. After a change is detected, retype the / query to refresh the menu in the current session.\nA link the share cannot follow is resolved through the distribution (wsl.exe readlink, at most 32 per lookup) and the scan continues at the real path, so a linked-in project and its own nested projects are found too.\nThe catalog is not frozen: published skills directories are re-checked every 3 seconds (skill file mtime + size), so an add, remove or edit appears on the next turn; a 30-second walk finds a skills directory that did not exist before.\nFile search comes from grep / glob inside the distribution, and a mode that mounts no search suite (Minimal) gains none. grep is GNU grep -E (no lookaround or backreferences), skips hidden entries and node_modules, and does not read .gitignore; glob matches gitignore-style patterns here, oldest first.\nThe file tools work at the resolved real path of a link, and the policy is judged there too: a link out of the workspace is an outside write.\n`bash` is a session shell this plugin drives over a pipe: login environment, the session workspace as its starting directory, and cd / exports / aliases / functions / venv / background jobs survive between calls — a shell that stops answering is rebuilt and replayed from the journal.\nIt recognises a command waiting on the keyboard, stops it and re-runs it on a pseudo-terminal inside the same call (the body says it ran twice); for a terminal an agent can type into — `sudo` passwords, first `ssh` fingerprints, REPLs, TUIs — there is `wsl_terminal`.\nA command that reads standard input takes `stdin`: a 32 KiB ceiling, refused by name with nothing executed. The host's PTY-backed persistent shell stays reachable as the comparison tier under `DSH_WSL_PTY_SHELL=1`.\nFor a tracked background job use bash_background: it returns a job id immediately, and job_list / job_output (incremental) / job_kill act on it.\nPassing run_in_background: true to `bash` also starts a tracked background job in a separate process. Job ids are unique within this DSH process, so confirm with job_list before acting on one.\nBoth it and the file tools' shell run inside the distribution, outside the DSH file policy; read/write/edit are inside it, and workspace-write only writes inside the workspace.\nImages are read with read_image: it resolves the path inside the distribution and returns the picture itself (PNG/JPEG/WebP/GIF), downscaled by the host the same way a non-WSL session does.",
			"help.known.title": "Known issues",
			"help.known.body": "grep is the distribution's GNU grep: POSIX ERE (no lookaround or backreferences), and it does not read .gitignore, so git-ignored files are searched too; only hidden entries, node_modules and VCS directories are skipped.\nglob's modification-time order needs GNU find -printf (busybox falls back to path order), and an include containing \"/\" is filtered in this process, so that call scans every file first.\nThe catalog refresh is still a poll: an add, remove or edit inside a published skills directory lands within about 3 seconds, while a new project's first skills directory waits for the next full re-discovery (up to 30 seconds).\n0.1.0-rc.7 has no Windows process inspector, so a PTY-backed shell cannot start there (the host has the same gap). That reaches only the `DSH_WSL_PTY_SHELL=1` tier and `wsl_terminal`; the default session shell needs no PTY and no relay interpreter.\nMinimal mode mounts no job_* tools, so it gets no bash_background either - the same as the host's own Minimal mode.\nOn DSH Desktop the relay that `wsl_terminal` and the comparison tier type through runs on the node bundled with the Desktop (resources/runtime/primary-runtime/dependencies/node/bin/node.exe). The Desktop stats that file at boot and dies with DesktopHostFatalError without it, so the path is not a guess.\nRenaming it away made the resolution fall through to a node on PATH (\"node.exe\" on PATH, in the log); only with no node anywhere does it fall back to the Electron executable, where that tier's bash fails with \"PTY shell exited during startup\" and the log names every rejected candidate.\nThe default session shell does not go through the relay, so none of that reaches it.\nReference translation follows the source session: an ordinary Windows workspace using a healthy WSL variant in the host roster can preview /mnt/<drive> references without re-registering. Plain Windows modes are untouched; an unreported mode retains the existing fallback only for registered WSL workspaces.\nIn-distribution absolute paths use the source session's observed WSL execution coordinate, including the default selected at execution time, never a new default guess on click.\nNew sessions initialize their coordinate when the WSL world is composed; no preparatory tool call is required. The first click waits for the source summary, mode and distribution.\nTimeouts or conflicting distributions show a notice instead of sending an unresolved Linux path to Windows.\nOlder Hosts without this query retain their UNC/registered-workspace rule. /mnt/<drive>, Windows, explicit UNC and relative paths are unaffected.",
			"help.footer.npm": "npm package",
			"help.footer.repo": "GitHub repository"
		};
		//#endregion
		//#region src/client/index.ts
		/** Required services (cordis fiber inject). */
		const inject = [
			"slots",
			"locale",
			"sessions",
			"workspaces"
		];
		/** The legacy standalone WSL preset id (folded into the mode variants). */
		const LEGACY_WSL_PRESET_ID = "wsl";
		/** Only an on-screen change from a WSL preset to a plain one is a user exit. */
		function bindingDecision(current, previous, onScreen, defaultPreset, variants) {
			if (current?.startsWith("wsl-")) return void 0;
			if (onScreen && previous?.startsWith("wsl-") && current !== void 0) return "exit";
			const base = current === LEGACY_WSL_PRESET_ID ? defaultPreset ?? "standard" : current ?? defaultPreset;
			if (!base || base === LEGACY_WSL_PRESET_ID || base.startsWith("wsl-")) return void 0;
			const target = "wsl-" + base.toLowerCase();
			return variants.has(target) ? target : void 0;
		}
		/** Resolve both DSH service generations lazily. No binding policy lives here. */
		function sessionHost(ctx, workspaces, sessions) {
			const legacyApi = () => ctx.get("connection")?.api;
			const remoteAgentPresets = () => ctx.get("remote.agentPresets");
			const uiWorkspaceService = () => ctx.get("uiWorkspace");
			const hasNoteAgentPreset = typeof sessions.noteAgentPreset === "function";
			/** Unified agent-preset list: new `remote.agentPresets` namespace (v0.1.2-rc.1+) or legacy `connection.api` (v0.1.1-rc.2). */
			const listAgentPresets = async () => {
				const agentPresets = remoteAgentPresets();
				if (agentPresets !== void 0) {
					const r = await agentPresets.list();
					if (!r.ok) return {
						ok: false,
						presets: [],
						error: r.error?.message ?? "list failed"
					};
					return {
						ok: true,
						presets: r.value?.presets ?? []
					};
				}
				const api = legacyApi();
				if (api !== void 0) {
					const r = await api.agentPresets.list({});
					if (!r.result.ok) return {
						ok: false,
						presets: [],
						error: r.result.error?.message ?? "list failed"
					};
					return {
						ok: true,
						presets: r.result.value?.presets ?? []
					};
				}
				return {
					ok: false,
					presets: [],
					error: "no remote api available"
				};
			};
			/**
			* Unified agent-preset select: new `agentPresets.select(id, preset)` or legacy
			* `connection.api.select({...})`.
			*
			* The refusal travels with the result because the session-level exit has to
			* say *why* it did not happen: the host locks a preset once a session has
			* produced output, and a row that simply stays there is issue #129's silence
			* again.
			*/
			const selectAgentPreset = async (sessionId, presetId) => {
				const agentPresets = remoteAgentPresets();
				if (agentPresets !== void 0) {
					const r = await agentPresets.select(sessionId, presetId);
					return r.ok ? { ok: true } : {
						ok: false,
						error: r.error?.message ?? `${presetId}: the host refused the change`
					};
				}
				const api = legacyApi();
				if (api !== void 0) {
					const r = await api.agentPresets.select({
						sessionId,
						agentPreset: presetId
					});
					return r.result.ok ? { ok: true } : {
						ok: false,
						error: r.result.error?.message ?? `${presetId}: the host refused the change`
					};
				}
				return {
					ok: false,
					error: `${presetId}: this release exposes no agent-preset channel`
				};
			};
			/**
			* Resolve how this release opens a session for a workspace - v0.1.2-rc.1+
			* exposes `uiWorkspace.startSession`, v0.1.1-rc.2 keeps it on `workspaces`.
			*
			* Resolved BEFORE the workspace is written. A release that offers neither
			* cannot open a session, and a silent fall-through would leave the workspace
			* behind with an empty `sessionIds` while the dialog still reports success;
			* failing here names the missing capability instead.
			* @returns the starter for the service this release actually exposes.
			* @throws Error naming both candidates when neither service is available.
			*/
			const resolveSessionStarter = () => {
				const ui = uiWorkspaceService();
				if (ui !== void 0) return (workspaceId) => {
					ui.startSession(workspaceId);
				};
				const legacyStart = workspaces.startSession;
				if (typeof legacyStart === "function") return (workspaceId) => {
					Reflect.apply(legacyStart, workspaces, [workspaceId]);
				};
				throw new Error("workspace session API unavailable: this DSH release exposes neither uiWorkspace.startSession nor workspaces.startSession");
			};
			/** Read agent preset — v0.1.2-rc.1+ uses projectionValues; v0.1.1-rc.2 uses direct field. */
			const getAgentPreset = (summary) => {
				if (summary.projectionValues?.agentPreset !== void 0) {
					const v = summary.projectionValues.agentPreset;
					return v === null ? void 0 : v;
				}
				return summary.agentPreset;
			};
			/** Note preset change — v0.1.1-rc.2 calls noteAgentPreset; v0.1.2-rc.1+ is auto-synced via projection. */
			const noteAgentPresetCompat = (sessionId, presetId) => {
				if (hasNoteAgentPreset && sessions.noteAgentPreset) sessions.noteAgentPreset(sessionId, presetId);
			};
			return {
				listAgentPresets,
				selectAgentPreset,
				resolveSessionStarter,
				getAgentPreset,
				noteAgentPresetCompat
			};
		}
		/** Mount the sidebar and session binding subscriptions. */
		function apply(ctx) {
			const workspaces = ctx.get("workspaces");
			const sessions = ctx.get("sessions");
			const { listAgentPresets, selectAgentPreset, resolveSessionStarter, getAgentPreset, noteAgentPresetCompat } = sessionHost(ctx, workspaces, sessions);
			ensureStyles();
			ctx.effect(() => ctx.locale.register("wslWorkspace", {
				zh,
				en
			}), "dsh-wsl-workspace: locale dictionaries");
			const t = ctx.locale.bind("wslWorkspace");
			let wslWindowsPaths = /* @__PURE__ */ new Set();
			let disabledUnc = /* @__PURE__ */ new Set();
			let workspaceRecordsReady = false;
			const addedUnc = /* @__PURE__ */ new Set();
			const bindsWorkspace = (path) => isWslUnc(path) ? (workspaceRecordsReady || addedUnc.has(workspaceKey(path))) && !disabledUnc.has(workspaceKey(path)) : isWslWorkspace(path, wslWindowsPaths);
			let driveDistros = /* @__PURE__ */ new Map();
			let workspaceRevision = 0;
			let rosterRevision = 0;
			let defaultPreset;
			const acceptRoster = (presets) => {
				referenceVariants = new Set(presets.filter((entry) => entry.broken === void 0 && entry.id.startsWith("wsl-")).map((entry) => entry.id));
				defaultPreset = presets.find((entry) => entry.isDefault)?.id;
				referenceRosterReady = true;
				for (const notify of referenceInputs) notify();
			};
			let referenceVariants = /* @__PURE__ */ new Set();
			let referenceRosterReady = false;
			const referenceInputs = /* @__PURE__ */ new Set();
			let seenGeneration;
			/**
			* Compose the message for a generation that published only some of its
			* variants, out of the host's own failure records.
			*
			* The detail lines are assembled HERE rather than through `t()`: the bound
			* translate function comes from `@deepseek-ai/dsh-client-locale`, whose
			* interpolation support this repository cannot verify, so `t()` supplies
			* only a prefix and the client supplies the evidence. A rewording of the
			* host's `reason` would also defeat the purpose — the reason is the thing
			* the user cannot see anywhere else.
			* @param failed - the host's per-variant failures, already capped host-side.
			* @param truncated - how many failures the host's own cap dropped.
			* @param count - the host's own tally, when this boot has one. Omitted on the roster path: see
			*   below for why a number derived from the roster would not be the same number.
			* @returns one message naming every failed variant and its cause.
			*/
			const brokenMessage = (failed, truncated, count) => {
				const lines = [t("error.presetBroken")];
				if (count !== void 0) lines.push(`${t("error.presetBrokenCount")}${count.produced}/${count.sources}`);
				for (const failure of failed) lines.push(`${t("error.presetBrokenOne")}${failure.id}：${failure.reason}`);
				if (truncated > 0) lines.push(`${t("error.presetBrokenMore")}${truncated}`);
				return lines.join("\n");
			};
			/** The receipt the creation flow leaves behind: what happened, and where the way out is. */
			const noticeCreated = () => {
				raiseWslNotice("info", t("exit.toast"), t("exit.toast.body"));
			};
			ctx.effect(() => {
				const original = sessions.create;
				const own = Object.getOwnPropertyDescriptor(sessions, "create");
				if (typeof original !== "function" || (own ? !own.configurable || !("value" in own) : !Object.isExtensible(sessions))) return () => {};
				function create(...args) {
					const request = args[0];
					if (request?.sessionId && request.workspaceId && request.agentPreset === void 0 && request.cwd === void 0) {
						const summary = sessions.list.getSnapshot().byId[request.sessionId];
						const state = workspaces.list?.getSnapshot();
						const item = state?.items.find((view) => view.workspaceId === request.workspaceId);
						if (summary?.blank && summary.cwd && item?.path === summary.cwd && item.sessionIds?.includes(request.sessionId) && !state?.archivedSessionIds?.includes(request.sessionId) && bindsWorkspace(summary.cwd)) {
							const preset = getAgentPreset(summary);
							if (preset?.startsWith("wsl-") && (!referenceRosterReady || referenceVariants.has(preset))) args[0] = {
								...request,
								agentPreset: preset
							};
						}
					}
					return Reflect.apply(original, this, args);
				}
				Object.defineProperty(sessions, "create", {
					configurable: true,
					writable: true,
					value: create
				});
				return () => {
					if (Object.getOwnPropertyDescriptor(sessions, "create")?.value !== create) return;
					if (own) Object.defineProperty(sessions, "create", own);
					else delete sessions.create;
				};
			}, "dsh-wsl-workspace: preserve a reused blank session preset");
			/** Is this a WSL workspace's row, from the host's own path for it? */
			const registeredWslPath = (workspaceId) => {
				const item = workspaces.list?.getSnapshot().items.find((view) => view.workspaceId === workspaceId);
				if (item === void 0) return void 0;
				return bindsWorkspace(item.path) ? item.path : void 0;
			};
			/**
			* Drop the workspace's WSL registration and retire what this page derived from it.
			*
			* The drive key set is what makes a `/mnt/<drive>` cwd look like WSL, so
			* leaving it behind would keep binding new sessions to a workspace the user
			* just opted out of, until the sixty-second refresh happened to clear it.
			* @param path - the workspace path as the host spells it.
			* @returns undefined on success, the host's own refusal otherwise.
			*/
			const exitWorkspace = async (path) => {
				let removed;
				try {
					removed = (await removeWorkspace(path, isWslUnc(path))).removed;
				} catch (error) {
					return error instanceof Error ? error.message : String(error);
				}
				workspaceRevision++;
				if (isWslUnc(removed)) disabledUnc.add(workspaceKey(removed));
				const canonical = canonicalWindowsPath(removed);
				if (canonical !== null) {
					wslWindowsPaths = new Set([...wslWindowsPaths].filter((key) => key !== canonical));
					driveDistros = new Map([...driveDistros].filter(([key]) => key !== canonical));
					maybeBindNow();
				}
			};
			/**
			* The binding pass, published by the mode-variant effect below so an exit can
			* re-run it immediately instead of waiting for the next store change. A no-op
			* until that effect mounts.
			*/
			let maybeBindNow = () => {};
			/**
			* Whether the session on screen can still change its own mode. Published by the
			* binding effect; the mode picker reads it to decide whether to offer the other
			* family, because a blank session has no row menu to hold an exit.
			*/
			let sessionSwitchable = () => false;
			/** Check the actual default mode, including the case where an old variant is still listed. */
			const checkPreset = async (requireCurrent = false, signal) => {
				let outcome;
				try {
					outcome = await variantStatus(signal);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					if (!/unknown method/i.test(message)) return message;
				}
				signal?.throwIfAborted();
				if (outcome) {
					if (seenGeneration !== void 0 && outcome.generation < seenGeneration) return requireCurrent ? t("error.presetPending") : void 0;
					seenGeneration = outcome.generation;
					if (outcome.state === "failed") {
						const failures = outcome.failed.length ? outcome.failed : [{
							id: "wsl-*",
							reason: outcome.error || t("error.presetMissing")
						}];
						return brokenMessage(failures, outcome.truncated, outcome);
					}
					if (outcome.state === "pending") return t("error.presetPending");
				}
				const revision = ++rosterRevision;
				const roster = await listAgentPresets();
				signal?.throwIfAborted();
				if (!roster.ok) return roster.error || t("error.presetMissing");
				if (revision !== rosterRevision) return t("error.presetPending");
				const presets = roster.presets;
				const base = presets.find((entry) => entry.isDefault);
				if (!base) {
					if (outcome?.failed.length) return brokenMessage(outcome.failed, outcome.truncated, outcome);
					return !presets.length && !outcome ? t("error.presetPending") : t("error.defaultPresetMissing");
				}
				if (base.broken !== void 0) return [
					t("error.defaultPresetBroken"),
					base.id,
					base.broken
				].join(" ");
				const target = base.id.startsWith("wsl-") ? base.id : "wsl-" + base.id.toLowerCase();
				const variants = presets.filter((entry) => entry.id.startsWith("wsl-"));
				if (outcome?.failed.some((failure) => failure.id === target)) return brokenMessage(outcome.failed, outcome.truncated, outcome);
				if (variants.some((entry) => entry.id === target && entry.broken === void 0)) {
					acceptRoster(presets);
					return;
				}
				const failures = variants.flatMap((entry) => entry.broken === void 0 ? [] : [{
					id: entry.id,
					reason: entry.broken
				}]);
				if (failures.length) return brokenMessage(failures, 0);
				if (outcome?.failed.length) return brokenMessage(outcome.failed, outcome.truncated, outcome);
				return variants.length === 0 && !outcome ? t("error.presetPending") : t("error.presetMissing") + " (" + target + ")";
			};
			const injected = () => ({
				t,
				checkPreset: (signal) => checkPreset(false, signal),
				listDistros,
				sessionSwitchable: () => sessionSwitchable(),
				describe,
				listDir,
				check: (distro, path) => check(distro, path),
				createWorkspace: async (linuxPath, username, distro) => {
					try {
						const startSession = resolveSessionStarter();
						const issue = await checkPreset(true);
						if (issue) return issue;
						const winPath = mntToWindowsPath(linuxPath);
						if (winPath !== null) {
							const view = await workspaces.create({ path: winPath });
							await registerWindows(linuxPath, distro, username);
							workspaceRevision++;
							const canonical = canonicalWindowsPath(winPath);
							if (canonical !== null) {
								wslWindowsPaths = new Set(wslWindowsPaths).add(canonical);
								driveDistros = new Map(driveDistros).set(canonical, distro);
							}
							await startSession(view.workspaceId);
							noticeCreated();
							return;
						}
						const uncPath = joinUnc(distro, linuxPath);
						const view = await workspaces.create({ path: uncPath });
						await setWorkspaceUser(uncPath, username);
						workspaceRevision++;
						addedUnc.add(workspaceKey(uncPath));
						disabledUnc.delete(workspaceKey(uncPath));
						await startSession(view.workspaceId);
						noticeCreated();
						return;
					} catch (error) {
						return error instanceof Error ? error.message : String(error);
					}
				}
			});
			ctx.effect(() => ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
				name: "sidebar.footer.action",
				id: "wsl-workspace",
				inject: injected
			}, AddWslWorkspace)), "dsh-wsl-workspace: sidebar footer action");
			ctx.effect(() => ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "wsl-workspace:notice"
			}, WslNoticeOverlay)), "dsh-wsl-workspace: overlay notice");
			ctx.effect(() => mountWorkspaceMenuExit({
				label: () => t("exit.workspace"),
				doneTitle: () => t("exit.workspace.done"),
				doneBody: (path) => `${t("exit.workspace.done.body")}${path}`,
				failedTitle: () => t("exit.workspace.failed"),
				registeredPath: registeredWslPath,
				onExit: exitWorkspace
			}), "dsh-wsl-workspace: workspace menu exit row");
			ctx.effect(() => {
				let disposed = false;
				const inFlight = /* @__PURE__ */ new Set();
				const attempts = /* @__PURE__ */ new Map();
				const lastPreset = /* @__PURE__ */ new Map();
				const MAX_ATTEMPTS = 3;
				const refreshRoster = () => {
					const revision = ++rosterRevision;
					listAgentPresets().then((result) => {
						if (disposed || revision !== rosterRevision || !result.ok) return;
						acceptRoster(result.presets);
						maybeBind();
					}).catch(() => {});
				};
				refreshRoster();
				/** Whether this page has ever seen a non-empty host workspace list. */
				let seenNonEmptyHostList = false;
				/**
				* Whether the host's workspace list can be trusted to be complete right now.
				*
				* `baselinesReady` is the flag the current runtime exposes for exactly this,
				* but it is not universal: measured against the Desktop's own bundle the
				* string `baselinesReady` does not appear in it at all (nor
				* `recentWorkspaceId`), so a gate that needs it never fires there — which is
				* what the live check caught. The replacement is version-free and simpler:
				* **a non-empty list is its own proof of having loaded**, because a list that
				* is still loading, or whose fetch failed, is an empty one. An empty list
				* therefore only justifies pruning once this page has seen workspaces and
				* watched them go away; on a fresh page that never had any, nothing is deleted.
				* @param items - the host's workspaces as listed by this read.
				* @returns true when a missing workspace is really missing.
				*/
				const hostListSettled = (items) => {
					if (workspaces.list?.getSnapshot().baselinesReady === true) return true;
					if (items.length > 0) {
						seenNonEmptyHostList = true;
						return true;
					}
					return seenNonEmptyHostList;
				};
				/**
				* Retire registrations the host no longer has a workspace for (issue #129's
				* repro step 1: delete the workspace, re-add the folder, still WSL).
				*
				* The host keeps its own registry (`storages/workspace.json`) and this plugin
				* keeps `wsl-workspaces.json`, and nothing connected them — the plugin's
				* `apply()` subscribes to no lifecycle event, which is exactly the "生命周期不联动"
				* the report names. The browser does hold the host's workspace list, so the
				* reconciliation runs there, against the same read the binder already uses.
				* @param records - the registrations this read returned.
				*/
				const reconcileRegistrations = (records) => {
					const state = workspaces.list?.getSnapshot();
					if (state === void 0 || !Array.isArray(state.items) || !hostListSettled(state.items)) return;
					const hosted = new Set(state.items.map((item) => workspaceKey(item.path)));
					for (const record of records) {
						if (hosted.has(workspaceKey(record.path))) continue;
						removeWorkspace(record.path).catch(() => {});
					}
				};
				const refreshWorkspaces = () => {
					const revision = ++workspaceRevision;
					listWorkspaceRecords().then((records) => {
						if (disposed || revision !== workspaceRevision) return;
						const keys = /* @__PURE__ */ new Set();
						const distros = /* @__PURE__ */ new Map();
						const selected = preferredDrivePaths(records.map((record) => record.path));
						for (const record of records) {
							const canonical = canonicalWindowsPath(record.path);
							if (canonical === null || selected.get(canonical) !== record.path) continue;
							keys.add(canonical);
							if (record.distro !== void 0 && record.distro !== "") distros.set(canonical, record.distro);
						}
						disabledUnc = new Set(records.filter((record) => record.autoBind === false).map((record) => workspaceKey(record.path)));
						workspaceRecordsReady = true;
						addedUnc.clear();
						wslWindowsPaths = keys;
						driveDistros = distros;
						maybeBind();
						if (!disposed && revision === workspaceRevision) reconcileRegistrations(records);
					}).catch(() => {});
				};
				refreshWorkspaces();
				const maybeBind = () => {
					if (disposed) return;
					const state = sessions.list.getSnapshot();
					for (const id of state.ids) {
						const summary = state.byId[id];
						if (summary === void 0 || !summary.blank || summary.cwd === void 0) continue;
						if (!bindsWorkspace(summary.cwd) || hasOptedOut(id)) continue;
						const requestedCwd = summary.cwd;
						const current = getAgentPreset(summary);
						const cwd = workspaceKey(requestedCwd);
						const last = lastPreset.get(id);
						const decision = bindingDecision(current, last?.cwd === cwd ? last.preset : void 0, (summary.retainedBy?.mainView ?? 0) > 0 || (summary.retainedBy?.forgeReview ?? 0) > 0, defaultPreset, referenceVariants);
						lastPreset.set(id, {
							cwd,
							preset: current ?? ""
						});
						if (decision === void 0) continue;
						if (decision === "exit") {
							optOutSession(id);
							continue;
						}
						const target = decision;
						if (inFlight.has(id) || (attempts.get(id) ?? 0) >= MAX_ATTEMPTS) continue;
						inFlight.add(id);
						selectAgentPreset(id, target).then((result) => {
							if (!result.ok) {
								attempts.set(id, (attempts.get(id) ?? 0) + 1);
								return;
							}
							if (disposed) return;
							const latest = sessions.list.getSnapshot().byId[id];
							if (latest?.blank && latest.cwd && workspaceKey(latest.cwd) === cwd && !hasOptedOut(id) && bindsWorkspace(latest.cwd) && getAgentPreset(latest) === current) noteAgentPresetCompat(id, target);
						}).catch(() => {
							attempts.set(id, (attempts.get(id) ?? 0) + 1);
						}).finally(() => {
							inFlight.delete(id);
						});
					}
				};
				maybeBind();
				maybeBindNow = maybeBind;
				sessionSwitchable = () => {
					const state = sessions.list.getSnapshot();
					const id = state.ids.find((each) => (state.byId[each]?.retainedBy?.mainView ?? 0) > 0);
					return id === void 0 ? false : state.byId[id]?.blank === true;
				};
				const unsubscribe = sessions.list.subscribe(() => maybeBind());
				const unsubscribeWorkspaces = workspaces.list?.subscribe?.(() => {
					refreshWorkspaces();
				}) ?? (() => {});
				const timer = window.setInterval(() => {
					refreshRoster();
					refreshWorkspaces();
				}, 6e4);
				return () => {
					disposed = true;
					unsubscribe();
					unsubscribeWorkspaces();
					window.clearInterval(timer);
					maybeBindNow = () => {};
					sessionSwitchable = () => false;
				};
			}, "dsh-wsl-workspace: WSL mode-variant binding");
			for (const [service, kind] of [["remote.forgePanel", "forge"], ["remote.workspace", "workspace"]]) ctx.inject([service], (scope) => {
				scope.effect(() => panelWake(scope.get(service), kind, {
					events: window,
					path: isWslUnc,
					session: (id) => {
						const cwd = sessions.list.getSnapshot().byId[id]?.cwd;
						return !!cwd && isWslUnc(cwd);
					}
				}), "dsh-wsl-workspace: defer passive WSL panel reads");
			});
			ctx.inject(["inputTriggers"], (scope) => {
				const menu = skillMenu({
					get: (key) => scope.get(key),
					userOnly: () => scope.locale.bind("skill")("menu.userOnly"),
					workspace: (id) => {
						const summary = sessions.list.getSnapshot().byId[id];
						if (!summary?.cwd || !bindsWorkspace(summary.cwd)) return;
						const preset = getAgentPreset(summary);
						if (!preset || preset !== LEGACY_WSL_PRESET_ID && !referenceVariants.has(preset)) return;
						return {
							cwd: summary.cwd,
							preset
						};
					}
				});
				scope.on("internal/status", menu.sync);
				scope.effect(() => {
					menu.sync();
					return menu.dispose;
				}, "dsh-wsl-workspace: WSL skill menu");
			});
			ctx.inject(["sidebarRight"], (scope) => {
				scope.effect(() => {
					const controller = scope.get("sidebarRight");
					const openResource = controller?.openResource;
					const openResourceIn = controller?.openResourceIn;
					if (controller === void 0 || typeof openResource !== "function" || typeof openResourceIn !== "function") return () => {};
					const sessionOf = (sessionId) => {
						const summary = sessions.list.getSnapshot().byId[sessionId];
						if (summary === void 0) return void 0;
						const cwd = summary.cwd;
						if (cwd === void 0 || cwd === "") return void 0;
						if (!isWslUnc(cwd) && canonicalWindowsPath(cwd) === null) return void 0;
						if (referenceSourceWorld({
							preset: getAgentPreset(summary),
							rosterReady: referenceRosterReady,
							variants: referenceVariants,
							legacyPresetId: LEGACY_WSL_PRESET_ID,
							registered: bindsWorkspace(cwd)
						}) === "native") return void 0;
						return {
							cwd,
							distro: distroOfWorkspace(cwd, driveDistros)
						};
					};
					return mountReferenceNavigation(controller, sessionOf, async (sessionId, lifetime) => {
						let pendingStage = "";
						const before = await waitForReferenceReady(() => {
							const summary = sessions.list.getSnapshot().byId[sessionId];
							const cwd = summary?.cwd;
							const preset = summary === void 0 ? void 0 : getAgentPreset(summary);
							const stage = !cwd ? "summary-pending" : preset === void 0 ? "mode-pending" : !referenceRosterReady ? "roster-pending" : "summary-ready";
							if (stage !== pendingStage) {
								pendingStage = stage;
								traceReference({
									sourceSessionId: sessionId,
									stage,
									...cwd === void 0 ? {} : { cwd },
									...preset === void 0 ? {} : { preset }
								});
							}
							if (!cwd || preset === void 0) return void 0;
							if (!isWslUnc(cwd) && canonicalWindowsPath(cwd) === null) return null;
							if (referenceSourceWorld({
								preset,
								rosterReady: referenceRosterReady,
								variants: referenceVariants,
								legacyPresetId: LEGACY_WSL_PRESET_ID,
								registered: bindsWorkspace(cwd)
							}) === "native") return null;
							return {
								cwd,
								preset
							};
						}, (listener) => {
							const unsubscribe = sessions.list.subscribe(listener);
							referenceInputs.add(listener);
							return () => {
								unsubscribe();
								referenceInputs.delete(listener);
							};
						}, AbortSignal.any([lifetime, AbortSignal.timeout(3e4)]));
						if (before === null) {
							traceReference({
								sourceSessionId: sessionId,
								stage: "native-session"
							});
							return;
						}
						const { cwd, preset } = before;
						traceReference({
							sourceSessionId: sessionId,
							stage: "binding-request"
						});
						let binding;
						try {
							binding = await referenceSession(sessionId, lifetime);
						} catch (error) {
							if (!(error instanceof Error) || !error.message.includes("unknown method")) throw error;
							traceReference({
								sourceSessionId: sessionId,
								stage: "legacy-host"
							});
						}
						const after = sessions.list.getSnapshot().byId[sessionId];
						if (after?.cwd !== cwd || getAgentPreset(after) !== preset) throw new Error("source-session-changed");
						const session = sessionOf(sessionId);
						if (session === void 0) throw new Error("source-session-changed");
						const coordinate = referenceCoordinate({
							binding,
							workspaceDistro: session.distro
						});
						if (coordinate.kind === "refuse") {
							traceReference({
								sourceSessionId: sessionId,
								stage: coordinate.stage
							});
							throw new Error("source-distribution-not-ready");
						}
						traceReference({
							sourceSessionId: sessionId,
							stage: coordinate.stage,
							distro: coordinate.distro
						});
						const distro = coordinate.distro;
						if (typeof distro !== "string" || !distro || distro === "." || distro === ".." || /[\\/\x00-\x1f]/.test(distro)) {
							traceReference({
								sourceSessionId: sessionId,
								stage: "binding-invalid"
							});
							throw new Error("source-distribution-invalid");
						}
						traceReference({
							sourceSessionId: sessionId,
							stage: "binding-ready",
							distro
						});
						return {
							...session,
							distro
						};
					}, () => {
						raiseWslNotice("error", t("reference.failed"), t("reference.retry"));
					});
				}, "dsh-wsl-workspace: file-reference path translation");
			});
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map