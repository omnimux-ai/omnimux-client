import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionPrefillConsumer } from './mount.js'
import {
  getPendingSessionPrefill,
  queueSessionPrefill,
  resetSessionPrefill,
} from './session-prefill.js'

/**
 * Integration gate: the real `SessionPrefillConsumer` (the official slot
 * component, including its `phase` wiring) against the real seam. Unit tests
 * cover `consumeSessionPrefill`; this proves the mounted component actually
 * receives the append intent and writes through `inputActions.setDraft`, so a
 * browser stub cannot drift away from the shipped contract unnoticed.
 */
async function withConsumer(initialState, run) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost' })
  const previous = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
  const state = Object.assign({ imageIds: [] }, initialState)
  const writes = []
  const root = createRoot(dom.window.document.querySelector('#root'))
  try {
    await act(async () => root.render(React.createElement(SessionPrefillConsumer, {
      sessionId: 'qa-session',
      useInput: selector => selector(state),
      inputActions: {
        setDraft(next) { writes.push(next); state.draft = next },
        removeAttachment(id) {
          state.attachmentIds = (state.attachmentIds || []).filter(item => item !== id)
          if (state.removedAttachmentIds) state.removedAttachmentIds.push(id)
        },
      },
    })))
    await run({ state, writes })
  } finally {
    resetSessionPrefill()
    await act(async () => root.unmount())
    Object.assign(globalThis, { window: previous.window, document: previous.document, IS_REACT_ACT_ENVIRONMENT: previous.act })
    dom.window.close()
  }
}

test('mounted official consumer appends a queued intent to the existing draft', async () => {
  resetSessionPrefill()
  await withConsumer({ draft: '我的问题：先看舞蹈参考', phase: 'plain' }, async ({ state, writes }) => {
    let completion
    await act(async () => {
      completion = queueSessionPrefill({
        targetSessionId: 'qa-session', prompt: 'COLLECTION', mode: 'append', attach: () => ({ ok: true }),
      })
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    assert.deepEqual(await completion, { ok: true, via: 'input-actions', appended: true })
    assert.equal(state.draft, '我的问题：先看舞蹈参考\n\nCOLLECTION')
    assert.deepEqual(writes, ['我的问题：先看舞蹈参考\n\nCOLLECTION'])
    assert.equal(getPendingSessionPrefill(), null)
  })
})

test('mounted consumer refuses append while the composer is not plain', async () => {
  resetSessionPrefill()
  await withConsumer({ draft: '不可追加', phase: 'command' }, async ({ state, writes }) => {
    let completion
    await act(async () => {
      completion = queueSessionPrefill({
        targetSessionId: 'qa-session', prompt: 'COLLECTION', mode: 'append', attach: () => ({ ok: true }),
      })
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    assert.deepEqual(await completion, { ok: false, error: 'draft-protected' })
    assert.equal(state.draft, '不可追加')
    assert.deepEqual(writes, [])
  })
})

test('mounted consumer protects replace prefill when rc.3 attachmentIds is non-empty', async () => {
  resetSessionPrefill()
  await withConsumer({ draft: '', phase: 'plain', imageIds: [], attachmentIds: ['att-1'] }, async ({ state, writes }) => {
    let completion
    await act(async () => {
      completion = queueSessionPrefill({
        targetSessionId: 'qa-session', prompt: 'NEW PROMPT', mode: 'replace', attach: () => ({ ok: true }),
      })
      await new Promise(resolve => setTimeout(resolve, 100))
    })
    assert.deepEqual(await completion, { ok: false, error: 'draft-protected' })
    assert.equal(state.draft, '')
    assert.deepEqual(writes, [])
  })
})

test('mounted consumer protects non-empty OmniMux attachments and clears both stores on overwrite', async () => {
  resetSessionPrefill()
  await withConsumer({ draft: '旧草稿', phase: 'plain', attachmentIds: ['native-1'], removedAttachmentIds: [] }, async ({ state, writes }) => {
    const omnimuxCleared = []
    const bridgeRemoved = []
    globalThis.window.__omnimuxAttachments = {
      getSnapshot: id => (id === 'qa-session' ? [{ id: 'omx-old' }] : []),
      clear: id => { omnimuxCleared.push(id) },
    }
    globalThis.window.__omnimuxComposerFiles = {
      'qa-session': {
        list: () => ['old-file.pdf'],
        removeByNames: names => { bridgeRemoved.push(...names); return { ok: true, removed: names } },
      },
    }
    let blocked
    await act(async () => {
      blocked = queueSessionPrefill({
        targetSessionId: 'qa-session', prompt: '新草稿', mode: 'replace', attach: () => ({ ok: true }),
      })
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    assert.deepEqual(await blocked, { ok: false, error: 'draft-protected' })
    assert.equal(omnimuxCleared.length, 0)
    assert.equal(bridgeRemoved.length, 0)

    let overwritten
    const events = []
    await act(async () => {
      overwritten = queueSessionPrefill({
        targetSessionId: 'qa-session',
        prompt: '新草稿',
        mode: 'replace',
        overwrite: true,
        attach: () => { events.push('attach'); return { ok: true } },
      })
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    assert.deepEqual(await overwritten, { ok: true, via: 'input-actions' })
    assert.deepEqual(bridgeRemoved, ['old-file.pdf'])
    assert.deepEqual(state.removedAttachmentIds, ['native-1'])
    assert.deepEqual(omnimuxCleared, ['qa-session'])
    assert.deepEqual(events, ['attach'])
    assert.equal(state.draft, '新草稿')
    assert.deepEqual(writes, ['新草稿'])
  })
})

test('mounted consumer refuses overwrite when composer phase is sending', async () => {
  resetSessionPrefill()
  await withConsumer({ draft: '发送中草稿', phase: 'sending', attachmentIds: ['native-2'], removedAttachmentIds: [] }, async ({ state, writes }) => {
    let completion
    await act(async () => {
      completion = queueSessionPrefill({
        targetSessionId: 'qa-session', prompt: '覆盖文本', mode: 'replace', overwrite: true, attach: () => ({ ok: true }),
      })
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    assert.deepEqual(await completion, { ok: false, error: 'composer-busy' })
    assert.equal(state.draft, '发送中草稿')
    assert.deepEqual(state.removedAttachmentIds, [])
    assert.deepEqual(writes, [])
  })
})
