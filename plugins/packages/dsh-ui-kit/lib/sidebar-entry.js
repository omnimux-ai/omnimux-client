// src/workbench-stage-store.js
const EMPTY_STAGE_BOX = Object.freeze({
	top: 0,
	left: 0,
	width: 0,
	height: 0
});
const WORKBENCH_POLL_INTERVAL_MS = 50;
const WORKBENCH_POLL_TIMEOUT_MS = 8e3;
function resolveTitle(title) {
	return typeof title === "function" ? title() : title;
}
/**
* Lazily adapts the Hub `window.__omnimuxWorkbench.createSidebarStore(...)` seam
* into the six-method `StageStore` interface expected by `createSidebarEntry`.
* Zero React/CSS/primitives dependencies so Node unit tests can import directly
* via `dsh-ui-kit/workbench-stage-store`.
*
* @param {{ tabId: string, title: string | (() => string), path?: string }} options
*/
function createWorkbenchStageStore(options) {
	const { tabId, title, path } = options;
	let store = null;
	const ensure = () => {
		if (store) return store;
		const api = typeof window !== "undefined" ? window.__omnimuxWorkbench : void 0;
		if (!api || typeof api.createSidebarStore !== "function") return null;
		store = api.createSidebarStore({
			tabId,
			title: () => resolveTitle(title),
			...path ? { path } : {}
		});
		return store;
	};
	return {
		getSnapshot() {
			return Boolean(ensure()?.getSnapshot?.());
		},
		subscribe(listener) {
			if (typeof listener !== "function") return () => {};
			const ready = ensure();
			if (ready && typeof ready.subscribe === "function") return ready.subscribe(listener);
			let unsub = () => {};
			let disposed = false;
			const started = Date.now();
			const timer = setInterval(() => {
				if (disposed) {
					clearInterval(timer);
					return;
				}
				const next = ensure();
				if (next && typeof next.subscribe === "function") {
					clearInterval(timer);
					unsub = next.subscribe(listener);
					listener();
					return;
				}
				if (Date.now() - started > WORKBENCH_POLL_TIMEOUT_MS) clearInterval(timer);
			}, WORKBENCH_POLL_INTERVAL_MS);
			return () => {
				disposed = true;
				clearInterval(timer);
				if (typeof unsub === "function") unsub();
			};
		},
		open() {
			const s = ensure();
			if (!s || typeof s.open !== "function") return;
			s.open();
		},
		close() {
			ensure()?.close?.();
		},
		set(next) {
			if (next) this.open();
			else this.close();
		},
		readBox() {
			return ensure()?.readBox?.() || EMPTY_STAGE_BOX;
		}
	};
}
// src/stage/createSidebarEntry.ts
const SIDEBAR_ENTRY_COMMON_STYLES = `
.omnimux-sidebar-nav-entry {
  box-sizing: border-box; display: flex; align-items: center; gap: 6px; position: relative;
  width: calc(100% - 8px); height: 32px; margin: 0 4px; padding: 0 8px;
  border: none; border-radius: 8px; background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font: var(--dsw-font-s-14, inherit); font-size: 14px; line-height: 20px;
  cursor: pointer; text-align: left;
  transition: background-color var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1)), transform var(--omnimux-motion-dur-press, 90ms) var(--omnimux-motion-ease-out, cubic-bezier(0.16, 1, 0.3, 1));
}
.omnimux-sidebar-nav-entry[data-hidden="true"],
.omnimux-sidebar-nav-entry.omnimux-sidebar-nav-entry-hidden {
  display: none !important;
}
.omnimux-sidebar-nav-entry:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}
.omnimux-sidebar-nav-entry:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}
.omnimux-sidebar-nav-entry:active {
  transform: scale(var(--omnimux-motion-press-scale, 0.96));
}
@media (prefers-reduced-motion: reduce) {
  .omnimux-sidebar-nav-entry { transition: none; }
  .omnimux-sidebar-nav-entry:active { transform: none; }
}
.omnimux-sidebar-nav-entry[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active);
  font-weight: 500;
}
.omnimux-sidebar-nav-entry-icon {
  flex: none; display: inline-flex; width: 14px; height: 14px; align-items: center; justify-content: center;
}
.omnimux-sidebar-nav-entry-icon svg {
  display: block; width: 14px; height: 14px;
}
.omnimux-sidebar-nav-entry-label {
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 20px;
}
`;
function resolveLabel(label) {
	return typeof label === "function" ? label() : label;
}
function paintLabel(entry, labelText, titleAttr = true) {
	entry.setAttribute("aria-label", labelText);
	if (titleAttr) entry.title = labelText;
	const node = entry.querySelector(".omnimux-sidebar-nav-entry-label");
	if (node) node.textContent = labelText;
}
function registerWhenCoordinatorReady(row) {
	let unregister = () => {};
	let disposed = false;
	let registered = false;
	let timer;
	let delayMs = 100;
	const startedAt = Date.now();
	const maxWaitMs = 2e4;
	const onReady = () => {
		attempt();
	};
	const schedule = () => {
		if (disposed || registered || timer !== void 0) return;
		if (Date.now() - startedAt >= maxWaitMs) return;
		timer = setTimeout(() => {
			timer = void 0;
			attempt();
		}, delayMs);
		delayMs = Math.min(delayMs * 2, 1e3);
	};
	const cleanupWait = () => {
		if (timer !== void 0) {
			clearTimeout(timer);
			timer = void 0;
		}
		if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("omnimux:sidebar-ready", onReady);
	};
	const attempt = () => {
		if (disposed || registered) return;
		const api = (typeof window !== "undefined" ? window : void 0)?.__omnimuxSidebar;
		if (!api || typeof api.register !== "function") {
			schedule();
			return;
		}
		registered = true;
		cleanupWait();
		unregister = api.register(row);
	};
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("omnimux:sidebar-ready", onReady);
	attempt();
	return () => {
		disposed = true;
		cleanupWait();
		unregister();
	};
}
/**
* Creates and mounts a standardized sidebar entry under the 新会话 button.
* Uses idempotent activation (stageStore.open()) to guarantee persistent selection.
*/
function createSidebarEntry(options) {
	const { id, rank, label, iconSvg, stageStore, locale, customClassName, datasetKey, extraDatasetKeys, titleAttr = true, access = "offline", requireAuth, authReason } = options;
	const entry = document.createElement("button");
	entry.type = "button";
	if (datasetKey) entry.setAttribute(datasetKey, "");
	if (Array.isArray(extraDatasetKeys)) {
		for (const key of extraDatasetKeys) if (key) entry.setAttribute(key, "");
	}
	entry.className = `omnimux-sidebar-nav-entry ${customClassName || ""}`.trim();
	entry.innerHTML = `<span class="omnimux-sidebar-nav-entry-icon">${iconSvg}</span><span class="omnimux-sidebar-nav-entry-label"></span>`;
	const updateLabel = () => {
		paintLabel(entry, resolveLabel(label), titleAttr);
	};
	updateLabel();
	entry.addEventListener("click", () => {
		if (access === "cloud" || access === "offline" && requireAuth === true) {
			const auth = (typeof window !== "undefined" ? window : void 0)?.__omnimuxAuth;
			if (auth && typeof auth.ensureLogin === "function") {
				const reason = authReason ? resolveLabel(authReason) : resolveLabel(label);
				auth.ensureLogin({
					reason,
					kind: "explicit",
					onSuccess: () => {
						stageStore.open();
					}
				});
				return;
			}
		}
		stageStore.open();
	});
	const syncActive = () => {
		if (stageStore.getSnapshot()) entry.dataset.active = "true";
		else delete entry.dataset.active;
	};
	const unsubscribeStage = stageStore.subscribe(syncActive);
	syncActive();
	const unsubscribeLocale = typeof locale?.subscribe === "function" ? locale.subscribe(updateLabel) : () => {};
	const unregisterCoordinator = registerWhenCoordinatorReady({
		id: `${id}-entry`,
		rank,
		styles: SIDEBAR_ENTRY_COMMON_STYLES,
		styleId: "omnimux-sidebar-nav-entry-styles",
		create: () => entry
	});
	return () => {
		unregisterCoordinator();
		unsubscribeStage();
		unsubscribeLocale();
	};
}
/**
* Convenience helper for Workbench Tab sidebar entries.
* Wires `createWorkbenchStageStore` directly into `createSidebarEntry` so plugins
* do not copy-paste `window.__omnimuxWorkbench` polling boilerplate.
*/
function createWorkbenchSidebarEntry(options) {
	const { tabId, title, path, ...rest } = options;
	const stageStore = createWorkbenchStageStore({
		tabId,
		title: title ?? rest.label,
		...path ? { path } : {}
	});
	return createSidebarEntry({
		...rest,
		stageStore
	});
}
export { createSidebarEntry, createWorkbenchSidebarEntry, createWorkbenchStageStore };

//# sourceMappingURL=sidebar-entry.js.map