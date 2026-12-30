import '../../tests/fixtures/dom-bootstrap.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { zh } from './locales.js'
import { DOM_RENDER_LOADERS } from '../../tests/fixtures/dom-render-build.mjs'
import { uiKitShimPlugin } from '../../tests/fixtures/ui-kit-shim-plugin.mjs'
import { SessionPrefillConsumer } from '../../../omnimux/src/client/session-prefill/mount.js'
import * as prefillSeam from '../../../omnimux/src/client/session-prefill/session-prefill.js'
import { oneClickReplicate, resetReplicateLock } from './replicate-to-chat.js'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const zhMap = new Map(Object.entries(zh))
const t = (key) => zhMap.get(key) || key

async function loadModules() {
  const result = await build({
    absWorkingDir: join(here, '../..'),
    stdin: {
      contents: `
        export { InspirationDetailSidebar } from './src/client/InspirationDetailSidebar.jsx'
        export { InspirationPreviewModal } from './src/client/InspirationPreviewModal.jsx'
      `,
      resolveDir: join(here, '../..'),
      loader: 'jsx',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    loader: DOM_RENDER_LOADERS,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    plugins: [uiKitShimPlugin],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

async function loadInspirationSectionWithStubCard() {
  const fullApiStub = `
    export async function loadInspirationsAtomic() {
      return {
        items: [{
          id: 'insp_card_1',
          is_local: true,
          title: 'Card Overwrite Post',
          source_platform: 'tiktok',
          source_url: 'https://www.tiktok.com/@creator/video/123',
          type: 'video',
          tags: [],
        }],
        hasMore: false,
        phase: 'ready',
      }
    }
    export async function getLocalInspiration() { return { ok: true, body: { data: { id: 'insp_card_1' } } } }
    export async function patchLocalInspiration() { return { ok: true, body: { data: {} } } }
    export async function listLocalInspirations() { return { ok: true, body: { data: { items: [] } } } }
    export async function batchDeleteLocalInspirations() { return { ok: true, body: { data: { deleted: [], count: 0 } } } }
    export function invalidateInspirationCache() {}
    export function getInspirationCache() { return null }
    export function getInspirationCacheGeneration() { return 0 }
    export function setInspirationCache() {}
    export function whenAuthReady() { return () => {} }
    export function pickImageSources() { return [] }
    export function pickCoverSrc() { return '' }
    export function pickVideoSrc() { return '' }
    export function hostMediaSrc(v) { return v || '' }
    export function resolveTikTokEmbedUrl() { return null }
    export async function importLocalInspiration() { return { ok: true, body: { data: {} } } }
    export function isUsableCoverSize() { return true }
  `
  const emptyComp = (name) => `export function ${name}() { return null }`
  const stubs = {
    './api.js': fullApiStub,
    './rival-api.js': `
      export async function fetchRivalAccounts() { return { ok: true, body: { data: { accounts: [] } } } }
      export async function fetchRivalStatus() { return { ok: true, body: { data: { quota: null } } } }
      export async function fetchRivalFeed() { return { ok: true, body: { data: { items: [] } } } }
      export async function refreshRivalAccount() { return { ok: true, body: { data: {} } } }
      export async function removeRivalAccount() { return { ok: true } }
      export async function requestRivalPluginRefresh() { return { ok: false } }
      export async function markRivalPostDone() { return { ok: true, body: { data: {} } } }
      export async function unmarkRivalPostDone() { return { ok: true, body: { data: { done_at: null } } } }
    `,
    './collection-api.js': 'export async function writeCollection() { return { ok: true, body: { data: { collections: [] } } } }',
    './use-inspiration-collections.js': `
      export function useCollectionDrag() { return {} }
      export function useInspirationCollections() {
        return { collections: [], busy: false, intent: null, error: '', activeCollection: null, selectedSource: null, close() {}, confirm() {}, back() {}, rename() {}, cancelSelection() {}, selectSource() {}, remove() {} }
      }
    `,
    './card-to-chat.js': 'export async function addCardToSession() { return { ok: true } }',
    './collection-to-chat.js': 'export async function addCollectionToSession() { return { ok: true } }',
    './card-actions.js': 'export function buildCardMenuEntries() { return [] } export async function copyCardLink() { return true }',
    './InspirationCard.jsx': `
      export function InspirationCard({ descriptor, onReplicate }) {
        return <button type="button" className="e2e-card-replicate" onClick={() => onReplicate(descriptor?.source_row)}>立即复刻</button>
      }
    `,
    './InspirationImportModal.jsx': emptyComp('InspirationImportModal'),
    './InspirationInlineImportDialog.jsx': emptyComp('InspirationInlineImportDialog'),
    './InspirationPreviewModal.jsx': emptyComp('InspirationPreviewModal'),
    './InspirationDetailSidebar.jsx': emptyComp('InspirationDetailSidebar'),
    './InspirationContextMenu.jsx': emptyComp('InspirationContextMenu'),
    './InspirationCollectionDialog.jsx': emptyComp('InspirationCollectionDialog'),
    './InspirationCollectionMenu.jsx': emptyComp('InspirationCollectionMenu'),
    './InspirationCollectionCard.jsx': `export function toCollectionCardRow(c) { return c } ${emptyComp('InspirationCollectionCard')}`,
    './CollectionHeader.jsx': emptyComp('CollectionHeader'),
    './InspirationListView.jsx': emptyComp('InspirationListView'),
    './RivalAccountsPanel.jsx': 'export function RivalAccountsPanel() { return null } export function buildRivalPlatformOptions() { return [] }',
    './RivalAccountColumn.jsx': emptyComp('RivalAccountColumn'),
    './RivalPoolStatusBar.jsx': emptyComp('RivalRefreshButton'),
    './styles.js': 'export function injectInspirationStyles() {}',
    './collection-styles.js': 'export function injectCollectionStyles() {}',
    './open-url.js': 'export function openExternalUrl() { return true } export function isSafeExternalUrl() { return true }',
    './new-session-click.js': `
      export function bindOfficialSessions() {}
      export async function clickOfficialNewSession() {
        return { ok: true, sessionId: 'sess-e2e-card', reusedBlank: true }
      }
    `,
  }
  const stubPlugin = {
    name: 'section-stubs',
    setup(b) {
      b.onResolve({ filter: /^\.\// }, (args) => {
        if (Object.hasOwn(stubs, args.path)) return { path: args.path, namespace: 'section-stub' }
        return null
      })
      b.onLoad({ filter: /.*/, namespace: 'section-stub' }, (args) => ({
        contents: stubs[args.path],
        loader: 'jsx',
        resolveDir: here,
      }))
    },
  }
  const result = await build({
    entryPoints: [join(here, 'InspirationSection.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    loader: DOM_RENDER_LOADERS,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    plugins: [uiKitShimPlugin, stubPlugin],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports.InspirationSection
}

function makeHarnessEnv(sessionId) {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    fetch: globalThis.fetch,
    Event: globalThis.Event,
    CustomEvent: globalThis.CustomEvent,
    HTMLElement: globalThis.HTMLElement,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
    portal: globalThis.__dshShimPortal,
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.Event = dom.window.Event
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.__dshShimPortal = require('react-dom').createPortal

  const attMap = new Map([[sessionId, [{ id: 'omx-old-1', title: '旧参考视频.mp4' }]]])
  const removedNativeNames = []
  const attStore = {
    getActiveSessionId: () => sessionId,
    getSnapshot: (id) => attMap.get(id) || [],
    addAttachment(id, payload) {
      const list = [...(attMap.get(id) || [])]
      const attachment = { ...payload, id: `att-${list.length + 1}` }
      list.push(attachment)
      attMap.set(id, list)
      return { ok: true, attachment }
    },
    removeAttachment(id, attId) {
      attMap.set(id, (attMap.get(id) || []).filter((entry) => entry.id !== attId))
    },
    clear(id) {
      attMap.set(id, [])
    },
  }
  dom.window.__omnimuxSessionPrefill = prefillSeam
  dom.window.__omnimuxAttachments = attStore
  dom.window.__omnimuxWorkbench = {
    getSnapshot: () => ({ sessionId }),
    getCurrentSessionId: () => sessionId,
    ensureConversationVisible() {},
    setConversationCollapsed() {},
    setFocus() {},
  }
  dom.window.__omnimuxComposerFiles = {
    [sessionId]: {
      list: () => ['old-native.pdf'],
      removeByNames(names) {
        removedNativeNames.push(...names)
        return { ok: true, removed: names }
      },
    },
  }
  const restore = () => {
    resetReplicateLock()
    prefillSeam.resetSessionPrefill()
    dom.window.close()
    globalThis.window = prev.window
    globalThis.document = prev.document
    globalThis.fetch = prev.fetch
    globalThis.Event = prev.Event
    globalThis.CustomEvent = prev.CustomEvent
    globalThis.HTMLElement = prev.HTMLElement
    globalThis.IS_REACT_ACT_ENVIRONMENT = prev.act
    globalThis.__dshShimPortal = prev.portal
  }
  return { dom, attStore, removedNativeNames, restore }
}

const flush = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))

describe('E2E: draft overwrite / cancel confirmation on new-session handoff (#1703)', () => {
  it('sidebar drawer prompts overwrite/cancel with zero error toast, preserves state on cancel, and clears both attachment stores on overwrite', async () => {
    const { InspirationDetailSidebar } = await loadModules()
    const env = makeHarnessEnv('sess-e2e-sidebar')
    const statuses = []
    let closedCount = 0
    let currentItem = {
      id: 'post_e2e_1',
      is_local: true,
      source_platform: 'x',
      source_url: 'https://x.com/example/status/1',
      title: '测试帖子',
      content: '用于验证草稿覆盖确认的正文内容',
      media_items: [],
    }
    const composerState = {
      draft: '原有未发送草稿',
      phase: 'plain',
      attachmentIds: ['native-old-1'],
      occurrences: [],
    }
    const removedNativeIds = []
    let autoSendCount = 0

    globalThis.fetch = async (url, init = {}) => {
      const path = String(url)
      if (path.includes('/omnimux/analysis/service')) {
        return { ok: true, status: 200, json: async () => ({ channel: 'official', configured: true, imageToolConfigured: true, revision: 1 }) }
      }
      if (path.endsWith('/creation-reference') && init.method === 'POST') {
        const body = JSON.parse(init.body)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              ...currentItem,
              creation_draft: body.draft,
              creation_reference: {
                id: '8a6f0f70-4c9e-4c4b-9e6d-2b1a23f49e11',
                text: body.draft.text,
                basis: body.draft.basis,
                reference_count: body.draft.references.length,
              },
            },
          }),
        }
      }
      if (path.endsWith('/creation-attachments') && init.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            attachments: [{
              sourcePlugin: 'omnimux-inspiration',
              kind: 'document',
              entityId: '8a6f0f70-4c9e-4c4b-9e6d-2b1a23f49e11:0',
              title: '所选参考与来源',
              relativePath: 'assets/imported/references.md',
              extension: 'MD',
            }],
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ data: currentItem }) }
    }

    const root = createRoot(env.dom.window.document.getElementById('host'))
    const render = () => {
      const inputActions = {
        setDraft(next) {
          composerState.draft = next
          composerState.occurrences = []
          render()
        },
        removeAttachment(id) {
          removedNativeIds.push(id)
          composerState.attachmentIds = composerState.attachmentIds.filter((entry) => entry !== id)
          render()
        },
        submit() { autoSendCount += 1 },
      }
      root.render(React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionPrefillConsumer, {
          sessionId: 'sess-e2e-sidebar',
          useInput: (selector) => selector(composerState),
          inputActions,
        }),
        React.createElement(InspirationDetailSidebar, {
          row: currentItem,
          t,
          onClose: () => { closedCount += 1 },
          onItemUpdated: (next) => { currentItem = next; render() },
          onReplicate: (row, options) => oneClickReplicate(row, {
            window: env.dom.window,
            document: env.dom.window.document,
            clickNewSession: async () => ({ ok: true, sessionId: 'sess-e2e-sidebar', reusedBlank: true }),
            onStatus: (key) => statuses.push(key),
            ...(options?.handleDraftProtected ? { handleDraftProtected: true } : {}),
            ...(options?.overwrite ? { overwrite: true } : {}),
          }),
        }),
      ))
    }

    try {
      await act(async () => { render(); await flush() })
      await act(async () => {
        env.dom.window.document.querySelector('.omnimux-post-original [aria-pressed]').click()
      })
      await act(async () => {
        [...env.dom.window.document.querySelectorAll('button')].find((b) => b.textContent.trim() === t('post.create')).click()
      })
      const useBtn = () => [...env.dom.window.document.querySelectorAll('.omnimux-post-creation-drawer button')].find((b) => b.textContent.trim() === t('post.useInChat'))

      await act(async () => { useBtn().click(); await flush(80) })
      const dlg = env.dom.window.document.querySelector('[data-dialog="draft-overwrite"]')
      assert.equal(dlg?.getAttribute('role'), 'alertdialog')
      assert.equal(dlg.querySelector('h3').textContent, zh['post.draftOverwriteTitle'])
      assert.equal(env.dom.window.document.querySelector('.omnimux-post-creation-drawer [role="alert"]'), null)
      assert.equal(statuses.includes('card.cta.draftProtected'), false)

      // Cancel keeps drawer open and preserves draft and both attachment stores
      const cancelBtn = [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === zh['post.draftOverwriteCancel'])
      await act(async () => { cancelBtn.click(); await flush() })
      assert.equal(env.dom.window.document.querySelector('[data-dialog="draft-overwrite"]'), null)
      assert.equal(Boolean(env.dom.window.document.querySelector('.omnimux-post-creation-drawer')), true)
      assert.equal(composerState.draft, '原有未发送草稿')
      assert.deepEqual(composerState.attachmentIds, ['native-old-1'])
      assert.deepEqual(env.attStore.getSnapshot('sess-e2e-sidebar').map((a) => a.title), ['旧参考视频.mp4'])
      assert.deepEqual(env.removedNativeNames, [])
      assert.equal(closedCount, 0)

      // Retry and confirm overwrite
      await act(async () => { useBtn().click(); await flush(80) })
      const confirmBtn = [...env.dom.window.document.querySelectorAll('[data-dialog="draft-overwrite"] button')].find((b) => b.textContent.trim() === zh['post.draftOverwriteConfirm'])
      await act(async () => { confirmBtn.click(); await flush(100) })

      assert.deepEqual(env.removedNativeNames, ['old-native.pdf'])
      assert.deepEqual(removedNativeIds, ['native-old-1'])
      assert.deepEqual(composerState.attachmentIds, [])
      assert.deepEqual(env.attStore.getSnapshot('sess-e2e-sidebar').map((a) => a.title), ['所选参考与来源'])
      assert.match(composerState.draft, /借鉴用途：创意思路/)
      assert.equal(autoSendCount, 0)
      assert.equal(closedCount, 1)
    } finally {
      await act(async () => { root.unmount() })
      env.restore()
    }
  })

  it('preview modal portals overwrite dialog inside native <dialog>, Escape dismisses only overwrite dialog, and overwrite closes modal', async () => {
    const { InspirationPreviewModal } = await loadModules()
    const env = makeHarnessEnv('sess-e2e-modal')
    let closedCount = 0
    let currentItem = {
      id: 'post_e2e_modal',
      is_local: true,
      source_platform: 'x',
      source_url: 'https://x.com/example/status/2',
      title: '全屏弹窗帖子',
      content: '全屏弹窗测试正文',
      media_items: [],
    }
    const composerState = {
      draft: '弹窗场景既有草稿',
      phase: 'plain',
      attachmentIds: ['native-m1'],
      occurrences: [],
    }

    globalThis.fetch = async (url, init = {}) => {
      const path = String(url)
      if (path.includes('/omnimux/analysis/service')) {
        return { ok: true, status: 200, json: async () => ({ channel: 'official', configured: true, imageToolConfigured: true, revision: 1 }) }
      }
      if (path.endsWith('/creation-reference') && init.method === 'POST') {
        const body = JSON.parse(init.body)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              ...currentItem,
              creation_draft: body.draft,
              creation_reference: {
                id: '3f1c7a24-7d4b-4b02-b8b2-0c3d4992f320',
                text: body.draft.text,
                basis: body.draft.basis,
                reference_count: body.draft.references.length,
              },
            },
          }),
        }
      }
      if (path.endsWith('/creation-attachments') && init.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            attachments: [{
              sourcePlugin: 'omnimux-inspiration',
              kind: 'document',
              entityId: '3f1c7a24-7d4b-4b02-b8b2-0c3d4992f320:0',
              title: '弹窗参考清单',
              relativePath: 'assets/imported/modal-ref.md',
              extension: 'MD',
            }],
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ data: currentItem }) }
    }

    const root = createRoot(env.dom.window.document.getElementById('host'))
    const render = () => {
      const inputActions = {
        setDraft(next) {
          composerState.draft = next
          render()
        },
        removeAttachment(id) {
          composerState.attachmentIds = composerState.attachmentIds.filter((entry) => entry !== id)
          render()
        },
      }
      root.render(React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionPrefillConsumer, {
          sessionId: 'sess-e2e-modal',
          useInput: (selector) => selector(composerState),
          inputActions,
        }),
        React.createElement(InspirationPreviewModal, {
          row: currentItem,
          t,
          onClose: () => { closedCount += 1 },
          onItemUpdated: (next) => { currentItem = next; render() },
          onReplicate: (row, options) => oneClickReplicate(row, {
            window: env.dom.window,
            document: env.dom.window.document,
            clickNewSession: async () => ({ ok: true, sessionId: 'sess-e2e-modal', reusedBlank: true }),
            ...(options?.handleDraftProtected ? { handleDraftProtected: true } : {}),
            ...(options?.overwrite ? { overwrite: true } : {}),
          }),
        }),
      ))
    }

    try {
      await act(async () => { render(); await flush() })
      const nativeDialog = env.dom.window.document.querySelector('dialog.omnimux-inspiration-preview-layer')
      assert.equal(Boolean(nativeDialog), true)

      await act(async () => {
        nativeDialog.querySelector('.omnimux-post-original [aria-pressed]').click()
      })
      await act(async () => {
        [...nativeDialog.querySelectorAll('button')].find((b) => b.textContent.trim() === t('post.create')).click()
      })
      const useBtn = () => [...nativeDialog.querySelectorAll('.omnimux-post-creation-drawer button')].find((b) => b.textContent.trim() === t('post.useInChat'))

      await act(async () => { useBtn().click(); await flush(80) })
      const overwriteDlg = env.dom.window.document.querySelector('[data-dialog="draft-overwrite"]')
      assert.equal(overwriteDlg?.closest('dialog.omnimux-inspiration-preview-layer'), nativeDialog)

      // Escape dismisses ONLY the overwrite dialog
      await act(async () => {
        env.dom.window.dispatchEvent(new env.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await flush()
      })
      assert.equal(env.dom.window.document.querySelector('[data-dialog="draft-overwrite"]'), null)
      assert.equal(Boolean(nativeDialog.querySelector('.omnimux-post-creation-drawer')), true)
      assert.equal(closedCount, 0)
      assert.equal(composerState.draft, '弹窗场景既有草稿')

      // Retry and confirm overwrite
      await act(async () => { useBtn().click(); await flush(80) })
      const confirmBtn = [...nativeDialog.querySelectorAll('[data-dialog="draft-overwrite"] button')].find((b) => b.textContent.trim() === zh['post.draftOverwriteConfirm'])
      await act(async () => { confirmBtn.click(); await flush(100) })

      assert.deepEqual(composerState.attachmentIds, [])
      assert.deepEqual(env.attStore.getSnapshot('sess-e2e-modal').map((a) => a.title), ['弹窗参考清单'])
      assert.match(composerState.draft, /借鉴用途：创意思路/)
      assert.equal(closedCount, 1)
    } finally {
      await act(async () => { root.unmount() })
      env.restore()
    }
  })

  it('InspirationSection card replicate opens ConfirmModal with zero error toast and overwrites only on confirm', async () => {
    const InspirationSection = await loadInspirationSectionWithStubCard()
    const env = makeHarnessEnv('sess-e2e-card')
    const composerState = {
      draft: '卡片场景原有草稿',
      phase: 'plain',
      attachmentIds: ['native-c1'],
      occurrences: [],
    }
    const buttonStub = {
      className: 'newSession',
      getAttribute() { return null },
      hasAttribute() { return false },
      closest() { return null },
      getClientRects() { return [{}] },
      click() {},
    }
    const origQueryAll = env.dom.window.document.querySelectorAll.bind(env.dom.window.document)
    env.dom.window.document.querySelectorAll = (selector) => {
      if (selector === 'button') return [buttonStub, ...origQueryAll('button')]
      return origQueryAll(selector)
    }

    const root = createRoot(env.dom.window.document.getElementById('host'))
    const render = () => {
      const inputActions = {
        setDraft(next) {
          composerState.draft = next
          render()
        },
        removeAttachment(id) {
          composerState.attachmentIds = composerState.attachmentIds.filter((entry) => entry !== id)
          render()
        },
      }
      root.render(React.createElement(
        React.Fragment,
        null,
        React.createElement(SessionPrefillConsumer, {
          sessionId: 'sess-e2e-card',
          useInput: (selector) => selector(composerState),
          inputActions,
        }),
        React.createElement(InspirationSection, { t, active: true }),
      ))
    }

    try {
      await act(async () => { render(); await flush(80) })
      const cardBtn = env.dom.window.document.querySelector('.e2e-card-replicate')
      assert.equal(Boolean(cardBtn), true)

      await act(async () => { cardBtn.click(); await flush(120) })
      const dlg = env.dom.window.document.querySelector('[role="dialog"]')
      assert.equal(dlg?.getAttribute('aria-label'), zh['post.draftOverwriteTitle'])
      assert.equal(env.dom.window.document.querySelector('.omnimux-inspiration-toast'), null)

      // Cancel preserves existing draft & attachments
      const cancelBtn = [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === zh['post.draftOverwriteCancel'])
      await act(async () => { cancelBtn.click(); await flush() })
      assert.equal(env.dom.window.document.querySelector('[role="dialog"]'), null)
      assert.equal(composerState.draft, '卡片场景原有草稿')
      assert.deepEqual(composerState.attachmentIds, ['native-c1'])

      // Retry and confirm overwrite
      await act(async () => { cardBtn.click(); await flush(120) })
      const confirmBtn = [...env.dom.window.document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === zh['post.draftOverwriteConfirm'])
      await act(async () => { confirmBtn.click(); await flush(140) })
      assert.equal(env.dom.window.document.querySelector('[role="dialog"]'), null)
      assert.deepEqual(composerState.attachmentIds, [])
      assert.deepEqual(env.removedNativeNames, ['old-native.pdf'])
      assert.match(composerState.draft, /^\/video-deconstruct\n/)
    } finally {
      await act(async () => { root.unmount() })
      env.restore()
    }
  })
})
