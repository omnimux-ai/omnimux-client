/**
 * The standalone editor uses the native workbench tab registered in index.js.
 * Sidebar actions must not call `open()`, which would also claim the product stage.
 * Canvas sessions are bucketed per `sessionId` so opening a composition node
 * in Session A stays scoped to Session A and switching to Session B in the
 * same workspace returns Session B to the canvas.
 *
 * @param {() => { claim: (id: string) => void, release: (id: string) => void, PRODUCT_STAGE_EVENT: string, readBox: () => { top: number, left: number, width: number, height: number } }} getStage
 */
import {
  OMNIMUX_CLIP_CLOSE,
  OMNIMUX_CLIP_PROGRESS,
  OMNIMUX_CLIP_SAVE,
  isCanvasClipBinding,
  isProgressClipEditorPayload,
  isSaveClipEditorPayload,
} from './clip-events.js'

const PRODUCT_STAGE_EVENT = 'dsh-product-stage'
const STAGE_ID = 'omnimux-clip'
const DEFAULT_SESSION_BUCKET = '__default__'
const EMPTY_BOX = Object.freeze({ top: 0, left: 0, width: 0, height: 0 })

let globalActiveStageStore = null

function resolveSessionId(explicit) {
  if (typeof explicit === 'string' && explicit && explicit !== 'default') return explicit
  try {
    const wbSid = typeof window !== 'undefined' ? window.__omnimuxWorkbench?.getCurrentSessionId?.() : undefined
    if (typeof wbSid === 'string' && wbSid && wbSid !== 'default') return wbSid
  } catch (error) {
    console.debug('[Clip] Could not read active workbench session.', error?.name)
  }
  return DEFAULT_SESSION_BUCKET
}

function exportKey(sessionId, nodeId) {
  return JSON.stringify([sessionId, nodeId])
}

export function getActiveClipStageStore() {
  return globalActiveStageStore
}

export function getActiveClipSession(sessionId) {
  return globalActiveStageStore?.getSessionSnapshot(sessionId) ?? null
}

export function createStageStore(getStage) {
  // Overlay is canvas-portal only. Do not restore a leftover product-stage
  // claim from localStorage — that chrome hides the right sidebar host.
  let standaloneOpen = false

  /** @type {Map<string, { source: 'canvas' | 'sidebar' | 'agent', sessionId?: string, workspaceId?: string, nodeId?: string, nodeTitle?: string, projectId?: string, draftSchema?: unknown, upstreamInputs?: unknown, mediaReturn?: unknown, queued?: boolean }>} */
  const canvasSessions = new Map()

  const listeners = new Set()
  // Legacy asynchronous progress callbacks carry only nodeId. Once a node id
  // has referred to two bindings, those callbacks cannot identify their origin.
  const seenBindings = new Map()
  // Zero-progress callbacks can repeat. Keep the render binding until the
  // upload starts, then track each request in its own lifetime.
  const pendingExports = new Map()
  const pendingUploads = new Set()

  function retireUpload(upload) {
    pendingUploads.delete(upload)
    const key = exportKey(upload.sessionId, upload.binding.nodeId)
    if (pendingExports.get(key)?.binding === upload.binding) pendingExports.delete(key)
  }

  function settleUpload(upload) {
    const { workspaceId, nodeId, projectId } = upload.binding
    // Set iteration is in request order. Once this result is applied, earlier
    // requests for the same binding can no longer change the canvas.
    for (const earlier of pendingUploads) {
      const binding = earlier.binding
      if (earlier.sessionId === upload.sessionId
        && binding.workspaceId === workspaceId && binding.nodeId === nodeId && binding.projectId === projectId) {
        retireUpload(earlier)
      }
      if (earlier === upload) break
    }
  }

  function emit() {
    for (const listener of listeners) listener()
  }

  const handleStageEvent = (event) => {
    const id = event instanceof CustomEvent ? event.detail?.id : undefined
    const sid = resolveSessionId()
    // 画布联动模式下与 omnimux-workflow 共存，不被工作流 Stage 声明关闭
    if (canvasSessions.has(sid)) {
      if (id && id !== STAGE_ID && id !== 'omnimux-workflow') {
        canvasSessions.delete(sid)
        emit()
      }
      return
    }
    if (id !== STAGE_ID && standaloneOpen) {
      standaloneOpen = false
      emit()
    } else if (id === STAGE_ID && !standaloneOpen) {
      standaloneOpen = true
      emit()
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(PRODUCT_STAGE_EVENT, handleStageEvent)
  }

  function readBox() {
    let stage
    try {
      stage = typeof getStage === 'function' ? getStage() : undefined
    } catch {
      return EMPTY_BOX
    }
    if (!stage || typeof stage.readBox !== 'function') return EMPTY_BOX
    let box
    try {
      box = stage.readBox()
    } catch {
      return EMPTY_BOX
    }
    if (!box || typeof box !== 'object') return EMPTY_BOX
    // 仅提取最小标量叶子字段，避免活数据泄漏
    const top = typeof box.top === 'number' ? box.top : 0
    const left = typeof box.left === 'number' ? box.left : 0
    const width = typeof box.width === 'number' ? box.width : 0
    const height = typeof box.height === 'number' ? box.height : 0
    return { top, left, width, height }
  }

  const store = {
    getSnapshot: (sessionId) => canvasSessions.has(resolveSessionId(sessionId)) || standaloneOpen,
    getSessionSnapshot: (sessionId) => canvasSessions.get(resolveSessionId(sessionId)) ?? null,
    beginCanvasExportUpload(projectId, sessionId) {
      const explicitSid = typeof sessionId === 'string' && sessionId && sessionId !== 'default' ? sessionId : undefined
      // The legacy upload names only a project. A reused project ID must not
      // let the request borrow a different node, workspace, or session binding.
      const matches = [...pendingExports.values()].filter((entry) =>
        entry.binding.projectId === projectId && (!explicitSid || entry.sessionId === explicitSid))
      if (matches.length !== 1) return null
      const upload = { sessionId: matches[0].sessionId, binding: matches[0].binding, receipt: null }
      pendingUploads.add(upload)
      return (receipt) => {
        if (!pendingUploads.has(upload)) return
        if (receipt?.saved === true && receipt.id === projectId && typeof receipt.path === 'string'
          && receipt.path && typeof receipt.revision === 'string' && receipt.revision) {
          upload.receipt = receipt
        } else {
          retireUpload(upload)
        }
      }
    },
    resolveCanvasReply(type, payload) {
      const isProgress = type === OMNIMUX_CLIP_PROGRESS
      const isSave = type === OMNIMUX_CLIP_SAVE
      const sid = resolveSessionId(payload?.sessionId)
      const output = isSave ? payload?.output : undefined
      const terminal = output != null || isProgress && ['completed', 'error', 'idle'].includes(payload?.status)
      // Timeline saves carry the host revision. The legacy motion callback
      // carries only the path, so it can use a single matching receipt.
      const uploads = output == null ? [] : [...pendingUploads].filter(({ sessionId: uploadSid, binding, receipt }) =>
        receipt && uploadSid === sid && binding.projectId === payload.projectId && receipt.path === output.videoPath
        && (output.revision === undefined || receipt.revision === output.revision))
      if (uploads.length > 1 || (output?.revision !== undefined && uploads.length !== 1)) return null
      const [upload] = uploads
      const key = exportKey(sid, payload?.nodeId)
      const pendingEntry = upload ? { sessionId: upload.sessionId, binding: upload.binding } : (terminal ? pendingExports.get(key) : undefined)
      const pending = pendingEntry?.binding
      const session = canvasSessions.get(sid) ?? null
      const binding = pending ?? session
      if (!isCanvasClipBinding(binding) || payload?.nodeId !== binding.nodeId) return null
      if (payload.workspaceId !== undefined && payload.workspaceId !== binding.workspaceId) return null
      if ((pending || payload.projectId !== undefined) && payload.projectId !== binding.projectId) return null
      if (type !== OMNIMUX_CLIP_CLOSE && !isCanvasClipBinding(payload) && seenBindings.get(binding.nodeId) === null) return null

      const { workspaceId, nodeId, projectId } = binding
      const detail = {
        ...payload,
        workspaceId,
        nodeId,
        projectId,
        ...(typeof payload?.sessionId === 'string' && payload.sessionId ? { sessionId: payload.sessionId } : {}),
      }
      if (isSave && !isSaveClipEditorPayload(detail)) return null
      if (isProgress && !isProgressClipEditorPayload(detail)) return null
      if (isProgress && detail.status === 'rendering' && detail.renderProgress === 0) {
        const previous = pendingExports.get(key)?.binding
        if (previous && (previous.workspaceId !== workspaceId || previous.projectId !== projectId)) return null
        pendingExports.set(key, { sessionId: sid, binding: { workspaceId, nodeId, projectId } })
      }
      if (upload) {
        detail.output = { ...output, revision: upload.receipt.revision }
        settleUpload(upload)
      } else if (pending) {
        pendingExports.delete(key)
      }
      return detail
    },
    readBox,
    /**
     * @param {() => void} listener
     */
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /**
     * @param {boolean} next
     * @param {string} [sessionId]
     */
    set(next, sessionId) {
      const sid = resolveSessionId(sessionId)
      if (canvasSessions.has(sid)) {
        if (next === false) {
          canvasSessions.delete(sid)
          emit()
        }
        return
      }

      if (standaloneOpen === next) return
      standaloneOpen = next
      const stage = getStage()
      if (standaloneOpen) {
        if (stage && typeof stage.claim === 'function') stage.claim(STAGE_ID)
      } else {
        if (stage && typeof stage.release === 'function') stage.release(STAGE_ID)
      }
      emit()
    },
    /**
     * Close the canvas clip editor only for the specified conversation.
     * @param {string} sessionId
     */
    closeForSession(sessionId) {
      if (!sessionId) return
      if (canvasSessions.delete(resolveSessionId(sessionId))) emit()
    },
    /**
     * Open clip editor in canvas mode bound to one conversation.
     * @param {{ workspaceId: string, nodeId: string, nodeTitle?: string, projectId: string, sessionId?: string, draftSchema?: unknown, upstreamInputs?: unknown, mediaReturn?: unknown, queued?: boolean }} payload
     */
    openFromCanvas(payload) {
      if (!isCanvasClipBinding(payload)) return
      const { workspaceId, nodeId, projectId, nodeTitle, draftSchema, upstreamInputs, mediaReturn, queued } = payload
      const sid = resolveSessionId(payload.sessionId)
      const bindingKey = `${workspaceId}/${projectId}`
      const previous = seenBindings.get(nodeId)
      seenBindings.set(nodeId, previous === undefined || previous === bindingKey ? bindingKey : null)
      canvasSessions.set(sid, {
        source: 'canvas',
        sessionId: sid,
        workspaceId,
        nodeId,
        projectId,
        nodeTitle,
        draftSchema,
        upstreamInputs,
        ...(mediaReturn ? { mediaReturn } : {}),
        ...(queued ? { queued: true } : {}),
      })
      emit()
    },
    /**
     * Set or clear active session context without changing visibility.
     * @param {any} session
     * @param {string} [sessionId]
     */
    setSession(session, sessionId) {
      const sid = resolveSessionId(sessionId ?? session?.sessionId)
      if (session) canvasSessions.set(sid, { ...session, sessionId: sid })
      else canvasSessions.delete(sid)
      emit()
    },
    /**
     * Overlay leftover / canvas-portal. Sidebar MUST NOT call this.
     */
    open() {
      this.set(true)
    },
    /**
     * Standard StageStore close method.
     */
    close(sessionId) {
      this.set(false, sessionId)
    },
    toggle(sessionId) {
      this.set(!this.getSnapshot(sessionId), sessionId)
    },
    /**
     * Unbind the product-stage listener and drop all subscribers.
     * Must be wired into the Cordis lifecycle via ctx.effect so the
     * plugin never leaks window listeners after unload.
     */
    dispose() {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(PRODUCT_STAGE_EVENT, handleStageEvent)
      }
      listeners.clear()
      seenBindings.clear()
      pendingExports.clear()
      pendingUploads.clear()
      canvasSessions.clear()
      standaloneOpen = false
      if (globalActiveStageStore === store) {
        globalActiveStageStore = null
      }
      try {
        if (typeof window !== 'undefined' && window.__omnimuxClipStageStore === store) {
          delete window.__omnimuxClipStageStore
        }
      } catch {}
    },
  }

  globalActiveStageStore = store
  try {
    if (typeof window !== 'undefined') {
      window.__omnimuxClipStageStore = store
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('omnimux:clip:stage-ready'))
      }
    }
  } catch (error) {
    console.debug('[Clip] Could not publish stage store global.', error?.name)
  }

  return store
}
