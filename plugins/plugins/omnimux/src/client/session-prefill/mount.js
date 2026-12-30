import { useEffect, useSyncExternalStore } from 'react'
import * as prefill from './session-prefill.js'

export const SESSION_PREFILL_SLOT = 'conversation.input.dock'

export function SessionPrefillConsumer(props) {
  const intent = useSyncExternalStore(prefill.subscribeSessionPrefill, prefill.getPendingSessionPrefill, prefill.getPendingSessionPrefill)
  const state = props.useInput?.(s => s)
  useEffect(() => {
    if (!state) return
    const attStore = typeof window !== 'undefined' ? window.__omnimuxAttachments : undefined
    const hasOmnimuxAttachments = Boolean(
      props.sessionId && attStore?.getSnapshot?.(props.sessionId)?.length > 0,
    )
    const nativeAttachmentIds = Array.isArray(state.attachmentIds) ? state.attachmentIds : []
    const hasNativeAttachments = nativeAttachmentIds.length > 0 || (state.imageIds?.length > 0)
    const clearAttachments = () => {
      const bridge = typeof window !== 'undefined' ? window.__omnimuxComposerFiles?.[props.sessionId] : null
      if (typeof bridge?.list === 'function' && typeof bridge?.removeByNames === 'function') {
        const names = bridge.list()
        if (Array.isArray(names) && names.length > 0) bridge.removeByNames(names)
      }
      if (typeof props.inputActions?.removeAttachment === 'function') {
        for (const id of nativeAttachmentIds) props.inputActions.removeAttachment(id)
      }
      if (hasOmnimuxAttachments) {
        attStore?.clear?.(props.sessionId)
      }
    }
    prefill.consumeSessionPrefill(intent, {
      sessionId: props.sessionId,
      draft: state.draft,
      phase: state.phase,
      attachmentIds: nativeAttachmentIds,
      hasOccurrences: Boolean(state.occurrences?.length > 0),
      protected: hasNativeAttachments || hasOmnimuxAttachments,
      clearAttachments,
      inputActions: props.inputActions,
    })
  }, [intent, state, props.sessionId, props.inputActions])
  return null
}

/** Mounts the standalone cross-plugin session prefill seam (`window.__omnimuxSessionPrefill`). */
export function mountSessionPrefill(ctx) {
  ctx.effect(() => {
    window.__omnimuxSessionPrefill = prefill
    return () => {
      prefill.resetSessionPrefill()
      if (window.__omnimuxSessionPrefill === prefill) delete window.__omnimuxSessionPrefill
    }
  }, 'omnimux: session draft seam')
  ctx.slots.inject(SESSION_PREFILL_SLOT, () => ctx.slots.register({ name: SESSION_PREFILL_SLOT, id: 'omnimux:session-prefill', order: 100 }, SessionPrefillConsumer))
}
