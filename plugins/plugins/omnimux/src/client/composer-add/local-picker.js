import { hasDesktopFilePicker, requestFilePicker } from 'dsh-ui-kit/native-file-picker'
import { resolveNativeFilesBridge } from '../attachments/native-files-bridge.js'
import { resolveComposerCard, shouldOpenComposerMenuBelow } from '@omnimux/client-shared/composer-geometry'
import { COMPOSER_OVERLAY_OPEN_EVENT, triggerNativeFileInput } from '../composer-commands-i18n.js'
import { inferKindFromName, MAX_ATTACHMENTS } from './kind.js'

const PICK_ENDPOINT = '/omnimux/composer/attachments/pick'
const READ_SELECTED_ENDPOINT = '/omnimux/composer/attachments/read-selected'
const POPOVER_ID = 'omnimux-local-picker-popover'
const DEDUPE_WINDOW_MS = 350

const RASTER_IMAGE_MIMES = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
})

const FILE_OPTION_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 1.8H4a1.2 1.2 0 0 0-1.2 1.2v10A1.2 1.2 0 0 0 4 14.2h8a1.2 1.2 0 0 0 1.2-1.2V5.5L9.5 1.8Z"/><path d="M9.5 1.8V5.5h3.7"/></svg>'
const FOLDER_OPTION_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.2A1.2 1.2 0 0 1 3.2 3h2.6l1.3 1.5h5.7A1.2 1.2 0 0 1 14 5.7v6.1A1.2 1.2 0 0 1 12.8 13H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z"/><path d="M2 6.6h12"/></svg>'

/**
 * Strip trailing slashes while preserving POSIX root `/` and Windows drive roots like `C:\`.
 * @param {unknown} rawPath
 * @returns {string}
 */
export function normalizeLocalPath(rawPath) {
  if (typeof rawPath !== 'string') return ''
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  if (/^\/+$/.test(trimmed)) return '/'
  if (/^[A-Za-z]:[\\/]+$/.test(trimmed)) return `${trimmed.slice(0, 2)}${trimmed[2]}`
  return trimmed.replace(/[\\/]+$/u, '')
}

/**
 * Return the final segment of a local POSIX or Windows path.
 * @param {unknown} rawPath
 * @returns {string}
 */
export function basenameOfLocalPath(rawPath) {
  const normalized = normalizeLocalPath(rawPath)
  if (!normalized) return ''
  if (normalized === '/') return '/'
  const parts = normalized.split(/[\\/]/u).filter(Boolean)
  return parts.at(-1) || normalized
}

/**
 * Extract uppercase extension (without leading dot), or empty string.
 * @param {string} name
 * @returns {string}
 */
function extensionOfName(name) {
  const match = /\.([a-zA-Z0-9_-]+)$/.exec(String(name || ''))
  return match ? match[1].toUpperCase() : ''
}

/**
 * Return MIME type for raster image extensions allowed through native upload.
 * @param {string} fileName
 * @returns {string}
 */
export function inferLocalMime(fileName) {
  const ext = extensionOfName(fileName).toLowerCase()
  return RASTER_IMAGE_MIMES[ext] || ''
}

function isMacDesktop(doc, win) {
  const platformAttr = doc?.body?.dataset?.dshDesktopPlatform
  if (platformAttr) return String(platformAttr).toLowerCase() === 'darwin'
  const navPlatform = win?.navigator?.platform || ''
  return /mac/i.test(String(navPlatform))
}

function usableSession(id) {
  return Boolean(id) && id !== 'default'
}

function formatSummary(t, counts) {
  const fill = (key, vars) => t(key, vars).replace(/\{(\w+)\}/g, (match, name) => (
    vars?.[name] == null ? match : String(vars[name])
  ))
  const parts = []
  if (counts.added) parts.push(fill('composerAdd.toast.added', { n: counts.added }))
  if (counts.duplicate) parts.push(fill('composerAdd.toast.duplicate', { n: counts.duplicate }))
  if (counts.quota) parts.push(fill('composerAdd.toast.quota'))
  if (counts.failed) parts.push(fill('composerAdd.toast.failed', { n: counts.failed }))
  const sep = t('composerAdd.cat.all') === 'All' ? ', ' : '，'
  return parts.join(sep)
}

function buildFolderPayload(rawPath) {
  const normalized = normalizeLocalPath(rawPath)
  if (!normalized) return null
  const name = basenameOfLocalPath(normalized) || normalized
  return {
    sourcePlugin: 'omnimux',
    kind: 'folder',
    entityId: normalized,
    title: name,
    extension: 'FOLDER',
    relativePath: normalized,
    absolutePath: normalized,
    metadata: {
      isDirectory: true,
      localPath: normalized,
    },
  }
}

function buildLocalFilePayload(rawPath) {
  const normalized = normalizeLocalPath(rawPath)
  if (!normalized) return null
  const name = basenameOfLocalPath(normalized) || normalized
  const ext = extensionOfName(name)
  return {
    sourcePlugin: 'omnimux',
    kind: inferKindFromName(name, normalized),
    entityId: normalized,
    title: name,
    extension: ext || 'FILE',
    relativePath: normalized,
    absolutePath: normalized,
    metadata: {
      localFile: true,
      localPath: normalized,
    },
  }
}

function ensurePopoverStyles(doc) {
  if (!doc?.head) return
  const STYLE_ID = 'omnimux-local-picker-styles'
  if (doc.getElementById(STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.textContent = `
    #${POPOVER_ID} {
      position: fixed;
      z-index: 1200;
      min-width: 184px;
      padding: 6px;
      border-radius: 12px;
      border: 1px solid var(--dsw-alias-border-l2);
      background: var(--dsw-alias-bg-layer-2);
      box-shadow: var(--dsw-shadow-lv3);
      display: flex;
      flex-direction: column;
      gap: 2px;
      box-sizing: border-box;
    }
    #${POPOVER_ID} .omx-local-picker-opt {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 8px 10px;
      border: none;
      border-radius: 8px;
      background: transparent;
      color: var(--dsw-alias-label-primary);
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      line-height: 18px;
      text-align: left;
      cursor: pointer;
    }
    #${POPOVER_ID} .omx-local-picker-opt:hover,
    #${POPOVER_ID} .omx-local-picker-opt:focus-visible {
      background: var(--dsw-alias-interactive-bg-hover);
      outline: none;
    }
    #${POPOVER_ID} .omx-local-picker-icon {
      width: 16px;
      height: 16px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--dsw-alias-label-secondary);
      flex-shrink: 0;
    }
  `
  doc.head.appendChild(style)
}

function positionPopover(popover, doc, win) {
  const anchor = doc.querySelector?.('[data-composer-card] button[aria-haspopup="listbox"]')
    || doc.querySelector?.('[data-composer-card]')
  const card = resolveComposerCard(anchor, doc)
  const vWidth = win?.innerWidth || 1024
  const vHeight = win?.innerHeight || 768
  const rect = anchor?.getBoundingClientRect?.()
  if (!rect) {
    popover.style.left = `${Math.max(12, Math.floor(vWidth / 2 - 96))}px`
    popover.style.top = `${Math.max(12, Math.floor(vHeight / 2 - 48))}px`
    return
  }
  const width = 192
  const height = 88
  const left = Math.min(Math.max(8, Math.round(rect.left)), Math.max(8, vWidth - width - 8))
  const cardRect = card?.getBoundingClientRect?.() ?? rect
  const placeBelow = shouldOpenComposerMenuBelow(card || anchor, win, { minSpaceBelow: height + 16 })
  const top = placeBelow
    ? Math.min(Math.max(8, vHeight - height - 8), Math.round(Math.max(rect.bottom, cardRect.bottom) + 6))
    : Math.max(8, Math.round(Math.min(rect.top, cardRect.top) - height - 6))
  popover.setAttribute('data-placement', placeBelow ? 'bottom' : 'top')
  popover.style.left = `${left}px`
  popover.style.top = `${top}px`
}

/**
 * Create the local file-and-folder picker controller shared by composer-add commands.
 * @param {Document} doc
 * @param {{
 *   t: (key: string, vars?: object) => string,
 *   store: import('@omnimux/client-shared/attachments-store').AttachmentStore,
 *   getCurrentSessionId: () => string | undefined,
 *   notify: (message: string) => void,
 *   fetchImpl?: typeof fetch,
 *   desktop?: any,
 *   windowObj?: any,
 *   now?: () => number,
 * }} options
 */
export function createLocalPickerController(doc, options) {
  const {
    t,
    store,
    getCurrentSessionId,
    notify,
  } = options
  const win = options.windowObj || doc?.defaultView || (typeof window !== 'undefined' ? window : null)
  const fetchFn = options.fetchImpl || (typeof fetch === 'function' ? fetch : null)
  const nowFn = options.now || (() => Date.now())
  let disposed = false
  let lastTriggerAt = 0
  let picking = false
  let closePopover = null

  const getDesktop = () => (options.desktop !== undefined ? options.desktop : win?.dshDesktop)

  const resolveSession = (sessionId) => {
    const current = getCurrentSessionId()
    if (usableSession(sessionId)) {
      if (!usableSession(current) || current === sessionId) return sessionId
      return null
    }
    return usableSession(current) ? current : null
  }

  function dismissPopover() {
    if (closePopover) {
      const fn = closePopover
      closePopover = null
      fn()
    }
  }

  async function readAuthorizedImageFile(path, name, mime) {
    if (!fetchFn) return null
    const response = await fetchFn(READ_SELECTED_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    })
    if (!response.ok) return null
    const blob = await response.blob()
    const type = blob.type || mime
    const FileCtor = win?.File || (typeof File !== 'undefined' ? File : null)
    if (!FileCtor) return null
    return new FileCtor([blob], name, { type })
  }

  async function ingestPickedEntries(sessionId, entries) {
    if (disposed || !Array.isArray(entries) || entries.length === 0) return
    const counts = { added: 0, duplicate: 0, quota: 0, failed: 0 }
    const nativeBridge = resolveNativeFilesBridge(win, sessionId)
    const canTryNative = Boolean(nativeBridge && typeof nativeBridge.add === 'function')

    const recordStorePayload = (payload) => {
      if (!payload) {
        counts.failed += 1
        return
      }
      const res = store.addAttachment(sessionId, payload)
      if (res?.ok) counts.added += 1
      else if (res?.reason === 'duplicate') counts.duplicate += 1
      else if (res?.reason === 'quota-exceeded') counts.quota += 1
      else counts.failed += 1
    }

    for (const rawEntry of entries) {
      if (disposed) return
      const entryPath = typeof rawEntry === 'string' ? rawEntry : rawEntry?.path
      const normalized = normalizeLocalPath(entryPath)
      if (!normalized) {
        counts.failed += 1
        continue
      }
      const entryKind = typeof rawEntry === 'object' && rawEntry?.kind === 'directory' ? 'directory' : 'file'
      if (entryKind === 'directory') {
        recordStorePayload(buildFolderPayload(normalized))
        continue
      }
      const name = basenameOfLocalPath(normalized) || normalized
      const mime = inferLocalMime(name)
      if (mime && canTryNative) {
        const currentNativeCount = typeof nativeBridge.list === 'function' ? nativeBridge.list().length : 0
        const currentStoreCount = store.getSnapshot(sessionId).length
        if (currentNativeCount + currentStoreCount >= MAX_ATTACHMENTS) {
          counts.quota += 1
          continue
        }
        try {
          const fileObj = await readAuthorizedImageFile(normalized, name, mime)
          if (disposed) return
          if (fileObj) {
            const addedNative = await nativeBridge.add([fileObj])
            if (addedNative?.ok) {
              counts.added += 1
              continue
            }
          }
        } catch (error) {
          console.warn('[local-picker] failed to load authorized image, falling back to local file card:', error?.message || error)
        }
      }
      recordStorePayload(buildLocalFilePayload(normalized))
    }

    if (disposed) return
    if (counts.duplicate || counts.quota || counts.failed) {
      notify(formatSummary(t, counts))
    }
    if (counts.added > 0) {
      win?.__omnimuxComposerActions?.revealAttachments?.()
    }
  }

  function entriesFromResult(body, requestedKind = 'file-or-directory') {
    if (Array.isArray(body?.entries) && body.entries.length > 0) {
      return body.entries
    }
    const paths = Array.isArray(body?.paths) ? body.paths : (body?.path ? [body.path] : [])
    const fallbackKind = requestedKind === 'directory' ? 'directory' : 'file'
    return paths.map((path) => ({ path, kind: fallbackKind }))
  }

  async function runDesktopPick(sessionId, kind) {
    if (picking || disposed) return
    picking = true
    try {
      const result = await requestFilePicker(
        { kind, multiple: true, prompt: t('composerAdd.pickPrompt') },
        async () => ({ ok: false, status: 503, body: { path: null, paths: [], error: 'picker-unavailable', message: '' } }),
        getDesktop(),
      )
      if (disposed) return
      if (!result?.ok) {
        const code = result?.body?.error
        if (kind === 'file-or-directory' && (code === 'picker-invalid-request' || code === 'picker-unsupported')) {
          showTwoOptionPopover(sessionId)
          return
        }
        if (result?.body?.message) notify(result.body.message)
        return
      }
      const entries = entriesFromResult(result.body, kind)
      if (entries.length === 0) return
      await ingestPickedEntries(sessionId, entries)
    } finally {
      picking = false
    }
  }

  async function runWebPick(sessionId) {
    if (picking || disposed || !fetchFn) {
      if (!fetchFn) triggerNativeFileInput(doc)
      return
    }
    picking = true
    try {
      const response = await fetchFn(PICK_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'file-or-directory', multiple: true, prompt: t('composerAdd.pickPrompt') }),
      })
      if (disposed) return
      let json = {}
      try {
        json = await response.json()
      } catch (error) {
        console.warn('[local-picker] failed to parse pick response JSON:', error?.message || error)
        json = {}
      }
      if (response.status === 501 || json?.error === 'picker-unsupported') {
        triggerNativeFileInput(doc)
        return
      }
      if (!response.ok) {
        if (json?.message) notify(json.message)
        return
      }
      const entries = entriesFromResult(json, 'file-or-directory')
      if (entries.length === 0) return
      await ingestPickedEntries(sessionId, entries)
    } catch (error) {
      console.warn('[local-picker] web pick failed, falling back to native file input:', error?.message || error)
      if (!disposed) triggerNativeFileInput(doc)
    } finally {
      picking = false
    }
  }

  function showTwoOptionPopover(sessionId) {
    dismissPopover()
    if (!doc?.body || typeof doc.createElement !== 'function') return
    ensurePopoverStyles(doc)

    const popover = doc.createElement('div')
    popover.id = POPOVER_ID
    popover.setAttribute('role', 'menu')
    popover.setAttribute('aria-label', t('composerAdd.pickMenuLabel'))

    const makeOption = (kind, svg, label) => {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = 'omx-local-picker-opt'
      btn.setAttribute('role', 'menuitem')
      btn.dataset.pickKind = kind
      const icon = doc.createElement('span')
      icon.className = 'omx-local-picker-icon'
      icon.innerHTML = svg
      const text = doc.createElement('span')
      text.textContent = label
      btn.appendChild(icon)
      btn.appendChild(text)
      btn.addEventListener('click', (event) => {
        event.stopPropagation()
        dismissPopover()
        // Invoke synchronously inside the click handler to retain navigator.userActivation.
        void runDesktopPick(sessionId, kind)
      })
      return btn
    }

    const fileBtn = makeOption('file', FILE_OPTION_SVG, t('composerAdd.pickFileOption'))
    const folderBtn = makeOption('directory', FOLDER_OPTION_SVG, t('composerAdd.pickFolderOption'))
    popover.appendChild(fileBtn)
    popover.appendChild(folderBtn)
    doc.body.appendChild(popover)
    positionPopover(popover, doc, win)
    fileBtn.focus?.()

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        dismissPopover()
      }
    }
    const onPointerDown = (event) => {
      if (!popover.contains(event.target)) {
        dismissPopover()
      }
    }
    const onOverlayOpen = (event) => {
      if (event?.detail?.id && event.detail.id !== 'local-picker') {
        dismissPopover()
      }
    }
    doc.addEventListener('keydown', onKeyDown, true)
    doc.addEventListener('pointerdown', onPointerDown, true)
    win?.addEventListener?.(COMPOSER_OVERLAY_OPEN_EVENT, onOverlayOpen)

    closePopover = () => {
      doc.removeEventListener('keydown', onKeyDown, true)
      doc.removeEventListener('pointerdown', onPointerDown, true)
      win?.removeEventListener?.(COMPOSER_OVERLAY_OPEN_EVENT, onOverlayOpen)
      popover.remove()
    }
  }

  return {
    openFile(sessionId) {
      if (disposed) return
      const now = nowFn()
      if (now - lastTriggerAt < DEDUPE_WINDOW_MS) return
      lastTriggerAt = now

      const targetSessionId = resolveSession(sessionId)
      if (!targetSessionId) {
        if (!usableSession(getCurrentSessionId())) notify(t('composerAdd.needSession'))
        return
      }
      if (hasDesktopFilePicker(getDesktop())) {
        if (isMacDesktop(doc, win)) {
          // Call synchronously on the initiating gesture without awaiting first.
          void runDesktopPick(targetSessionId, 'file-or-directory')
          return
        }
        showTwoOptionPopover(targetSessionId)
        return
      }
      void runWebPick(targetSessionId)
    },
    ingestPickedEntries,
    dispose() {
      disposed = true
      dismissPopover()
    },
  }
}
