/**
 * Agent-preset seat avatar enhancer lifecycle, observer pool, and CSS rules.
 *
 * The official new-session composer renders its agent-preset picker as
 * `AgentPresetSeat`: a chip whose leading glyph is one fixed three-node outline
 * icon (`…_seatIcon`), plus a portaled `Menu` whose rows carry a two-to-three
 * line description (`…_itemDesc`).
 *
 * This module is an overlay — it never forks, replaces, or re-renders the
 * official seat. It orchestrates mutation observers and delegates catalog data
 * to `./agent-preset-catalog.js` and DOM synchronization to `./agent-preset-dom.js`,
 * while keeping all public exports verbatim.
 */

import {
  PRESET_SEAT_AVATAR_CLASS,
  PRESET_MENU_AVATAR_CLASS,
  PRESET_MENU_ATTR,
  PRESET_ITEM_ATTR,
  PRESET_DESC_ATTR,
  PRESET_DUPLICATE_ATTR,
  PRESET_SEAT_ATTR,
  PRESET_ICON_HIDDEN_ATTR,
  PRESET_ID_ATTR,
  AGENT_PRESET_CHANGED_EVENT,
  PRESET_AVATAR_HOST_KEY,
  SEAT_AVATAR_SIZE_PX,
  MENU_AVATAR_SIZE_PX,
  MENU_ITEM_MIN_HEIGHT_PX,
  AGENT_PRESET_AVATARS,
  AGENT_PRESET_NAMES,
  BUILTIN_EXPERT_COVERS,
  resolvePresetCoverUrl,
  registerAgentPresetAvatar,
  clearAgentPresetAvatarOverrides,
  readAgentPresetAvatarOverrides,
  resolveAgentPresetId,
  resolveAgentPresetAvatar,
} from './agent-preset-catalog.js'
import {
  isAgentPresetSeatButton,
  findAgentPresetSeat,
  seatLabelText,
  syncSeatAvatar,
  isAgentPresetMenuItem,
  findAgentPresetMenus,
  syncMenuAvatars,
  applyAgentPresetAvatars,
  clearInjectedAvatars,
} from './agent-preset-dom.js'

export {
  PRESET_SEAT_AVATAR_CLASS,
  PRESET_MENU_AVATAR_CLASS,
  PRESET_MENU_ATTR,
  PRESET_ITEM_ATTR,
  PRESET_DESC_ATTR,
  PRESET_DUPLICATE_ATTR,
  PRESET_SEAT_ATTR,
  PRESET_ICON_HIDDEN_ATTR,
  PRESET_ID_ATTR,
  AGENT_PRESET_CHANGED_EVENT,
  PRESET_AVATAR_HOST_KEY,
  SEAT_AVATAR_SIZE_PX,
  MENU_AVATAR_SIZE_PX,
  MENU_ITEM_MIN_HEIGHT_PX,
  AGENT_PRESET_AVATARS,
  AGENT_PRESET_NAMES,
  BUILTIN_EXPERT_COVERS,
  resolvePresetCoverUrl,
  registerAgentPresetAvatar,
  clearAgentPresetAvatarOverrides,
  readAgentPresetAvatarOverrides,
  resolveAgentPresetId,
  resolveAgentPresetAvatar,
  isAgentPresetSeatButton,
  findAgentPresetSeat,
  seatLabelText,
  syncSeatAvatar,
  isAgentPresetMenuItem,
  findAgentPresetMenus,
  syncMenuAvatars,
  applyAgentPresetAvatars,
  clearInjectedAvatars,
}

/* ── Install / teardown ──────────────────────────────────────────────────── */

/**
 * The live install. It is an object with its own identity rather than a set of
 * module-level fields, because several installs can take turns on one document
 * while callbacks queued by the earlier ones are still in flight.
 * @type {{ doc: Document, token: symbol, disposer: () => void, structural: MutationObserver | null, clickListener: (() => void) | null } | null}
 */
let activeInstall = null
/** Bumped on every install. A pass queued under an older install never runs. */
let generation = 0
/** The generation token of the live install; null while nothing is installed. */
let activeToken = null
/** Coalesces a mutation burst into one apply per microtask. */
let scheduled = false
/** Set while this module writes, so its own records are not re-processed. */
let applying = false
/** Seat <-> its dedicated observer, watching only that chip's own label. */
let seatObservers = new Map()
/** Menu row <-> its dedicated observer, for a late-updated row name. */
let menuObservers = new Map()

/**
 * Counters for `agentPresetEnhancerState()`. They observe the observer pool
 * rather than any single role in it, so a fix that drops the whole-document
 * feed still registers as "one observer watching something narrower".
 */
const observerStats = { created: 0, disconnected: 0 }

/**
 * @param {MutationObserver} watcher
 */
function disconnectObserver(watcher) {
  try { watcher.disconnect() } catch { /* the observer is already dead */ }
  observerStats.disconnected += 1
}

/**
 * Release the document-level structural observer and click listener owned by one install.
 * @param {{ doc: Document, structural: MutationObserver | null, clickListener: (() => void) | null } | null | undefined} install
 */
function releaseInstallHooks(install) {
  if (!install) return
  if (install.structural) disconnectObserver(install.structural)
  if (install.clickListener && install.doc && typeof install.doc.removeEventListener === 'function') {
    install.doc.removeEventListener('click', install.clickListener, true)
  }
}

/**
 * Observe exactly one node's own subtree, and only while the install that asked
 * for it is still live. The liveness re-read after `observe` closes the window
 * where a teardown lands inside this call.
 * @param {Element} target
 * @param {boolean} withCharacterData true for a chip or row whose *text* changes
 * @returns {MutationObserver | null} null when the watcher could not be attached
 */
function watchNode(target, withCharacterData) {
  const MutationObserverCtor = globalThis.MutationObserver
  if (typeof MutationObserverCtor !== 'function' || !target) return null
  const isMounted = () => activeToken !== null
  const watcher = new MutationObserverCtor(() => { if (isMounted()) scheduleSync() })
  watcher.observe(target, {
    childList: true,
    subtree: true,
    ...(withCharacterData ? { characterData: true } : {}),
  })
  if (!isMounted()) {
    watcher.disconnect()
    return null
  }
  observerStats.created += 1
  return watcher
}

/**
 * Observe the chip. A React re-render swaps the label's text node rather than
 * mutating it, so a row- or text-level watcher on this one node covers every way
 * the selected expert can change — without watching the whole document.
 * @param {Element} seat
 */
function watchSeat(seat) {
  if (seatObservers.has(seat)) return
  const watcher = watchNode(seat, true)
  if (watcher) seatObservers.set(seat, watcher)
}

/**
 * Observe one preset row, so a row whose name arrives after the row itself still
 * gets its face. Unlike the chip, a menu row is portaled and re-rendered often,
 * so its observer is pooled per row and released by the pool sweep.
 * @param {Element} item
 */
function watchMenuItem(item) {
  if (menuObservers.has(item)) return
  const watcher = watchNode(item, true)
  if (watcher) menuObservers.set(item, watcher)
}

/**
 * Ensure the seat and menu-row observers cover exactly the nodes on screen. Rows
 * React removed while the enhancer was live are released here, so the pool
 * cannot grow with a session.
 * @param {Document} doc
 */
function syncWatcherPool(doc) {
  const seat = findAgentPresetSeat(doc)
  for (const [watched] of seatObservers) {
    if (!watched.isConnected) {
      disconnectObserver(seatObservers.get(watched))
      seatObservers.delete(watched)
    }
  }
  if (seat) watchSeat(seat)

  /** @type {Set<Element>} */
  const live = new Set()
  for (const { items } of findAgentPresetMenus(doc)) {
    for (const item of items) live.add(item)
  }
  for (const [watched] of menuObservers) {
    if (!live.has(watched) || !watched.isConnected) {
      disconnectObserver(menuObservers.get(watched))
      menuObservers.delete(watched)
    }
  }
  for (const item of live) watchMenuItem(item)
}

/** Scheduled pass. The token is captured at schedule time; see `runApply`. */
let runScheduled = () => {}

/** Coalesce a mutation burst into one pass per microtask. */
function scheduleSync() {
  if (scheduled || applying || activeToken === null) return
  scheduled = true
  const token = activeToken
  queueMicrotask(() => {
    scheduled = false
    runScheduled(token)
  })
}

/**
 * True when one mutation record touches something this module decorates.
 * Everything else — the transcript streaming token by token, unrelated chrome,
 * a foreign menu — is dropped here, so the pass below never sees it.
 *
 * Two shapes matter: an element arriving in the composer or in a portal (the
 * chip and its menu are both React-owned, so a switch re-creates them), and the
 * popup opening or closing. `characterData` is deliberately absent: text inside
 * the chip or a row is covered by that node's own watcher (D3).
 * @param {MutationRecord} record
 * @returns {boolean}
 */
function isRelevantRecord(record) {
  const node = record.target
  if (!node || node.nodeType !== 1 || typeof node.closest !== 'function') return false

  if (record.type === 'attributes') {
    return isAgentPresetSeatButton(node) || !!node.closest(`[${PRESET_SEAT_ATTR}]`)
  }
  if (record.type !== 'childList') return false

  const added = record.addedNodes ?? []
  if (added.length === 0) return false
  if (node.matches('[role="menu"]')) return true
  if (node.closest(`[${PRESET_SEAT_ATTR}]`) || node.closest(`[${PRESET_MENU_ATTR}="true"]`)) return true
  for (const child of added) {
    if (child.nodeType !== 1) continue
    if (child.matches?.('[role="menu"]')) return true
    if (child.matches?.(`[${PRESET_ITEM_ATTR}]`)) return true
    // A row React swapped in arrives under a wrapper, so the row itself is only
    // reachable by query. The class probe is what keeps this off the hot path.
    if (child.querySelector?.('[class*="itemName"]') && isAgentPresetMenuItem(child)) return true
    if (isAgentPresetSeatButton(child)) return true
    if (child.querySelector?.('[class*="seatLabel"]')) return true
  }
  return false
}

/**
 * @param {MutationRecord[]} records
 * @returns {boolean}
 */
function hasRelevantRecord(records) {
  for (const record of records) {
    if (isRelevantRecord(record)) return true
  }
  return false
}

/**
 * Count the watchers currently attached, for tests and for a host that wants to
 * assert the enhancer is idle.
 * @returns {{ generation: number, installed: boolean, observerCreated: number, observerDisconnected: number, seatsObserved: number, menuRowsObserved: number }}
 */
export function agentPresetEnhancerState() {
  return {
    generation,
    installed: activeToken !== null,
    observerCreated: observerStats.created,
    observerDisconnected: observerStats.disconnected,
    seatsObserved: seatObservers.size,
    menuRowsObserved: menuObservers.size,
  }
}

/**
 * Release every per-node watcher. Called on install (a superseding install may
 * not inherit the previous one's pool) and on teardown.
 */
function dropWatchers() {
  for (const watcher of seatObservers.values()) disconnectObserver(watcher)
  seatObservers.clear()
  for (const watcher of menuObservers.values()) disconnectObserver(watcher)
  menuObservers.clear()
}

/**
 * Install the enhancer: one structural `MutationObserver` on the composer card,
 * per-node watchers on the chip and the open preset rows, and a capture-phase
 * click listener (the picker menu is portaled to `<body>`, so it arrives as a
 * mutation rather than as a child of the chip).
 *
 * Installing supersedes the previous install: its structural observer and click
 * listener are released, its generation is retired and its disposer becomes
 * inert (D2), and any pass it had already queued returns without writing (D1).
 * Observing the composer and the open menu nodes instead of the whole document
 * keeps typed text and unrelated chrome out of the pass (D3).
 * @param {Document | undefined} doc
 * @returns {() => void} disposer, bound to this install's generation
 */
export function installAgentPresetAvatarEnhancer(doc = globalThis.document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return () => {}
  const previous = activeInstall
  releaseInstallHooks(previous)
  scheduled = false
  dropWatchers()

  const token = Symbol('omnimux-preset-avatar-install')
  activeToken = token
  generation += 1

  /** @param {symbol} passToken the generation this pass was scheduled under */
  const runApply = (passToken) => {
    // D1: a pass queued by an install that has since been torn down — or
    // superseded — must not touch the document. The doc used is the live
    // install's, never a closure over the document of a dead one.
    if (passToken !== activeToken || !activeInstall) return
    if (applying) return
    scheduled = false
    applying = true
    try {
      applyAgentPresetAvatars(activeInstall.doc)
      syncWatcherPool(activeInstall.doc)
    } finally {
      applying = false
    }
  }
  runScheduled = runApply

  // One structural observer on the document body: the chip is re-created by
  // React inside the composer, and the popup is portaled straight to `<body>`,
  // so both arrive here. Its record filter is what keeps the transcript off the
  // hot path — see `isRelevantRecord`.
  let structural = null
  const portalHost = doc.body ?? doc.documentElement
  if (portalHost) {
    const candidate = createObserver((records) => {
      if (activeToken !== token) return
      if (hasRelevantRecord(records)) scheduleSync()
    })
    if (candidate) {
      candidate.observe(portalHost, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-expanded'],
      })
      observerStats.created += 1
      structural = candidate
    }
  }

  let attachedClickListener = null
  if (typeof doc.addEventListener === 'function') {
    const onDocClick = () => { scheduleSync() }
    doc.addEventListener('click', onDocClick, true)
    attachedClickListener = onDocClick
  }

  // D2: the teardown runs only while this install is still the live one, so
  // calling the previous install's disposer cannot strip the current install's
  // observers or injected avatars.
  const disposer = () => {
    if (activeToken !== token) return
    teardown()
  }
  activeInstall = {
    doc,
    token,
    disposer,
    structural,
    clickListener: attachedClickListener,
  }

  runApply(token)
  return disposer
}

/**
 * Builds a mutation observer, or null when the host has none.
 * @param {(records: MutationRecord[]) => void} onRecords
 * @returns {MutationObserver | null}
 */
function createObserver(onRecords) {
  const Ctor = globalThis.MutationObserver
  if (typeof Ctor !== 'function') return null
  return new Ctor(onRecords)
}

/** Retire the live install and remove everything it wrote. */
function teardown() {
  const install = activeInstall
  activeToken = null
  activeInstall = null
  runScheduled = () => {}
  scheduled = false
  releaseInstallHooks(install)
  dropWatchers()

  if (install?.doc) clearInjectedAvatars(install.doc)
}

/**
 * Remove every injected node and marker, and stop observing. Safe to call when
 * nothing was installed.
 *
 * The live install is torn down; a disposer returned by an earlier install is
 * inert and leaves the live one alone.
 */
export function uninstallAgentPresetAvatarEnhancer() {
  teardown()
}

/** Test-only: uninstall and drop runtime-pinned avatars. */
export function resetAgentPresetEnhancerForTests() {
  uninstallAgentPresetAvatarEnhancer()
  clearAgentPresetAvatarOverrides()
  delete globalThis[PRESET_AVATAR_HOST_KEY]
}

/**
 * Styles the enhancer depends on. `styles.js` interpolates this into `HUB_CSS`,
 * so the injected markers and the rules acting on them ship as one block and
 * cannot drift apart.
 *
 * Description hiding is scoped to the preset menu. A bare
 * `[class*="itemDesc"]` would also match the slash/trigger candidate menu's
 * `…_itemDescription` rows and strip descriptions from an unrelated composer
 * surface; `[data-omnimux-preset-desc]` plus the menu-scoped selector cover
 * every row of this menu instead.
 */
export const AGENT_PRESET_AVATAR_CSS = `
/* ── Agent preset seat: expert avatar, single-line picker rows, no descriptions ── */
[class*="AgentPresetSeat_itemDesc"],
[data-omnimux-preset-desc],
[data-omnimux-preset-menu] [class*="itemDesc"] {
  display: none !important;
}

/* The fixed three-node outline glyph yields to the expert's avatar. */
[data-omnimux-preset-icon-hidden] {
  display: none !important;
}

/* The row itself. Production ships hashed class names (both _<local>_<hash> and
   <hash>_<local>), so the row is matched by the marker this module writes plus
   scoped attribute/local-name selectors; the unhashed name is kept for legacy
   builds, with :not() guards so child elements never inherit the row's padding.
   Height and width carry !important because the host styles this row too: an
   equal-or-higher-specificity host rule would otherwise win on source order and
   the picker would drift back to a tall, wide panel. */
[class*="AgentPresetSeat_item"]:not([class*="AgentPresetSeat_itemName"]):not([class*="AgentPresetSeat_itemDesc"]):not([class*="AgentPresetSeat_itemLabel"]),
[data-omnimux-preset-menu] [class*="_item"]:not([class*="itemName"]):not([class*="itemDesc"]):not([class*="itemLabel"]),
[data-omnimux-preset-item] {
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  gap: 8px !important;
  min-height: ${MENU_ITEM_MIN_HEIGHT_PX}px !important;
  max-width: 280px !important;
  padding: 8px 10px !important;
  box-sizing: border-box !important;
}

/* Duplicate preset options are hidden completely, overriding row layout rules. */
[data-omnimux-preset-duplicate],
[data-omnimux-preset-item][data-omnimux-preset-duplicate] {
  display: none !important;
}

/* One line per expert: the name truncates instead of wrapping. */
[data-omnimux-preset-menu] [class*="itemName"] {
  min-width: 0;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The active row keeps its check, pinned to the right edge of the row. */
[data-omnimux-preset-item] > [class*="check"],
[data-omnimux-preset-item] > svg {
  flex: none !important;
  margin-left: auto !important;
}

[data-omnimux-preset-item] > [class*="itemLabel"] {
  flex: 1 1 auto !important;
  min-width: 0;
}

.omnimux-preset-seat-avatar {
  width: ${SEAT_AVATAR_SIZE_PX}px;
  height: ${SEAT_AVATAR_SIZE_PX}px;
  border-radius: 50%;
  flex: none;
  display: block;
  object-fit: cover;
  background: var(--dsw-alias-bg-layer-2, transparent);
  box-shadow: 0 0 0 1px var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.28)), 0 1px 2px var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.25));
}

.omnimux-preset-menu-avatar {
  width: ${MENU_AVATAR_SIZE_PX}px;
  height: ${MENU_AVATAR_SIZE_PX}px;
  border-radius: 50%;
  flex: none;
  display: block;
  object-fit: cover;
  background: var(--dsw-alias-bg-layer-2, transparent);
  box-shadow: 0 0 0 1px var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.24));
}
`
