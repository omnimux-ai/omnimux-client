import '../../tests/fixtures/dom-bootstrap.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { buildCategoryFilterOptions } from './feed-helpers.js'
import { tabAfterContentImport } from './import-landing.js'
import { IMPORT_POLL_INTERVAL_MS } from './import-status.js'
import { en, zh } from './locales.js'
import { INSPIRATION_CSS } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(import.meta.url)
const read = (relPath) => readFileSync(join(here, relPath), 'utf8')
const shimEntry = join(here, '..', '..', 'tests', 'fixtures', 'ui-kit-shim.mjs')

const FULL_API_STUB = `
  export async function importLocalInspiration() { return { ok: true, body: { data: {} } } }
  export async function getLocalInspiration() { return { ok: false, body: {} } }
  export async function triggerAnalyzeInspiration() { return { ok: true, body: {} } }
  export async function cancelAnalyzeInspiration() { return { ok: true, body: {} } }
  export async function getAnalysisService() { return { ok: true, body: { imageToolConfigured: true } } }
  export async function confirmOfficialAnalysisService() { return { ok: true, body: { imageToolConfigured: true } } }
  export async function translateInspiration() { return { ok: false, body: {} } }
  export async function saveCreationDraft(_id, payload) { return { ok: true, body: { data: { id: 'p_1', creation_draft: payload } } } }
  export async function prepareCreationReferences() { return { ok: false, body: {} } }
  export async function ensureLocalInspiration(row) { return row }
  export async function createShareLink() { return { ok: false, body: {} } }
  export async function cancelShareLink() { return { ok: false, body: {} } }
  export function shareRequestPayload() { return {} }
  export async function batchDeleteLocalInspirations() { return { ok: true } }
  export function getInspirationCache() { return null }
  export function getInspirationCacheGeneration() { return 0 }
  export async function loadInspirationsAtomic() { return { ok: true, data: [] } }
  export function setInspirationCache() {}
  export function hostMediaSrc(u) { return u || '' }
  export function pickCoverSrc() { return '' }
  export function pickVideoSrc() { return '' }
  export function resolveTikTokEmbedUrl() { return '' }
`

async function bundleClient(entryRelPath, extraStubs = {}) {
  const result = await build({
    entryPoints: [join(here, entryRelPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'lucide-react', 'dsh-ui-kit/social-card'],
    plugins: [{
      name: 'ux-insp-test-stubs',
      setup(b) {
        b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: shimEntry }))
        for (const [id] of Object.entries(extraStubs)) {
          const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          b.onResolve({ filter: new RegExp(`(?:^|/)${escaped}$`) }, () => ({ path: id, namespace: 'stub' }))
        }
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => (
          extraStubs[args.path] ? { contents: extraStubs[args.path], loader: 'jsx' } : undefined
        ))
      },
    }],
  })
  const mod = { exports: {} }
  const fn = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  fn(mod.exports, (id) => {
    if (id === 'lucide-react') {
      const React = nodeRequire('react')
      return new Proxy({}, {
        get: (_t, prop) => (props) => React.createElement('span', { 'data-icon': String(prop) }),
      })
    }
    if (id === 'dsh-ui-kit/social-card') {
      const React = nodeRequire('react')
      return {
        MasonryGrid: ({ items, renderItem }) => React.createElement('div', null, (items || []).map((it, i) => renderItem(it, { column: 0, index: i }))),
        SocialMediaGrid: () => null,
        estimateArchetypeWeight: () => 1,
        extractHostname: (u) => { try { return new URL(String(u)).hostname } catch { return '' } },
        normalizeSocialPlatform: (p) => String(p || '').toLowerCase(),
        resolveOutlierBadges: () => [],
        resolveSocialCardArchetype: () => 'standard',
      }
    }
    return nodeRequire(id)
  }, mod)
  return mod.exports
}

describe('UX overhaul regression: omnimux-inspiration', () => {
  it('fixes locales: sort.views, clean share copy, supported platforms, reversible unmarkDone, and no middots', () => {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    assert.equal(zh['sort.views'], '播放量')
    assert.equal(en['sort.views'], 'Views')
    assert.equal(zh['rivalFeed.card.unmarkDone'], '取消已处理')
    assert.equal(en['rivalFeed.card.unmarkDone'], 'Undo done')
    assert.equal(zh['rivalFeed.toast.deconstructFailed'], '拆解失败，请稍后重试')
    assert.equal(en['rivalFeed.toast.deconstructFailed'], 'Breakdown failed. Try again.')
    assert.equal(zh['card.sessionAdded'], '已加入对话')
    assert.equal(en['card.sessionAdded'], 'Added to chat')
    assert.doesNotMatch(zh['modal.share.mediaUnavailable.video'], /工单|No\.\s*\d+/)
    assert.doesNotMatch(en['modal.share.mediaUnavailable.video'], /ticket\s*No/i)
    assert.doesNotMatch(zh['add.urlPlaceholder'], /Facebook|Threads/)
    assert.doesNotMatch(en['add.urlPlaceholder'], /Facebook|Threads/)
    assert.equal(zh['rivalFeed.card.interacted'].includes('·'), false)
    assert.equal(en['rivalFeed.card.interacted'].includes('·'), false)
    assert.equal(zh['rivalFeed.metrics.views'].includes('·'), false)
    assert.equal(en['rivalFeed.metrics.views'].includes('·'), false)
    assert.equal(zh['rivalAccounts.health.cooling'].includes('·'), false)
    assert.equal(en['rivalAccounts.health.cooling'].includes('·'), false)
    assert.match(INSPIRATION_CSS, /\.omnimux-inspiration-toast\.is-error\b/)
  })

  it('sort-label property: every library sort choice has a translated label in both supported locales (#519)', () => {
    const choices = ['sort.hot', 'sort.new', 'sort.fav', 'sort.views']
    for (const [locale, dictionary] of [['zh', zh], ['en', en]]) {
      const labels = new Map(Object.entries(dictionary))
      for (const choice of choices) {
        const label = labels.get(choice)
        assert.ok(label?.trim(), `${locale} lacks ${choice}`)
        assert.notEqual(label, choice)
      }
    }
  })

  it('removes danger autoFocus, removes middots in template/recreate/filter/preview, and eliminates redundant banners', () => {
    const colSrc = read('RivalAccountColumn.jsx')
    assert.doesNotMatch(colSrc, /is-danger[\s\S]{0,120}autoFocus/)

    const tplSrc = read('../explore/templates/TemplateDetailDrawer.jsx')
    assert.equal(tplSrc.includes('·'), false)

    const recreateSrc = read('../explore/RecreateViralAdsModal.jsx')
    assert.equal(recreateSrc.includes('· MP4 已就绪'), false)
    assert.match(recreateSrc, /videoFormat/)

    const secSrc = read('InspirationSection.jsx')
    assert.match(secSrc, /import\s*\{[^}]*CircleAlert[^}]*X[^}]*\}\s*from\s*['"]lucide-react['"]/)
    assert.doesNotMatch(read('icons.jsx'), /AlertCircleIcon|CloseIcon/)
    assert.match(secSrc, /empty\.resetFilters/)
    assert.match(secSrc, /<Button variant="outline" onClick=\{\(\) => feed\.refreshData\(\)\}>\{t\('collection\.retry'\)\}<\/Button>/)
    assert.doesNotMatch(secSrc, /showToast\(t\('card\.sessionAdded'\)\)/)

    const panelSrc = read('RivalAccountsPanel.jsx')
    assert.doesNotMatch(panelSrc, /rivalFeed\.toast\.markDone'|rivalFeed\.toast\.deconstruct'/)
    assert.match(panelSrc, /handleUnmarkDone/)
  })

  it('supports reversible markDone <-> unmarkDone on RivalTimelineRow without middots', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const { RivalTimelineRow } = await bundleClient('RivalTimelineRow.jsx')
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const t = (k) => zh[k] || k

    let marked = 0
    let unmarked = 0
    const baseCard = {
      id: 'row-1',
      account_id: 'acc-1',
      post_id: 'p-1',
      title: '测试帖子',
      source_url: 'https://www.tiktok.com/@a/video/1',
      posted_at: new Date().toISOString(),
      account: { id: 'acc-1', nickname: 'Alice', platform: 'tiktok' },
    }

    await React.act(async () => {
      root.render(React.createElement(RivalTimelineRow, {
        card: baseCard,
        t,
        onMarkDone: () => { marked += 1 },
        onUnmarkDone: () => { unmarked += 1 },
      }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const markBtn = container.querySelector('[data-act="markDone"]')
    assert.ok(markBtn)
    assert.equal(container.querySelector('[data-act="unmarkDone"]'), null)
    await React.act(async () => { markBtn.click() })
    assert.equal(marked, 1)

    await React.act(async () => {
      root.render(React.createElement(RivalTimelineRow, {
        card: { ...baseCard, done: true, done_at: null, state: 'replicated', in_library: true },
        t,
        onMarkDone: () => { marked += 1 },
        onUnmarkDone: () => { unmarked += 1 },
      }))
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal(container.querySelector('[data-act="markDone"]'), null)
    assert.equal(container.querySelector('[data-act="unmarkDone"]'), null, 'replicated card without done_at must not expose Undo done')

    await React.act(async () => {
      root.render(React.createElement(RivalTimelineRow, {
        card: { ...baseCard, done: true, done_at: new Date().toISOString(), state: 'done' },
        t,
        onMarkDone: () => { marked += 1 },
        onUnmarkDone: () => { unmarked += 1 },
      }))
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal(container.querySelector('[data-act="markDone"]'), null)
    const unmarkBtn = container.querySelector('[data-act="unmarkDone"]')
    assert.ok(unmarkBtn)
    assert.equal(unmarkBtn.textContent.trim(), zh['rivalFeed.card.unmarkDone'])
    await React.act(async () => { unmarkBtn.click() })
    assert.equal(unmarked, 1)
    assert.equal((container.textContent || '').includes('·'), false)

    await React.act(async () => { root.unmount() })
  })

  it('done-state property: pre-write feed pages keep an optimistic mark across a filter round trip (#519)', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
    const previous = { window: globalThis.window, document: globalThis.document }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document })
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    let completion
    globalThis.__rivalDoneProperty = () => completion.promise
    try {
      const { RivalAccountsPanel } = await bundleClient('RivalAccountsPanel.jsx', {
        './api.js': FULL_API_STUB,
        './rival-add-to-chat.js': 'export async function addRivalPostToSession() { return { ok: true } }',
        './replicate-to-chat.js': 'export async function oneClickReplicate() { return { ok: true } }',
        './rival-api.js': `
          export async function markRivalPostDone() { return globalThis.__rivalDoneProperty() }
          export async function unmarkRivalPostDone() { return { ok: true } }
          export async function convertRivalPost() { return { ok: false } }
          export async function classifyRivalInput() { return { ok: false } }
          export async function importRivalAccount() { return { ok: false } }
        `,
      })
      const labels = new Map(Object.entries(zh))
      const account = { id: 'account-1', handle: 'fixture', platform: 'tiktok' }
      const card = { id: 'p_1', post_id: 'p_1', account_id: account.id, account, done: false, title: 'Fixture' }
      const doneRow = () => container.querySelector('.omnimux-rival-timeline-item.is-done')
      const settled = { ok: true, body: { data: { done_at: '2026-01-01T00:00:00.000Z' } } }
      for (const settleBeforeReturn of [true, false]) {
        for (const staleRevision of [2, 3]) {
          completion = Promise.withResolvers()
          let latestRead = 1
          const render = (cards, ticket) => React.act(async () => {
            root.render(React.createElement(RivalAccountsPanel, {
              key: `${settleBeforeReturn}:${staleRevision}`,
              t: name => labels.get(name) ?? name,
              feed: {
                accounts: [account], cards, feedRevision: ticket, feedLoadTicket: ticket,
                getLatestReadTicket: () => latestRead, loading: false,
              },
            }))
          })
          await render([card], 1)
          await React.act(async () => container.querySelector('[data-act="markDone"]').click())
          assert.ok(doneRow(), 'mark is immediately visible')
          await render([], 2)
          latestRead = staleRevision
          if (settleBeforeReturn) await React.act(async () => completion.resolve(settled))
          await render([{ ...card }], staleRevision)
          assert.ok(doneRow(), 'a returned pre-write snapshot must preserve the mark')
          if (!settleBeforeReturn) await React.act(async () => completion.resolve(settled))
          assert.ok(doneRow(), 'settlement cannot restore the stale unmarked snapshot')
          latestRead++
          await render([{ ...card, done: true, done_at: settled.body.data.done_at }], latestRead)
          assert.ok(doneRow(), 'next authoritative read confirms the completed mark')
        }
      }
    } finally {
      await React.act(async () => root.unmount())
      delete globalThis.__rivalDoneProperty
      Object.assign(globalThis, previous)
      dom.window.close()
    }
  })

  it('serializes per-card markDone/unmarkDone in RivalAccountsPanel so in-flight undo cannot race ahead of mark', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    let resolveMark
    let markCalls = 0
    let unmarkCalls = 0
    let unmarkFail = false
    globalThis.__uxPanelRaceStub = {
      mark: () => {
        markCalls += 1
        return new Promise((resolve) => { resolveMark = resolve })
      },
      unmark: async () => {
        unmarkCalls += 1
        if (unmarkFail) return { ok: false, status: 500, body: { error: 'boom' } }
        return { ok: true, body: { data: { done_at: null } } }
      },
    }

    const { RivalAccountsPanel } = await bundleClient('RivalAccountsPanel.jsx', {
      './api.js': FULL_API_STUB,
      './rival-api.js': `
        export async function classifyRivalInput() { return { ok: true, body: { data: { kind: 'content' } } } }
        export async function importRivalAccount() { return { ok: true, body: { data: {} } } }
        export async function convertRivalPost() { return { ok: false } }
        export async function markRivalPostDone(...args) { return globalThis.__uxPanelRaceStub.mark(...args) }
        export async function unmarkRivalPostDone(...args) { return globalThis.__uxPanelRaceStub.unmark(...args) }
      `,
      './rival-add-to-chat.js': `export async function addRivalPostToSession() { return { ok: true } }`,
      './replicate-to-chat.js': `export async function oneClickReplicate() { return { ok: true } }`,
      './rival-styles.js': `export function injectRivalStyles() {}`,
      './rival-tokens.js': `export function injectRivalTokens() {}`,
    })

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const t = (k) => zh[k] || k
    const card = {
      id: 'acc_1:p_1',
      account_id: 'acc_1',
      post_id: 'p_1',
      title: '竞品测试',
      source_url: 'https://www.tiktok.com/@a/video/1',
      posted_at: new Date().toISOString(),
      done: false,
      done_at: null,
      account: { id: 'acc_1', nickname: 'Alice', platform: 'tiktok' },
    }
    await React.act(async () => {
      root.render(React.createElement(RivalAccountsPanel, {
        t,
        active: true,
        feed: {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }],
          cards: [card],
          feedRevision: 1,
          loading: false,
          hasMore: false,
          loadingMore: false,
        },
      }))
      await new Promise((r) => setTimeout(r, 25))
    })

    await React.act(async () => {
      container.querySelector('[data-act="markDone"]')?.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal(markCalls, 1)
    const pendingUndoBtn = container.querySelector('[data-act="unmarkDone"]')
    assert.ok(pendingUndoBtn, 'optimistic done_at sets Undo done button while POST is in flight')
    assert.equal(pendingUndoBtn.disabled, true, 'Undo done button must stay disabled while markDone is pending')
    await React.act(async () => { pendingUndoBtn.click() })
    assert.equal(unmarkCalls, 0, 'clicking disabled Undo done while POST is in flight must not send DELETE')

    await React.act(async () => {
      resolveMark({ ok: true, body: { data: { done_at: '2026-01-01T00:00:00.000Z' } } })
      await new Promise((r) => setTimeout(r, 25))
    })
    const readyUndoBtn = container.querySelector('[data-act="unmarkDone"]')
    assert.ok(readyUndoBtn)
    assert.equal(readyUndoBtn.disabled, false)

    // Pagination append (same feedRevision: 1, page 2 appended) must preserve page-1 settled markDone override
    const card2 = { ...card, id: 'acc_1:p_2', post_id: 'p_2', title: '第二页作品' }
    await React.act(async () => {
      root.render(React.createElement(RivalAccountsPanel, {
        t,
        active: true,
        feed: {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }],
          cards: [{ ...card }, card2],
          feedRevision: 1,
          loading: false,
          hasMore: false,
          loadingMore: false,
        },
      }))
      await new Promise((r) => setTimeout(r, 25))
    })
    const page1RowAfterLoadMore = container.querySelector('[data-card-id="acc_1:p_1"]')
    assert.ok(page1RowAfterLoadMore?.querySelector('[data-act="unmarkDone"]'), 'pagination append must preserve page-1 settled done state')
    assert.equal(page1RowAfterLoadMore?.querySelector('[data-act="markDone"]'), null)

    // Failed Undo before Host refresh must restore last confirmed markDone state so Undo stays retryable
    unmarkFail = true
    await React.act(async () => {
      page1RowAfterLoadMore.querySelector('[data-act="unmarkDone"]').click()
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.equal(unmarkCalls, 1)
    const retryUndoBtn = container.querySelector('[data-card-id="acc_1:p_1"] [data-act="unmarkDone"]')
    assert.ok(retryUndoBtn && !retryUndoBtn.disabled, 'failed Undo must preserve prior confirmed Done state and keep Undo retryable')
    assert.equal(container.querySelector('[data-card-id="acc_1:p_1"] [data-act="markDone"]'), null)

    // Next Host feed refresh (feedRevision: 2) showing the post unmarked elsewhere must retire settled optimistic override
    await React.act(async () => {
      root.render(React.createElement(RivalAccountsPanel, {
        t,
        active: true,
        feed: {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }],
          cards: [{ ...card, done: false, done_at: null }],
          feedRevision: 2,
          loading: false,
          hasMore: false,
          loadingMore: false,
        },
      }))
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.ok(container.querySelector('[data-act="markDone"]'), 'Host refresh retires settled optimistic done override')
    assert.equal(container.querySelector('[data-act="unmarkDone"]'), null)

    // Re-mark, settle, and undo cleanly
    unmarkFail = false
    await React.act(async () => {
      container.querySelector('[data-act="markDone"]')?.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    await React.act(async () => {
      resolveMark({ ok: true, body: { data: { done_at: '2026-01-01T00:00:00.000Z' } } })
      await new Promise((r) => setTimeout(r, 25))
    })
    await React.act(async () => {
      container.querySelector('[data-act="unmarkDone"]')?.click()
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.equal(unmarkCalls, 2)

    // Fail-closed: when feedRevision is omitted, any new cards reference (even with matching prefix + more rows) must retire settled override
    await React.act(async () => {
      root.render(React.createElement(RivalAccountsPanel, {
        t,
        active: true,
        feed: {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }],
          cards: [card],
          loading: false,
          hasMore: false,
          loadingMore: false,
        },
      }))
      await new Promise((r) => setTimeout(r, 25))
    })
    await React.act(async () => {
      container.querySelector('[data-act="markDone"]')?.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    await React.act(async () => {
      resolveMark({ ok: true, body: { data: { done_at: '2026-01-01T00:00:00.000Z' } } })
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.ok(container.querySelector('[data-card-id="acc_1:p_1"] [data-act="unmarkDone"]'))
    await React.act(async () => {
      root.render(React.createElement(RivalAccountsPanel, {
        t,
        active: true,
        feed: {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }],
          cards: [{ ...card, done: false, done_at: null }, card2],
          loading: false,
          hasMore: false,
          loadingMore: false,
        },
      }))
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.ok(
      container.querySelector('[data-card-id="acc_1:p_1"] [data-act="markDone"]'),
      'omitted feedRevision must fail closed on cards replacement even when prefix matches with more rows',
    )
    assert.equal(container.querySelector('[data-card-id="acc_1:p_1"] [data-act="unmarkDone"]'), null)

    const feedHookSrc = read('use-rival-feed.js')
    assert.match(feedHookSrc, /const \[feedRevision, setFeedRevision\] = useState\(0\)/)
    assert.match(feedHookSrc, /setFeedRevision\(\(n\) => n \+ 1\)/)

    await React.act(async () => { root.unmount() })
    delete globalThis.__uxPanelRaceStub
  })

  it('retires settled done override on a fresh RivalAccountsPanel when switching from feedRevision=1 to omitted feedRevision without epoch-1 collision', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    let resolveMark
    globalThis.__uxPanelEpochStub = {
      mark: () => new Promise((resolve) => { resolveMark = resolve }),
    }
    const { RivalAccountsPanel } = await bundleClient('RivalAccountsPanel.jsx', {
      './api.js': FULL_API_STUB,
      './rival-api.js': `
        export async function classifyRivalInput() { return { ok: true, body: { data: { kind: 'content' } } } }
        export async function importRivalAccount() { return { ok: true, body: { data: {} } } }
        export async function convertRivalPost() { return { ok: false } }
        export async function markRivalPostDone(...args) { return globalThis.__uxPanelEpochStub.mark(...args) }
        export async function unmarkRivalPostDone() { return { ok: true, body: { data: { done_at: null } } } }
      `,
      './rival-add-to-chat.js': `export async function addRivalPostToSession() { return { ok: true } }`,
      './replicate-to-chat.js': `export async function oneClickReplicate() { return { ok: true } }`,
      './rival-styles.js': `export function injectRivalStyles() {}`,
      './rival-tokens.js': `export function injectRivalTokens() {}`,
    })

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const t = (k) => zh[k] || k
    const card = {
      id: 'acc_1:p_1',
      account_id: 'acc_1',
      post_id: 'p_1',
      title: '独立挂载碰撞回归',
      source_url: 'https://www.tiktok.com/@a/video/1',
      posted_at: new Date().toISOString(),
      done: false,
      done_at: null,
      account: { id: 'acc_1', nickname: 'Alice', platform: 'tiktok' },
    }

    // Fresh mount: fallbackEpochRef starts at 0 while explicit feedRevision is 1
    await React.act(async () => {
      root.render(React.createElement(RivalAccountsPanel, {
        t,
        active: true,
        feed: {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }],
          cards: [card],
          feedRevision: 1,
          loading: false,
          hasMore: false,
          loadingMore: false,
        },
      }))
      await new Promise((r) => setTimeout(r, 25))
    })
    await React.act(async () => {
      container.querySelector('[data-card-id="acc_1:p_1"] [data-act="markDone"]')?.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    await React.act(async () => {
      resolveMark({ ok: true, body: { data: { done_at: '2026-01-01T00:00:00.000Z' } } })
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.ok(container.querySelector('[data-card-id="acc_1:p_1"] [data-act="unmarkDone"]'))

    // Transition directly from feedRevision=1 to omitted feedRevision with new cards reference:
    // fallbackEpochRef advances 0 -> 1 ('fallback:1' != 'rev:1') and must retire settled override
    await React.act(async () => {
      root.render(React.createElement(RivalAccountsPanel, {
        t,
        active: true,
        feed: {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }],
          cards: [{ ...card, done: false, done_at: null }],
          loading: false,
          hasMore: false,
          loadingMore: false,
        },
      }))
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.ok(
      container.querySelector('[data-card-id="acc_1:p_1"] [data-act="markDone"]'),
      'switching from feedRevision=1 to omitted feedRevision must not collide on epoch 1 and must retire settled override',
    )
    assert.equal(container.querySelector('[data-card-id="acc_1:p_1"] [data-act="unmarkDone"]'), null)

    await React.act(async () => { root.unmount() })
    delete globalThis.__uxPanelEpochStub
  })

  it('resets dialog inputs on close in InspirationInlineImportDialog and RivalImportDialog', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const stubs = {
      './rival-api.js': `
        export async function classifyRivalInput() { return { ok: true, body: { data: { kind: 'content' } } } }
        export async function importRivalAccount() { return { ok: true, body: { data: {} } } }
      `,
      './api.js': `export async function importLocalInspiration() { return { ok: true, body: { data: {} } } }`,
    }
    const { RivalImportDialog } = await bundleClient('RivalImportDialog.jsx', stubs)
    const { InspirationInlineImportDialog } = await bundleClient('InspirationInlineImportDialog.jsx', stubs)
    const t = (k) => zh[k] || k

    for (const Comp of [RivalImportDialog, InspirationInlineImportDialog]) {
      const container = dom.window.document.getElementById('root')
      const root = createRoot(container)
      await React.act(async () => {
        root.render(React.createElement(Comp, { open: true, t, onClose: () => {}, onImported: () => {} }))
        await new Promise((r) => setTimeout(r, 20))
      })
      const input = container.querySelector('input[type="url"]')
      assert.ok(input)
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(input, 'https://www.tiktok.com/@creator/video/123')
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })

      await React.act(async () => {
        root.render(React.createElement(Comp, { open: false, t, onClose: () => {}, onImported: () => {} }))
        await new Promise((r) => setTimeout(r, 20))
      })
      await React.act(async () => {
        root.render(React.createElement(Comp, { open: true, t, onClose: () => {}, onImported: () => {} }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('input[type="url"]')?.value, '')
      await React.act(async () => { root.unmount() })
    }
  })

  it('import dialog property: a prior classification completion cannot replace the reopened form state (#519)', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const previous = { window: globalThis.window, document: globalThis.document }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document })
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    let classify
    const calls = []
    globalThis.__rivalClassifyPropertyFixture = value => {
      calls.push(value)
      return classify.promise
    }
    try {
      const { RivalImportDialog } = await bundleClient('RivalImportDialog.jsx', {
        './rival-api.js': `
          export async function classifyRivalInput(value) { return globalThis.__rivalClassifyPropertyFixture(value) }
          export async function importRivalAccount() { throw new Error('stale classification must not write') }
        `,
        './api.js': `export async function importLocalInspiration() { throw new Error('stale classification must not write') }`,
      })
      const labels = new Map(Object.entries(zh))
      const render = (open, key, onImported) => React.act(async () => {
        root.render(React.createElement(RivalImportDialog, { key, open, t: name => labels.get(name) ?? name, onClose() {}, onImported }))
      })
      const change = value => {
        const input = container.querySelector('input[type="url"]')
        input.setRangeText(value, 0, input.value.length)
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      }
      for (const closeCount of [1, 2]) {
        for (const failure of ['http', 'exception']) {
          const url = 'https://www.tiktok.com/@creator/video/1'
          const nextUrl = 'https://www.tiktok.com/@replacement/video/2'
          let imports = 0
          const onImported = () => { imports++ }
          const key = `${closeCount}:${failure}`
          classify = Promise.withResolvers()
          calls.length = 0
          await render(true, key, onImported)
          await React.act(async () => change(url))
          await React.act(async () => {
            const submit = [...container.querySelectorAll('button')].find(button => button.textContent.trim() === zh['rivalAccounts.import.submit'])
            assert.ok(submit && !submit.disabled)
            submit.click()
          })
          assert.deepEqual(calls, [url])
          for (let count = 0; count < closeCount; count++) {
            await render(false, key, onImported)
            await render(true, key, onImported)
          }
          await React.act(async () => change(nextUrl))
          await React.act(async () => {
            if (failure === 'http') classify.resolve({ ok: false, body: { error: 'old-classification' } })
            else classify.reject(new Error('old-classification'))
          })
          assert.equal(imports, 0)
          assert.equal(container.querySelector('input[type="url"]')?.value, nextUrl)
          assert.equal(container.querySelector('[role="alert"]'), null, `stale ${failure} failure after ${closeCount} opens`)
          assert.doesNotMatch(container.textContent, /old-classification/)
        }
      }
    } finally {
      await React.act(async () => root.unmount())
      delete globalThis.__rivalClassifyPropertyFixture
      Object.assign(globalThis, previous)
      dom.window.close()
    }
  })

  it('submitted import property: late accepted results reconcile once and failures leave the next dialog untouched (#519)', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const previous = { window: globalThis.window, document: globalThis.document }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document })
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    let submitted
    const requests = []
    globalThis.__inspirationSubmittedImportProperty = (request) => {
      requests.push(request)
      return submitted.promise
    }
    try {
      const { InspirationInlineImportDialog } = await bundleClient('InspirationInlineImportDialog.jsx', {
        './rival-api.js': `
          export async function classifyRivalInput() { return { ok: true, body: { data: { kind: 'content' } } } }
          export async function importRivalAccount() { throw new Error('content must use the content importer') }
        `,
        './api.js': `export async function importLocalInspiration(request) { return globalThis.__inspirationSubmittedImportProperty(request) }`,
      })
      const labels = new Map(Object.entries(zh))
      const url = 'https://www.tiktok.com/@creator/video/2'
      for (const reopenFirst of [true, false]) {
        for (const outcome of ['accepted', 'completed', 'failed-response', 'failed-request']) {
          const key = `${reopenFirst}:${outcome}`
          const record = { id: `inspiration-${outcome}` }
          const imported = []
          const closes = []
          submitted = Promise.withResolvers()
          requests.length = 0
          const render = (open, session) => React.act(async () => {
            root.render(React.createElement(InspirationInlineImportDialog, {
              key, open, t: name => labels.get(name) ?? name,
              onImported(item, meta) { imported.push({ session, item, meta }) },
              onClose() { closes.push(session) },
            }))
          })
          await render(true, 'origin')
          const input = container.querySelector('input[type="url"]')
          await React.act(async () => {
            input.setRangeText(url, 0, 0)
            input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
          })
          await React.act(async () => input.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true })))
          const submit = [...container.querySelectorAll('button')].find(button => button.textContent.trim() === zh['add.submit'])
          assert.ok(submit && !submit.disabled)
          await React.act(async () => submit.click())
          assert.equal(requests.length, 1, 'the write must be submitted before dismissal')
          await render(false, 'next')
          if (reopenFirst) await render(true, 'next')
          await React.act(async () => {
            if (outcome === 'accepted' || outcome === 'completed') {
              submitted.resolve({ ok: true, status: outcome === 'accepted' ? 202 : 200, body: { data: record } })
            } else if (outcome === 'failed-response') {
              submitted.resolve({ ok: false, status: 502, body: { error: 'old import failure' } })
            } else {
              submitted.reject(new Error('old import failure'))
            }
          })
          if (!reopenFirst) await render(true, 'next')
          const landed = outcome === 'accepted' || outcome === 'completed'
          assert.deepEqual(imported, landed ? [{ session: 'next', item: record, meta: { background: true } }] : [], key)
          assert.deepEqual(closes, [], 'late settlement must not close the next dialog')
          assert.equal(container.querySelector('input[type="url"]')?.value, '')
          assert.doesNotMatch(container.textContent, /old import failure/)
        }
      }
    } finally {
      await React.act(async () => root.unmount())
      delete globalThis.__inspirationSubmittedImportProperty
      Object.assign(globalThis, previous)
      dom.window.close()
    }
  })

  it('ignores stale async classify/import completions after dialog close/reopen', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    let resolveClassify
    let resolveImport
    let classifyCalls = 0
    let importCalls = 0
    globalThis.__uxImportDialogRace = {
      classify: () => {
        classifyCalls += 1
        return new Promise((r) => { resolveClassify = r })
      },
      importLocal: () => {
        importCalls += 1
        return new Promise((r) => { resolveImport = r })
      },
    }
    const stubs = {
      './rival-api.js': `
        export async function classifyRivalInput(...args) { return globalThis.__uxImportDialogRace.classify(...args) }
        export async function importRivalAccount() { return { ok: true, body: { data: {} } } }
      `,
      './api.js': `export async function importLocalInspiration(...args) { return globalThis.__uxImportDialogRace.importLocal(...args) }`,
    }
    const { RivalImportDialog } = await bundleClient('RivalImportDialog.jsx', stubs)
    const { InspirationInlineImportDialog } = await bundleClient('InspirationInlineImportDialog.jsx', stubs)
    const t = (k) => zh[k] || k
    const container = dom.window.document.getElementById('root')

    // 1. RivalImportDialog close/reopen drops stale classify error
    let rivalImported = 0
    let root = createRoot(container)
    await React.act(async () => {
      root.render(React.createElement(RivalImportDialog, {
        open: true, t, onClose: () => {}, onImported: () => { rivalImported += 1 },
      }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const rInput = container.querySelector('input[type="url"]')
    assert.ok(rInput)
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(rInput, 'https://www.tiktok.com/@c/video/1')
      rInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const rivalSubmitBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['rivalAccounts.import.submit'])
    assert.ok(rivalSubmitBtn && !rivalSubmitBtn.disabled)
    await React.act(async () => {
      rivalSubmitBtn.click()
      await new Promise((r) => setTimeout(r, 15))
    })
    assert.equal(classifyCalls, 1)
    assert.equal(typeof resolveClassify, 'function')
    // Close & reopen before classify settles
    await React.act(async () => {
      root.render(React.createElement(RivalImportDialog, { open: false, t, onClose: () => {}, onImported: () => { rivalImported += 1 } }))
      await new Promise((r) => setTimeout(r, 10))
    })
    await React.act(async () => {
      root.render(React.createElement(RivalImportDialog, { open: true, t, onClose: () => {}, onImported: () => { rivalImported += 1 } }))
      await new Promise((r) => setTimeout(r, 10))
    })
    await React.act(async () => {
      resolveClassify({ ok: false, body: { error: 'stale-classify-error' } })
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal((container.textContent || '').includes('stale-classify-error'), false)
    assert.equal(rivalImported, 0)
    await React.act(async () => { root.unmount() })

    // 2. InspirationInlineImportDialog close/reopen drops stale import callbacks and marks late reconcile as background
    let inlineImported = 0
    let inlineLastMeta = null
    let inlineClosed = 0
    globalThis.__uxImportDialogRace.classify = async () => ({ ok: true, body: { data: { kind: 'content' } } })
    root = createRoot(container)
    await React.act(async () => {
      root.render(React.createElement(InspirationInlineImportDialog, {
        open: true,
        t,
        onClose: () => { inlineClosed += 1 },
        onImported: (_item, meta) => {
          inlineImported += 1
          inlineLastMeta = meta ?? null
        },
      }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const iInput = container.querySelector('input[type="url"]')
    assert.ok(iInput)
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(iInput, 'https://www.tiktok.com/@c/video/2')
      iInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 360))
    })
    const inlineSubmitBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['add.submit'])
    assert.ok(inlineSubmitBtn && !inlineSubmitBtn.disabled, 'inline import primary button must be enabled after classification')
    await React.act(async () => {
      inlineSubmitBtn.click()
      await new Promise((r) => setTimeout(r, 15))
    })
    assert.equal(importCalls, 1)
    assert.equal(typeof resolveImport, 'function')
    await React.act(async () => {
      root.render(React.createElement(InspirationInlineImportDialog, {
        open: false,
        t,
        onClose: () => { inlineClosed += 1 },
        onImported: (_item, meta) => {
          inlineImported += 1
          inlineLastMeta = meta ?? null
        },
      }))
      await new Promise((r) => setTimeout(r, 10))
    })
    await React.act(async () => {
      root.render(React.createElement(InspirationInlineImportDialog, {
        open: true,
        t,
        onClose: () => { inlineClosed += 1 },
        onImported: (_item, meta) => {
          inlineImported += 1
          inlineLastMeta = meta ?? null
        },
      }))
      await new Promise((r) => setTimeout(r, 10))
    })
    await React.act(async () => {
      resolveImport({ ok: true, status: 202, body: { data: { id: 'stale-row' } } })
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal(inlineImported, 1, 'committed backend import must still reconcile parent feed when dialog closed/reopened')
    assert.deepEqual(inlineLastMeta, { background: true }, 'late inline import reconcile must carry background: true')
    assert.equal(inlineClosed, 0, 'closed/reopened import completion must not re-close new dialog session')
    await React.act(async () => { root.unmount() })

    // 3. Real RivalAccountsPanel + RivalImportDialog + tabAfterContentImport Shell:
    //    late account AND late post imports reconcile in background without closing/unmounting reopened dialog,
    //    while active-session post completion navigates to 'local' and unmounts Rivals panel cleanly.
    let rivalAccountCalls = 0
    let rivalContentCalls = 0
    let resolveRivalImport
    let resolveRivalContent
    let deferRivalContent = true
    let rivalKind = 'account'
    let rivalPostImported = 0
    let rivalPostContentImported = 0
    let lastAccountMeta = null
    let lastContentMeta = null
    globalThis.__uxRivalPostStubFn = () => {
      rivalAccountCalls += 1
      return new Promise((r) => { resolveRivalImport = r })
    }
    globalThis.__uxRivalContentStubFn = () => {
      rivalContentCalls += 1
      if (deferRivalContent) {
        return new Promise((r) => { resolveRivalContent = r })
      }
      return Promise.resolve({ ok: true, body: { data: { id: 'insp_content_active', title: 'Active Content' } } })
    }
    const { RivalAccountsPanel: RealRivalPanel } = await bundleClient('RivalAccountsPanel.jsx', {
      './api.js': `
        ${FULL_API_STUB.replace('export async function importLocalInspiration() { return { ok: true, body: { data: {} } } }', 'export async function importLocalInspiration(...args) { return globalThis.__uxRivalContentStubFn(...args) }')}
      `,
      './rival-api.js': `
        export async function classifyRivalInput() { return { ok: true, body: { data: { kind: globalThis.__uxRivalKind } } } }
        export async function importRivalAccount(...args) { return globalThis.__uxRivalPostStubFn(...args) }
        export async function convertRivalPost() { return { ok: false } }
        export async function markRivalPostDone() { return { ok: true, body: { data: {} } } }
        export async function unmarkRivalPostDone() { return { ok: true, body: { data: { done_at: null } } } }
      `,
      './rival-add-to-chat.js': `export async function addRivalPostToSession() { return { ok: true } }`,
      './replicate-to-chat.js': `export async function oneClickReplicate() { return { ok: true } }`,
      './rival-styles.js': `export function injectRivalStyles() {}`,
      './rival-tokens.js': `export function injectRivalTokens() {}`,
    })
    globalThis.__uxRivalKind = rivalKind
    root = createRoot(container)
    const emptyRivalFeed = {
      accounts: [],
      cards: [],
      loading: false,
      hasMore: false,
      loadingMore: false,
      selection: { mode: 'all', ids: [] },
      resetAccounts: () => {},
      retryFetch: () => {},
    }
    function RivalsTabShell() {
      const [tab, setTab] = React.useState('rivals')
      return tab === 'rivals'
        ? React.createElement(RealRivalPanel, {
            t,
            active: true,
            feed: emptyRivalFeed,
            onImported: (_item, meta) => {
              rivalPostContentImported += 1
              lastContentMeta = meta ?? null
              if (!meta?.background) setTab((prev) => tabAfterContentImport(prev))
            },
            onAccountImported: (_acc, meta) => {
              rivalPostImported += 1
              lastAccountMeta = meta ?? null
              if (!meta?.background) setTab('rivals')
            },
          })
        : React.createElement('p', { 'data-tab-panel': tab }, 'Local tab')
    }
    await React.act(async () => {
      root.render(React.createElement(RivalsTabShell))
      await new Promise((r) => setTimeout(r, 20))
    })
    const openDialogFromPanel = async () => {
      const openBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(zh['rivalAccounts.import.btn']))
      assert.ok(openBtn, 'panel empty state must render import trigger button')
      await React.act(async () => {
        openBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
    }
    const closeAndReopenDialog = async () => {
      const closeBtn = container.querySelector(`[role="dialog"] button[aria-label="${zh['close']}"]`)
      assert.ok(closeBtn, 'dialog header close button must exist while loading')
      await React.act(async () => {
        closeBtn.click()
        await new Promise((r) => setTimeout(r, 15))
      })
      assert.equal(container.querySelector('[role="dialog"] input[type="url"]'), null, 'dialog must close on header close button')
      await openDialogFromPanel()
      assert.ok(container.querySelector('[role="dialog"] input[type="url"]'), 'dialog must reopen before late completion resolves')
    }

    // 3a. Late account import reconciles in background without closing reopened dialog.
    await openDialogFromPanel()
    const rivalInput = container.querySelector('[role="dialog"] input[type="url"]')
    assert.ok(rivalInput, 'dialog URL input must be open')
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(rivalInput, 'https://www.tiktok.com/@postreconcile')
      rivalInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const rSubmit = [...container.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === zh['rivalAccounts.import.submit'])
    assert.ok(rSubmit && !rSubmit.disabled)
    await React.act(async () => {
      rSubmit.click()
      await new Promise((r) => setTimeout(r, 15))
    })
    assert.equal(rivalAccountCalls, 1)
    assert.equal(typeof resolveRivalImport, 'function')
    await closeAndReopenDialog()
    await React.act(async () => {
      resolveRivalImport({ ok: true, body: { data: { id: 'acc_late', handle: 'postreconcile' } } })
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.equal(rivalPostImported, 1, 'committed account import must still invoke onAccountImported after dialog close/reopen')
    assert.deepEqual(lastAccountMeta, { background: true })
    assert.ok(container.querySelector('[role="dialog"] input[type="url"]'), 'late account completion from closed session must not close reopened dialog')

    // 3b. Late content (post) import reconciles in background without navigating off 'rivals' or unmounting reopened dialog.
    globalThis.__uxRivalKind = 'content'
    const latePostInput = container.querySelector('[role="dialog"] input[type="url"]')
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(latePostInput, 'https://www.tiktok.com/@postreconcile/video/777')
      latePostInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const latePostSubmit = [...container.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === zh['rivalAccounts.import.submit'])
    assert.ok(latePostSubmit && !latePostSubmit.disabled)
    await React.act(async () => {
      latePostSubmit.click()
      await new Promise((r) => setTimeout(r, 15))
    })
    assert.equal(rivalContentCalls, 1)
    assert.equal(typeof resolveRivalContent, 'function')
    await closeAndReopenDialog()
    await React.act(async () => {
      resolveRivalContent({ ok: true, body: { data: { id: 'insp_late_post', title: 'Late Post' } } })
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.equal(rivalPostContentImported, 1, 'late post import must still reconcile parent feed')
    assert.deepEqual(lastContentMeta, { background: true })
    assert.equal(container.querySelector('[data-tab-panel="local"]'), null, 'late post import must NOT navigate shell off rivals tab')
    assert.ok(container.querySelector('[role="dialog"] input[type="url"]'), 'late post completion from closed session must not close/unmount reopened dialog')

    // 3c. Active-session content completion DOES navigate to 'local' and close/unmount Rivals panel.
    deferRivalContent = false
    const activeInput = container.querySelector('[role="dialog"] input[type="url"]')
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(activeInput, 'https://www.tiktok.com/@postreconcile/video/999')
      activeInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const activeSubmit = [...container.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === zh['rivalAccounts.import.submit'])
    assert.ok(activeSubmit && !activeSubmit.disabled)
    await React.act(async () => {
      activeSubmit.click()
      await new Promise((r) => setTimeout(r, 25))
    })
    assert.equal(rivalContentCalls, 2)
    assert.equal(rivalPostContentImported, 2)
    assert.equal(lastContentMeta, null)
    assert.ok(container.querySelector('[data-tab-panel="local"]'), 'active-session post import must transition from rivals to local')
    assert.equal(container.querySelector('[role="dialog"] input[type="url"]'), null, 'active-session completion must close RivalImportDialog')

    await React.act(async () => { root.unmount() })

    // 3d. Post-await session guard: close & reopen WHILE async onImported callback is awaiting must not close reopened dialog.
    let resolveDeferredCb
    let deferredCbCloseCount = 0
    const { RivalImportDialog: RivalDialogAwait } = await bundleClient('RivalImportDialog.jsx', {
      './rival-api.js': `
        export async function classifyRivalInput() { return { ok: true, body: { data: { kind: 'content' } } } }
        export async function importRivalAccount() { return { ok: true, body: { data: {} } } }
      `,
      './api.js': `export async function importLocalInspiration() { return { ok: true, body: { data: { id: 'await_1', title: 'Await Guard' } } } }`,
    })
    root = createRoot(container)
    const deferredOnImported = () => new Promise((r) => { resolveDeferredCb = r })
    await React.act(async () => {
      root.render(React.createElement(RivalDialogAwait, {
        open: true,
        t,
        onClose: () => { deferredCbCloseCount += 1 },
        onImported: deferredOnImported,
      }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const awaitInput = container.querySelector('[role="dialog"] input[type="url"]')
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(awaitInput, 'https://www.tiktok.com/@await/video/1')
      awaitInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })
    const awaitSubmit = [...container.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === zh['rivalAccounts.import.submit'])
    await React.act(async () => {
      awaitSubmit?.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal(typeof resolveDeferredCb, 'function', 'async onImported callback must be in flight')
    await React.act(async () => {
      root.render(React.createElement(RivalDialogAwait, {
        open: false,
        t,
        onClose: () => { deferredCbCloseCount += 1 },
        onImported: deferredOnImported,
      }))
      await new Promise((r) => setTimeout(r, 10))
    })
    await React.act(async () => {
      root.render(React.createElement(RivalDialogAwait, {
        open: true,
        t,
        onClose: () => { deferredCbCloseCount += 1 },
        onImported: deferredOnImported,
      }))
      await new Promise((r) => setTimeout(r, 10))
    })
    await React.act(async () => {
      resolveDeferredCb()
      await new Promise((r) => setTimeout(r, 20))
    })
    assert.equal(deferredCbCloseCount, 0, 'awaited callback completing after close/reopen must not invoke onClose for the new session')
    assert.ok(container.querySelector('[role="dialog"] input[type="url"]'), 'reopened dialog must remain open after awaited callback settles')

    await React.act(async () => { root.unmount() })
    delete globalThis.__uxRivalPostStubFn
    delete globalThis.__uxRivalContentStubFn
    delete globalThis.__uxRivalKind
    delete globalThis.__uxImportDialogRace
  })

  it('guards dirty creation draft close with ConfirmModal, restores saved draft on Discard, and prefills clip start_seconds=0', async () => {
    const sectionSrc = read('InspirationSection.jsx')
    for (const distinctKey of ['country.all', 'duration.all', 'views.all', 'traffic.all', 'date.all', 'filter.type']) {
      assert.match(sectionSrc, new RegExp(`t\\(['"]${distinctKey.replace('.', '\\.')}['"]\\)`), `expected distinct filter default label ${distinctKey}`)
    }
    assert.match(sectionSrc, /\bcategoryOptions\b/)
    assert.equal(buildCategoryFilterOptions((k) => zh[k] || k)[0]?.label, zh['category.all'])
    assert.equal(buildCategoryFilterOptions((k) => en[k] || k)[0]?.label, en['category.all'])
    const publicFilterKeys = ['country.all', 'category.all', 'duration.all', 'views.all', 'traffic.all', 'date.all']
    assert.equal(new Set(publicFilterKeys.map((k) => zh[k])).size, 6, 'all 6 zh public filter default labels must be distinct')
    assert.equal(new Set(publicFilterKeys.map((k) => en[k])).size, 6, 'all 6 en public filter default labels must be distinct')
    assert.doesNotMatch(INSPIRATION_CSS, /\.omnimux-inspiration-import-notice[\s\S]{0,160}--dsw-alias-bg-secondary\b/)
    assert.match(INSPIRATION_CSS, /\.omnimux-inspiration-import-notice[\s\S]{0,160}--dsw-alias-bg-module-platform\b/)

    const detailSrc = read('InspirationPostDetail.jsx')
    assert.match(detailSrc, /const \[draftDirty, setDraftDirty\] = useState\(false\)/)
    assert.match(detailSrc, /const requestCloseDrawer = \(\) =>/)
    assert.match(detailSrc, /createPortalSafe\([\s\S]*?role="alertdialog"[\s\S]*?post\.draftUnsavedTitle/)
    assert.match(detailSrc, /start_seconds:\s*'0'/)

    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const origGetClientRectsDesc = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, 'getClientRects')
    dom.window.HTMLElement.prototype.getClientRects = function getClientRects() {
      return [{ width: 10, height: 10 }]
    }
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      getComputedStyle: globalThis.getComputedStyle,
      HTMLElement: globalThis.HTMLElement,
      HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
      HTMLInputElement: globalThis.HTMLInputElement,
      Event: globalThis.Event,
    }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.getComputedStyle = dom.window.getComputedStyle
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
    globalThis.HTMLInputElement = dom.window.HTMLInputElement
    globalThis.Event = dom.window.Event
    globalThis.__dshShimPortal = nodeRequire('react-dom').createPortal

    try {
      const { InspirationPostDetail } = await bundleClient('InspirationPostDetail.jsx', {
        './api.js': FULL_API_STUB,
      })
      const { PreviewModalLayer } = await bundleClient('PreviewModalLayer.jsx', {})

      const container = dom.window.document.getElementById('root')
      const root = createRoot(container)
      const t = (k) => zh[k] || k
      const renderInPreview = (targetItem) => React.createElement(
        React.StrictMode,
        null,
        React.createElement(
          PreviewModalLayer,
          { onClose: () => {}, title: targetItem.title },
          React.createElement(InspirationPostDetail, { item: targetItem, t }),
        ),
      )
      const item = {
        id: 'post_discard_1',
        is_local: false,
        platform: 'tiktok',
        title: '草稿恢复测试',
        content: '一条真实灵感正文内容',
        source_url: 'https://www.tiktok.com/@alice/video/1',
        creator: { name: 'Alice', handle: 'alice' },
        media_items: [{ type: 'image', url: 'https://cdn.example.com/init.jpg' }],
        creation_draft: {
          references: [{ kind: 'media', media_index: 0 }],
          purpose: 'idea',
          intent: '已保存要求',
          clips: [],
          manual: false,
        },
      }

      // For dirty drafts, closing from either entry requires a decision; keeping preserves edits and discarding restores the saved value.
      for (const trigger of ['button', 'Escape']) {
        for (const keep of [true, false]) {
          const scenarioItem = { ...item, id: `draft-${trigger}-${keep}` }
          await React.act(async () => {
            root.render(renderInPreview(scenarioItem))
          })
          await React.act(async () => container.querySelector('.omnimux-inspiration-modal-replicate')?.click())
          const edited = container.querySelector('.omnimux-post-creation-drawer textarea')
          assert.ok(edited)
          await React.act(async () => {
            edited.setRangeText('临时要求', 0, edited.value.length)
            edited.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
          })
          await React.act(async () => {
            if (trigger === 'Escape') {
              dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: trigger, bubbles: true, cancelable: true }))
            } else {
              container.querySelector(`.omnimux-post-creation-drawer [aria-label="${zh['close']}"]`)?.click()
            }
          })
          const dialog = container.querySelector('[role="alertdialog"]')
          assert.ok(dialog, `dirty draft dismissal by ${trigger} must ask before closing`)
          const label = keep ? zh['post.draftKeepEditing'] : zh['post.draftDiscard']
          const decision = [...dialog.querySelectorAll('button')].find(button => button.textContent.trim() === label)
          assert.ok(decision)
          await React.act(async () => decision.click())
          assert.equal(container.querySelector('[role="alertdialog"]'), null)
          const drawer = container.querySelector('.omnimux-post-creation-drawer')
          if (keep) {
            assert.equal(drawer?.querySelector('textarea')?.value, '临时要求')
          } else {
            assert.equal(drawer, null)
            await React.act(async () => container.querySelector('.omnimux-inspiration-modal-replicate')?.click())
            assert.equal(container.querySelector('.omnimux-post-creation-drawer textarea')?.value, '已保存要求')
          }
          await React.act(async () => root.render(null))
        }
      }

      await React.act(async () => {
        root.render(renderInPreview(item))
        await new Promise((r) => setTimeout(r, 30))
      })

      // Update item.media_items WHILE CLEAN (same postIdentity) -> [item] effect must reconcile draft text from 图片 1 to 视频 1
      const cleanUpdatedItem = { ...item, media_items: [{ type: 'video', url: 'https://cdn.example.com/synced.mp4' }] }
      await React.act(async () => {
        root.render(renderInPreview(cleanUpdatedItem))
        await new Promise((r) => setTimeout(r, 20))
      })

      // Open creation drawer using the already-saved media reference
      const openDrawerBtn = container.querySelector('.omnimux-inspiration-modal-replicate')
      assert.ok(openDrawerBtn && !openDrawerBtn.disabled)
      await React.act(async () => {
        openDrawerBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })

      // Verify clean [item] reconciliation updated draft body textarea before any user edit
      const drawerAreasBefore = container.querySelectorAll('.omnimux-post-creation-drawer textarea')
      const intentArea = drawerAreasBefore[0]
      assert.ok(intentArea)
      assert.equal(intentArea.value, '已保存要求')
      assert.ok(
        drawerAreasBefore[1]?.value?.includes('- 视频 1'),
        '[item] effect must update clean draft body text when item prop updates',
      )

      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set
        setter.call(intentArea, '未保存的临时要求')
        intentArea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(intentArea.value, '未保存的临时要求')

      // Switch purpose pill and update item while DIRTY -> must preserve dirty edit & clean Discard baseline
      const altPurposeBtn = container.querySelector('.omnimux-post-purpose button[aria-pressed="false"]')
      await React.act(async () => {
        altPurposeBtn?.click()
        await new Promise((r) => setTimeout(r, 20))
      })

      await React.act(async () => {
        root.render(renderInPreview({ ...cleanUpdatedItem, title: '草稿脏态期间的更新标题', content: '服务端脏态更新正文' }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer textarea')?.value, '未保存的临时要求')

      // Request close -> alertdialog portals INSIDE native <dialog> top layer -> capture Tab trap + Escape focus return inside drawer
      const closeLabel = zh['close'] || '关闭'
      const drawerEl = container.querySelector('.omnimux-post-creation-drawer')
      const drawerCloseBtn = drawerEl?.querySelector(`[aria-label="${closeLabel}"]`)
      assert.ok(drawerCloseBtn)
      await React.act(async () => {
        drawerCloseBtn.focus()
        drawerCloseBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const previewDialog = container.querySelector('dialog.omnimux-inspiration-preview-layer')
      assert.ok(previewDialog, 'expected PreviewModalLayer <dialog>')
      const alertDialog = previewDialog.querySelector('[role="alertdialog"]')
      assert.ok(alertDialog, 'unsaved draft confirmation must portal inside the active <dialog> top layer')
      const keepEditingBtn = [...alertDialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['post.draftKeepEditing'])
      const discardBtnCheck = [...alertDialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['post.draftDiscard'])
      assert.ok(keepEditingBtn && discardBtnCheck && previewDialog.contains(discardBtnCheck), 'Discard & Keep Editing must sit inside active <dialog>')
      assert.equal(dom.window.document.activeElement === keepEditingBtn, true, 'initial focus must land on Keep Editing button')

      await React.act(async () => {
        keepEditingBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      })
      assert.equal(dom.window.document.activeElement === discardBtnCheck, true, 'Tab must advance focus inside alertdialog')
      await React.act(async () => {
        discardBtnCheck.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
      })
      assert.equal(dom.window.document.activeElement === keepEditingBtn, true, 'Tab from Discard must wrap inside alertdialog rather than escaping to PreviewModalLayer')
      await React.act(async () => {
        keepEditingBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
      })
      assert.equal(dom.window.document.activeElement === discardBtnCheck, true, 'Shift+Tab from Keep Editing must wrap back to Discard')

      await React.act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(
        previewDialog.querySelector('[role="alertdialog"]'),
        null,
        'Escape dismisses alertdialog without closing drawer',
      )
      assert.equal(
        drawerEl.contains(dom.window.document.activeElement),
        true,
        'Escape dismissing confirmation must return focus inside the open drawer instead of document.body',
      )
      assert.equal(container.querySelector('.omnimux-post-creation-drawer textarea')?.value, '未保存的临时要求')

      // Focus outside .omnimux-post-creation-drawer (on openDrawerBtn behind open drawer) + Escape -> dismissing confirmation must confine focus inside drawerEl
      await React.act(async () => {
        openDrawerBtn.focus()
        assert.equal(dom.window.document.activeElement === openDrawerBtn, true)
        dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.ok(previewDialog.querySelector('[role="alertdialog"]'), 'Escape must open discard confirmation even when focus is outside drawer')
      await React.act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(previewDialog.querySelector('[role="alertdialog"]'), null)
      assert.equal(
        drawerEl.contains(dom.window.document.activeElement),
        true,
        'dismissing confirmation must confine focus inside open drawer when prior focus was outside drawer',
      )
      assert.equal(dom.window.document.activeElement !== openDrawerBtn, true)

      // Now close again -> alertdialog opens inside <dialog> -> click Discard
      await React.act(async () => {
        container.querySelector(`.omnimux-post-creation-drawer [aria-label="${closeLabel}"]`)?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const discardBtn = [...previewDialog.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === zh['post.draftDiscard'])
      assert.ok(discardBtn, 'Discard button must appear inside <dialog> again')
      await React.act(async () => {
        discardBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer'), null)
      const reopenBtn = container.querySelector('.omnimux-inspiration-modal-replicate')
      assert.ok(reopenBtn && !reopenBtn.disabled)
      assert.equal(
        dom.window.document.activeElement === reopenBtn,
        true,
        'confirming Discard must return focus to the drawer trigger button instead of document.body',
      )

      // Reopen drawer: discarded edits must be gone, clean updated baseline restored, and closing immediately requires no confirmation
      await React.act(async () => {
        reopenBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const reopenedAreas = container.querySelectorAll('.omnimux-post-creation-drawer textarea')
      assert.equal(reopenedAreas[0]?.value, '已保存要求')
      assert.ok(reopenedAreas[1]?.value?.includes('- 视频 1'))
      await React.act(async () => {
        container.querySelector(`.omnimux-post-creation-drawer [aria-label="${closeLabel}"]`)?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer'), null, 'clean reopened drawer closes directly without warning')

      // Stale manual draft: clicking "keepDraft" confirms new references and marks draft dirty so closing prompts ConfirmModal -> Discard restores stale baseline
      const staleManualItem = {
        ...item,
        id: 'post_manual_stale_1',
        source_url: 'https://www.tiktok.com/@alice/video/2',
        creation_draft: {
          references: [{ kind: 'body' }],
          purpose: 'idea',
          intent: '已保存要求',
          text: '手工编写的草稿正文',
          clips: [],
          manual: true,
          basis: 'outdated-basis-hash',
        },
      }
      await React.act(async () => {
        root.render(renderInPreview(staleManualItem))
        await new Promise((r) => setTimeout(r, 30))
      })
      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const keepDraftBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['post.keepDraft'])
      assert.ok(keepDraftBtn, 'stale manual draft must expose keepDraft confirmation action')
      await React.act(async () => {
        keepDraftBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(
        [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['post.keepDraft']),
        undefined,
        'confirming keepDraft clears stale warning',
      )
      await React.act(async () => {
        container.querySelector(`.omnimux-post-creation-drawer [aria-label="${closeLabel}"]`)?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const discardAfterKeep = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['post.draftDiscard'])
      assert.ok(discardAfterKeep, 'closing after keepDraft must prompt ConfirmModal Discard')
      await React.act(async () => {
        discardAfterKeep.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer'), null)
      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.ok(
        [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['post.keepDraft']),
        'Discarding after keepDraft restores the prior saved stale draft baseline',
      )

      await React.act(async () => { root.unmount() })
    } finally {
      if (origGetClientRectsDesc) {
        Object.defineProperty(dom.window.HTMLElement.prototype, 'getClientRects', origGetClientRectsDesc)
      } else {
        delete dom.window.HTMLElement.prototype.getClientRects
      }
      delete globalThis.__dshShimPortal
      Object.assign(globalThis, prevGlobals)
    }
  })

  it('backfills empty video clip end_seconds once delayed loadedmetadata arrives without overwriting manual edits', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      HTMLInputElement: globalThis.HTMLInputElement,
      Event: globalThis.Event,
    }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.HTMLInputElement = dom.window.HTMLInputElement
    globalThis.Event = dom.window.Event
    globalThis.__dshShimPortal = nodeRequire('react-dom').createPortal

    try {
      const apiWithVideo = FULL_API_STUB.replace(
        "export function pickVideoSrc() { return '' }",
        "export function pickVideoSrc(row) { return row?.media_urls?.[0] || '' }",
      )
      const { InspirationPostDetail } = await bundleClient('InspirationPostDetail.jsx', {
        './api.js': apiWithVideo,
      })

      const container = dom.window.document.getElementById('root')
      const root = createRoot(container)
      const t = (k) => zh[k] || k
      const item = {
        id: 'post_delayed_meta_1',
        is_local: false,
        platform: 'tiktok',
        title: '延迟视频时长回填测试',
        content: '测试视频素材选择早于元数据加载',
        source_url: 'https://www.tiktok.com/@alice/video/99',
        creator: { name: 'Alice', handle: 'alice' },
        media_items: [{ type: 'video', url: 'https://cdn.example.com/clip.mp4' }],
      }

      // For available finite clip durations, selecting the source sets a valid full-length range rounded down only as needed.
      for (const [duration, expectedEnd] of [[0.003, '0.003'], [0.08, '0.08'], [2.125, '2.12'], [18.47, '18.47']]) {
        const measuredItem = {
          ...item,
          id: `post_duration_${duration}`,
          media_items: [{ type: 'video', url: 'https://cdn.example.com/measured.mp4', duration }],
        }
        await React.act(async () => root.render(React.createElement(InspirationPostDetail, { key: measuredItem.id, item: measuredItem, t })))
        const reference = [...container.querySelectorAll('.omnimux-post-media button')].find(
          button => button.textContent?.includes(zh['post.selectReference']),
        )
        assert.ok(reference)
        await React.act(async () => reference.click())
        await React.act(async () => container.querySelector('.omnimux-inspiration-modal-replicate')?.click())
        const inputs = [...container.querySelectorAll('.omnimux-post-clip input[type="number"]')]
        assert.deepEqual(inputs.map(input => input.value), ['0', expectedEnd], `full clip defaults for duration ${duration}`)
      }

      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(InspirationPostDetail, { item, t })))
        await new Promise((r) => setTimeout(r, 30))
      })

      const videoEl = container.querySelector('video.omnimux-inspiration-player-frame')
      assert.ok(videoEl, 'expected video player element')
      const selectRefBtn = [...container.querySelectorAll('.omnimux-post-media button')].find(
        (b) => b.textContent?.includes(zh['post.selectReference']),
      )
      assert.ok(selectRefBtn, 'expected video reference toggle button')

      // 1. Toggle video reference BEFORE loadedmetadata -> start=0, end=''
      await React.act(async () => {
        selectRefBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const clipInputsBefore = container.querySelectorAll('.omnimux-post-clip input[type="number"]')
      assert.equal(clipInputsBefore.length, 2)
      assert.equal(clipInputsBefore[0].value, '0')
      assert.equal(clipInputsBefore[1].value, '')

      // 2. Fire loadedmetadata with duration=18.47 -> auto-backfills end_seconds to '18.47'
      Object.defineProperty(videoEl, 'videoWidth', { configurable: true, value: 1080 })
      Object.defineProperty(videoEl, 'videoHeight', { configurable: true, value: 1920 })
      Object.defineProperty(videoEl, 'duration', { configurable: true, value: 18.47 })
      await React.act(async () => {
        videoEl.dispatchEvent(new dom.window.Event('loadedmetadata', { bubbles: false }))
        await new Promise((r) => setTimeout(r, 20))
      })
      const clipInputsAfterMeta = container.querySelectorAll('.omnimux-post-clip input[type="number"]')
      assert.equal(clipInputsAfterMeta[0].value, '0')
      assert.equal(clipInputsAfterMeta[1].value, '18.47', 'delayed loadedmetadata must backfill full two-decimal clip end_seconds')

      // 3. User edits end_seconds manually -> subsequent metadata event must preserve manual value
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(clipInputsAfterMeta[1], '9')
        clipInputsAfterMeta[1].dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      Object.defineProperty(videoEl, 'duration', { configurable: true, value: 25.9 })
      await React.act(async () => {
        videoEl.dispatchEvent(new dom.window.Event('loadedmetadata', { bubbles: false }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(
        container.querySelectorAll('.omnimux-post-clip input[type="number"]')[1]?.value,
        '9',
        'loadedmetadata must never overwrite user-entered end_seconds',
      )

      // 4. Short video (<0.1s, e.g. 0.08s) receives valid non-zero clip default '0.08'
      const shortItem = {
        ...item,
        id: 'post_short_video_1',
        source_url: 'https://www.tiktok.com/@alice/video/100',
        media_items: [{ type: 'video', url: 'https://cdn.example.com/short.mp4', duration: 0.08 }],
      }
      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(InspirationPostDetail, { item: shortItem, t })))
        await new Promise((r) => setTimeout(r, 30))
      })
      const shortRefBtn = [...container.querySelectorAll('.omnimux-post-media button')].find(
        (b) => b.textContent?.includes(zh['post.selectReference']),
      )
      await React.act(async () => {
        shortRefBtn?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const shortInputs = container.querySelectorAll('.omnimux-post-clip input[type="number"]')
      assert.equal(shortInputs[0].value, '0')
      assert.equal(shortInputs[1].value, '0.08', 'sub-0.1s short videos must keep non-zero clip end default')

      // 5. Provisional duration (19s) is replaced once delayed loadedmetadata reports actual shorter duration (18.47s),
      // leaving the clip valid/enabled, while any subsequent manual edit is preserved across metadata events.
      const provisionalItem = {
        ...item,
        id: 'post_provisional_meta_1',
        source_url: 'https://www.tiktok.com/@alice/video/101',
        media_items: [{ type: 'video', url: 'https://cdn.example.com/provisional.mp4', duration: 19 }],
      }
      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(InspirationPostDetail, { item: provisionalItem, t })))
        await new Promise((r) => setTimeout(r, 30))
      })
      const provisionalVideoEl = container.querySelector('video.omnimux-inspiration-player-frame')
      assert.ok(provisionalVideoEl, 'expected video element for provisional duration case')
      const provisionalRefBtn = [...container.querySelectorAll('.omnimux-post-media button')].find(
        (b) => b.textContent?.includes(zh['post.selectReference']),
      )
      await React.act(async () => {
        provisionalRefBtn?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelectorAll('.omnimux-post-clip input[type="number"]')[1]?.value, '19')

      Object.defineProperty(provisionalVideoEl, 'videoWidth', { configurable: true, value: 1080 })
      Object.defineProperty(provisionalVideoEl, 'videoHeight', { configurable: true, value: 1920 })
      Object.defineProperty(provisionalVideoEl, 'duration', { configurable: true, value: 18.47 })
      await React.act(async () => {
        provisionalVideoEl.dispatchEvent(new dom.window.Event('loadedmetadata', { bubbles: false }))
        await new Promise((r) => setTimeout(r, 20))
      })
      const replacedInputs = container.querySelectorAll('.omnimux-post-clip input[type="number"]')
      assert.equal(replacedInputs[1]?.value, '18.47', 'delayed metadata must replace untouched provisional duration')
      const previewClipBtn = container.querySelector('.omnimux-post-clip button')
      assert.ok(previewClipBtn)
      assert.equal(previewClipBtn.disabled, false, 'replaced clip end must stay valid so previewClip remains enabled')

      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(replacedInputs[1], '10')
        replacedInputs[1].dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      Object.defineProperty(provisionalVideoEl, 'duration', { configurable: true, value: 15.2 })
      await React.act(async () => {
        provisionalVideoEl.dispatchEvent(new dom.window.Event('loadedmetadata', { bubbles: false }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(
        container.querySelectorAll('.omnimux-post-clip input[type="number"]')[1]?.value,
        '10',
        'manual edit after provisional replacement must be preserved across later metadata events',
      )

      // 6. Clean [draft, draftDirty] baseline sync keeps clean metadata backfill on Discard after later dirty edits
      const baselineSyncItem = {
        ...item,
        id: 'post_baseline_sync_1',
        source_url: 'https://www.tiktok.com/@alice/video/102',
        media_items: [{ type: 'video', url: 'https://cdn.example.com/baseline.mp4' }],
        creation_draft: {
          references: [{ kind: 'media', media_index: 0 }],
          purpose: 'idea',
          intent: '初始要求',
          clips: [{ media_index: 0, start_seconds: '0', end_seconds: '' }],
          manual: false,
        },
      }
      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(InspirationPostDetail, { item: baselineSyncItem, t })))
        await new Promise((r) => setTimeout(r, 30))
      })
      const baseVideoEl = container.querySelector('video.omnimux-inspiration-player-frame')
      assert.ok(baseVideoEl)
      Object.defineProperty(baseVideoEl, 'videoWidth', { configurable: true, value: 1080 })
      Object.defineProperty(baseVideoEl, 'videoHeight', { configurable: true, value: 1920 })
      Object.defineProperty(baseVideoEl, 'duration', { configurable: true, value: 18.47 })
      await React.act(async () => {
        baseVideoEl.dispatchEvent(new dom.window.Event('loadedmetadata', { bubbles: false }))
        await new Promise((r) => setTimeout(r, 20))
      })
      // Open drawer, edit intent (dirty), close -> Discard -> reopen must retain 18.47 & '初始要求'
      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const baseIntentArea = container.querySelector('.omnimux-post-creation-drawer textarea')
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set
        setter.call(baseIntentArea, '临时修改')
        baseIntentArea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      const baseCloseLabel = zh['close'] || '关闭'
      await React.act(async () => {
        container.querySelector(`.omnimux-post-creation-drawer [aria-label="${baseCloseLabel}"]`)?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const baseDiscardBtn = [...dom.window.document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === zh['post.draftDiscard'])
      assert.ok(baseDiscardBtn)
      await React.act(async () => {
        baseDiscardBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer textarea')?.value, '初始要求')
      assert.equal(
        container.querySelectorAll('.omnimux-post-clip input[type="number"]')[1]?.value,
        '18.47',
        'committed [draft, draftDirty] baseline sync must preserve clean metadata backfill across Discard',
      )

      // 7. Dirty edit BEFORE loadedmetadata -> Discard -> reopen must retain late 18.47 backfill while reverting dirty intent
      const lateMetaAfterDirtyItem = {
        ...baselineSyncItem,
        id: 'post_late_meta_after_dirty_1',
        source_url: 'https://www.tiktok.com/@alice/video/103',
        media_items: [{ type: 'video', url: 'https://cdn.example.com/late-after-dirty.mp4' }],
      }
      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(InspirationPostDetail, { item: lateMetaAfterDirtyItem, t })))
        await new Promise((r) => setTimeout(r, 30))
      })
      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const dirtyFirstIntent = container.querySelector('.omnimux-post-creation-drawer textarea')
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set
        setter.call(dirtyFirstIntent, '先编辑再来元数据')
        dirtyFirstIntent.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      const lateVideoEl = container.querySelector('video.omnimux-inspiration-player-frame')
      Object.defineProperty(lateVideoEl, 'videoWidth', { configurable: true, value: 1080 })
      Object.defineProperty(lateVideoEl, 'videoHeight', { configurable: true, value: 1920 })
      Object.defineProperty(lateVideoEl, 'duration', { configurable: true, value: 18.47 })
      await React.act(async () => {
        lateVideoEl.dispatchEvent(new dom.window.Event('loadedmetadata', { bubbles: false }))
        await new Promise((r) => setTimeout(r, 20))
      })
      await React.act(async () => {
        container.querySelector(`.omnimux-post-creation-drawer [aria-label="${baseCloseLabel}"]`)?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const lateDiscardBtn = [...dom.window.document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === zh['post.draftDiscard'])
      assert.ok(lateDiscardBtn)
      await React.act(async () => {
        lateDiscardBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer textarea')?.value, '初始要求')
      assert.equal(
        container.querySelectorAll('.omnimux-post-clip input[type="number"]')[1]?.value,
        '18.47',
        'late loadedmetadata arriving after a dirty edit must still populate empty clip end_seconds across Discard',
      )

      await React.act(async () => { root.unmount() })
    } finally {
      delete globalThis.__dshShimPortal
      Object.assign(globalThis, prevGlobals)
    }
  })

  it('syncs clean draft baseline via [draft, draftDirty] when in-place cloud promotion prunes missing media before dirty edit + Discard', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      getComputedStyle: globalThis.getComputedStyle,
      HTMLElement: globalThis.HTMLElement,
      HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
      HTMLInputElement: globalThis.HTMLInputElement,
      Event: globalThis.Event,
    }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.getComputedStyle = dom.window.getComputedStyle
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
    globalThis.HTMLInputElement = dom.window.HTMLInputElement
    globalThis.Event = dom.window.Event
    globalThis.__dshShimPortal = nodeRequire('react-dom').createPortal

    const cloudItem = {
      id: 'cloud_sync_104',
      is_local: false,
      platform: 'tiktok',
      title: '云端升级基线同步测试',
      content: '待翻译原帖正文',
      source_url: 'https://www.tiktok.com/@alice/video/104',
      creator: { name: 'Alice', handle: 'alice' },
      media_items: [{ type: 'video', url: 'https://cdn.example.com/promoted-gone.mp4' }],
      creation_draft: {
        references: [{ kind: 'body' }, { kind: 'media', media_index: 0 }],
        purpose: 'idea',
        intent: '初始要求',
        clips: [{ media_index: 0, start_seconds: '0', end_seconds: '5' }],
        manual: false,
      },
    }
    const promotedRow = {
      ...cloudItem,
      id: 'local_promoted_104',
      is_local: true,
      media_items: [],
    }
    const promotedWithTranslation = {
      ...promotedRow,
      translations: { body: { text: '译文内容' } },
    }
    globalThis.__uxPromoSyncStub = {
      ensureLocalInspiration: async () => promotedRow,
      translateInspiration: async () => ({ ok: true, body: { data: promotedWithTranslation } }),
      getLocalInspiration: async () => ({ ok: true, body: { data: promotedWithTranslation } }),
    }

    try {
      const promoApiStub = FULL_API_STUB
        .replace(
          'export async function ensureLocalInspiration(row) { return row }',
          'export async function ensureLocalInspiration(row) { return globalThis.__uxPromoSyncStub.ensureLocalInspiration(row) }',
        )
        .replace(
          'export async function translateInspiration() { return { ok: false, body: {} } }',
          'export async function translateInspiration(...args) { return globalThis.__uxPromoSyncStub.translateInspiration(...args) }',
        )
        .replace(
          'export async function getLocalInspiration() { return { ok: false, body: {} } }',
          'export async function getLocalInspiration(...args) { return globalThis.__uxPromoSyncStub.getLocalInspiration(...args) }',
        )

      const { InspirationPostDetail } = await bundleClient('InspirationPostDetail.jsx', {
        './api.js': promoApiStub,
      })

      function Harness() {
        const [row, setRow] = React.useState(cloudItem)
        return React.createElement(InspirationPostDetail, {
          item: row,
          t: (k) => zh[k] || k,
          onItemUpdated: setRow,
        })
      }

      const container = dom.window.document.getElementById('root')
      const root = createRoot(container)
      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(Harness)))
        await new Promise((r) => setTimeout(r, 30))
      })

      // While draft is CLEAN, click Translate -> ensureCurrent({ commit: true }) promotes post & prunes media_index: 0 ref/clip via setDraft(assessed.nextDraft) while postIdentity stays identical.
      const translateBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(zh['post.translateBody']))
      assert.ok(translateBtn, 'translate button must render')
      await React.act(async () => {
        translateBtn.click()
        await new Promise((r) => setTimeout(r, 40))
      })

      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelectorAll('.omnimux-post-draft-reference').length, 1, 'promoted draft should keep only body reference')
      assert.equal(container.querySelectorAll('.omnimux-post-clip').length, 0, 'promoted draft should prune vanished video clip')

      // Make draft DIRTY -> Close -> Discard -> reopen must retain promoted 1-reference clean baseline rather than reverting to stale pre-promotion media_index: 0 draft
      const intentArea = container.querySelector('.omnimux-post-creation-drawer textarea')
      assert.ok(intentArea)
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set
        setter.call(intentArea, '临时脏编辑')
        intentArea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
      const closeLabel = zh['close'] || '关闭'
      await React.act(async () => {
        container.querySelector(`.omnimux-post-creation-drawer [aria-label="${closeLabel}"]`)?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const discardBtn = [...dom.window.document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === zh['post.draftDiscard'])
      assert.ok(discardBtn)
      await React.act(async () => {
        discardBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer'), null)

      await React.act(async () => {
        container.querySelector('.omnimux-inspiration-modal-replicate')?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(container.querySelector('.omnimux-post-creation-drawer textarea')?.value, '初始要求')
      assert.equal(
        container.querySelectorAll('.omnimux-post-draft-reference').length,
        1,
        '[draft, draftDirty] effect must keep promoted baseline references after Discard',
      )
      assert.equal(
        container.querySelectorAll('.omnimux-post-clip').length,
        0,
        '[draft, draftDirty] effect must not resurrect pre-promotion clips on Discard',
      )

      await React.act(async () => { root.unmount() })
    } finally {
      delete globalThis.__uxPromoSyncStub
      delete globalThis.__dshShimPortal
      Object.assign(globalThis, prevGlobals)
    }
  })

  it('moves focus to an enabled control instead of disabled opener when discarding first empty-baseline draft', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      HTMLElement: globalThis.HTMLElement,
      HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
      HTMLInputElement: globalThis.HTMLInputElement,
      Event: globalThis.Event,
    }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
    globalThis.HTMLInputElement = dom.window.HTMLInputElement
    globalThis.Event = dom.window.Event
    globalThis.__dshShimPortal = nodeRequire('react-dom').createPortal

    try {
      const { InspirationPostDetail } = await bundleClient('InspirationPostDetail.jsx', {
        './api.js': FULL_API_STUB,
      })

      const container = dom.window.document.getElementById('root')
      const root = createRoot(container)
      const emptyDraftItem = {
        id: 'post_first_empty_1',
        is_local: false,
        platform: 'tiktok',
        title: '首次空草稿放弃聚焦测试',
        content: '只有正文的首个草稿测试',
        source_url: 'https://www.tiktok.com/@alice/video/105',
        creator: { name: 'Alice', handle: 'alice' },
        media_items: [],
      }

      await React.act(async () => {
        root.render(React.createElement(React.StrictMode, null, React.createElement(InspirationPostDetail, {
          item: emptyDraftItem,
          t: (k) => zh[k] || k,
        })))
        await new Promise((r) => setTimeout(r, 30))
      })

      const openerBefore = container.querySelector('.omnimux-inspiration-modal-replicate')
      assert.ok(openerBefore && openerBefore.disabled === true, 'opener starts disabled when draft has no references')

      const refToggle = [...container.querySelectorAll('.omnimux-post-actions button')].find(
        (b) => b.textContent?.includes(zh['post.selectReference']),
      )
      assert.ok(refToggle)
      await React.act(async () => {
        refToggle.click()
        await new Promise((r) => setTimeout(r, 20))
      })

      const openerEnabled = container.querySelector('.omnimux-inspiration-modal-replicate')
      assert.ok(openerEnabled && openerEnabled.disabled === false)
      await React.act(async () => {
        openerEnabled.click()
        await new Promise((r) => setTimeout(r, 20))
      })

      const intentArea = container.querySelector('.omnimux-post-creation-drawer textarea')
      assert.ok(intentArea)
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set
        setter.call(intentArea, '临时首次输入')
        intentArea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 20))
      })

      const closeLabel = zh['close'] || '关闭'
      await React.act(async () => {
        container.querySelector(`.omnimux-post-creation-drawer [aria-label="${closeLabel}"]`)?.click()
        await new Promise((r) => setTimeout(r, 20))
      })
      const discardBtn = [...dom.window.document.querySelectorAll('[role="alertdialog"] button')].find(
        (b) => b.textContent?.trim() === zh['post.draftDiscard'],
      )
      assert.ok(discardBtn)
      await React.act(async () => {
        discardBtn.click()
        await new Promise((r) => setTimeout(r, 20))
      })

      assert.equal(container.querySelector('.omnimux-post-creation-drawer'), null)
      const openerAfter = container.querySelector('.omnimux-inspiration-modal-replicate')
      assert.ok(openerAfter && openerAfter.disabled === true, 'discarding first draft disables opener again')
      const focused = dom.window.document.activeElement
      assert.equal(container.contains(focused), true, 'focus must stay inside mounted detail view')
      assert.equal(focused !== openerAfter, true, 'focus must NOT remain stranded on disabled opener')
      assert.equal(Boolean(focused && 'disabled' in focused && focused.disabled), false, 'focused element must remain enabled')

      await React.act(async () => { root.unmount() })
    } finally {
      delete globalThis.__dshShimPortal
      Object.assign(globalThis, prevGlobals)
    }
  })

  it('preserves pending and settled unmarkDone across useRivalFeed filter switches and stale pre-write reads', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const feedHolders = []
    const seenPlatforms = []
    let resolveUnmark
    let initialReload = null
    let latestReload = null
    globalThis.__uxRivalIntegStub = {
      fetchAccounts: async () => ({
        ok: true,
        body: { data: { accounts: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice', status: 'ready' }] } },
      }),
      fetchStatus: async () => ({ ok: true, body: { data: { quota: null } } }),
      fetchFeed: async (filter = {}) => {
        seenPlatforms.push(filter.platform || '')
        if (filter.platform === 'instagram') {
          return { ok: true, body: { data: { items: [], page: 1, total: 0, has_more: false } } }
        }
        return new Promise((resolve) => { feedHolders.push(resolve) })
      },
      unmark: () => new Promise((resolve) => { resolveUnmark = resolve }),
    }

    const rivalApiStub = `
      export async function fetchRivalAccounts() { return globalThis.__uxRivalIntegStub.fetchAccounts() }
      export async function fetchRivalStatus() { return globalThis.__uxRivalIntegStub.fetchStatus() }
      export async function fetchRivalFeed(filter) { return globalThis.__uxRivalIntegStub.fetchFeed(filter) }
      export async function refreshRivalAccount() { return { ok: true, body: { data: {} } } }
      export async function classifyRivalInput() { return { ok: true, body: { data: { kind: 'content' } } } }
      export async function importRivalAccount() { return { ok: true, body: { data: {} } } }
      export async function convertRivalPost() { return { ok: false } }
      export async function markRivalPostDone() { return { ok: true, body: { data: { done_at: new Date().toISOString() } } } }
      export async function unmarkRivalPostDone(...args) { return globalThis.__uxRivalIntegStub.unmark(...args) }
    `
    const panelMod = await bundleClient('RivalAccountsPanel.jsx', {
      './api.js': FULL_API_STUB,
      './rival-api.js': rivalApiStub,
      './rival-add-to-chat.js': 'export async function addRivalPostToSession() { return { ok: true } }',
      './replicate-to-chat.js': 'export async function oneClickReplicate() { return { ok: true } }',
      './rival-styles.js': 'export function injectRivalStyles() {}',
      './rival-tokens.js': 'export function injectRivalTokens() {}',
    })
    const feedMod = await bundleClient('use-rival-feed.js', {
      './api.js': FULL_API_STUB,
      './rival-api.js': rivalApiStub,
    })

    const { RivalAccountsPanel } = panelMod
    const { useRivalFeed } = feedMod
    const t = (k) => zh[k] || k
    const cardDone = {
      id: 'p_1',
      account_id: 'acc_1',
      post_id: 'p_1',
      title: '已处理视频',
      source_url: 'https://www.tiktok.com/@a/video/1',
      posted_at: new Date().toISOString(),
      done: true,
      done_at: '2026-01-01T00:00:00.000Z',
      account: { id: 'acc_1', nickname: 'Alice', platform: 'tiktok' },
    }

    function Harness({ platform }) {
      const feed = useRivalFeed({ enabled: true, platform, sort: 'latest', query: '' })
      if (!initialReload) initialReload = feed.reload
      latestReload = feed.reload
      return React.createElement(RivalAccountsPanel, { t, active: true, feed })
    }

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms))
    try {
      await React.act(async () => {
        root.render(React.createElement(Harness, { platform: '' }))
        await flush()
      })
      assert.equal(feedHolders.length, 1)
      // Settle read #1 returning done card
      await React.act(async () => {
        feedHolders[0]({ ok: true, body: { data: { items: [cardDone], page: 1, total: 1, has_more: false } } })
        await flush()
      })
      const unmarkBtn = container.querySelector('[data-act="unmarkDone"]')
      assert.ok(unmarkBtn)

      // Start a stale read #2 BEFORE clicking unmarkDone
      await React.act(async () => {
        root.render(React.createElement(Harness, { platform: 'tiktok' }))
        await flush()
      })
      assert.equal(feedHolders.length, 2)

      // Click unmarkDone while read #2 is in flight, then filter away to instagram (hiding card) & back
      await React.act(async () => {
        container.querySelector('[data-act="unmarkDone"]')?.click()
        await flush()
      })
      assert.equal(typeof resolveUnmark, 'function')
      await React.act(async () => {
        root.render(React.createElement(Harness, { platform: 'instagram' }))
        await flush()
      })
      await React.act(async () => {
        root.render(React.createElement(Harness, { platform: '' }))
        await flush()
      })
      assert.ok(feedHolders.length >= 3)

      // Resolve DELETE .../done before stale read finishes -> then resolve earlier read #2 containing stale done: true
      await React.act(async () => {
        resolveUnmark({ ok: true, body: { data: { done_at: null } } })
        await flush()
      })
      await React.act(async () => {
        // Settle the read started BEFORE the write landed (or current read #3 which already started before write finished)
        feedHolders[2]({ ok: true, body: { data: { items: [cardDone], page: 1, total: 1, has_more: false } } })
        await flush()
      })
      assert.ok(
        container.querySelector('[data-act="markDone"]'),
        'settled unmarkDone override must survive pre-write read settlement and filter round-trip',
      )
      assert.equal(container.querySelector('[data-act="unmarkDone"]'), null)

      // Stable reload reference captured on initial mount must invoke live loadRef.current (with latest platform filter).
      await React.act(async () => {
        root.render(React.createElement(Harness, { platform: 'tiktok' }))
        await flush()
      })
      assert.equal(initialReload, latestReload, 'useRivalFeed.reload must maintain stable identity across filter changes')
      seenPlatforms.length = 0
      await React.act(async () => {
        void initialReload()
        await flush()
      })
      assert.deepEqual(seenPlatforms, ['tiktok'], 'previously captured reload() must read current platform filter via loadRef.current')
    } finally {
      await React.act(async () => { root.unmount() })
      delete globalThis.__uxRivalIntegStub
    }
  })

  it('uses explicit toast tone on InspirationSection without regex misclassification on @error_studio or CTA errors', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    globalThis.__uxSectionToastStub = {
      statusKey: 'card.cta.draftProtected',
      replicateCalls: 0,
    }
    const sectionApiStub = `
      ${FULL_API_STUB.replace('export async function loadInspirationsAtomic() { return { ok: true, data: [] } }', `
        export async function loadInspirationsAtomic() {
          return {
            items: [{
              id: 'insp_1',
              title: 'Tone Check Card',
              platform: 'tiktok',
              source_url: 'https://www.tiktok.com/@a/video/1',
              tags: [],
            }],
            hasMore: false,
            phase: 'ready',
          }
        }
      `)}
      export async function patchLocalInspiration() { return { ok: false, body: { error: 'fav-failed' } } }
      export function invalidateInspirationCache() {}
      export function whenAuthReady() { return () => {} }
      export function pickImageSources() { return [] }
      export function isUsableCoverSize() { return true }
      export async function listLocalInspirations() { return [] }
    `
    const emptyComp = (name) => `export function ${name}() { return null }`
    const { InspirationSection } = await bundleClient('InspirationSection.jsx', {
      './api.js': sectionApiStub,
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
      './collection-api.js': `export async function writeCollection() { return { ok: true, body: { data: { collections: [] } } } }`,
      './use-inspiration-collections.js': `
        export function useCollectionDrag() { return {} }
        export function useInspirationCollections() {
          return {
            collections: [],
            busy: false,
            intent: null,
            error: '',
            activeCollection: null,
            selectedSource: null,
            close: () => {},
            confirm: () => {},
            back: () => {},
            rename: () => {},
            cancelSelection: () => {},
            selectSource: () => {},
            remove: () => {},
          }
        }
      `,
      './replicate-to-chat.js': `
        export async function oneClickReplicate(_row, opts) {
          globalThis.__uxSectionToastStub.replicateCalls += 1
          opts?.onStatus?.(globalThis.__uxSectionToastStub.statusKey)
          return { ok: globalThis.__uxSectionToastStub.statusKey === 'card.cta.copied' }
        }
      `,
      './card-to-chat.js': 'export async function addCardToSession() { return { ok: true } }',
      './collection-to-chat.js': 'export async function addCollectionToSession() { return { ok: true } }',
      './card-actions.js': 'export function buildCardMenuEntries() { return [] } export async function copyCardLink() { return true }',
      './InspirationCard.jsx': `
        export function InspirationCard({ descriptor, onReplicate }) {
          return <button type="button" className="test-rep-btn" onClick={() => onReplicate(descriptor?.source_row)}>Replicate</button>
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
    })

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const defaultCopy = 'Saved @error_studio prompt'
    const translated = new Map(Object.entries(zh))
    translated.set('card.cta.copied', defaultCopy)
    const t = (key) => translated.get(key) ?? key
    const flush = (ms = 35) => new Promise((r) => setTimeout(r, ms))
    try {
      await React.act(async () => {
        root.render(React.createElement(InspirationSection, { t, active: true }))
        await flush()
      })
      const repBtn = container.querySelector('.test-rep-btn')
      assert.ok(repBtn, 'InspirationCard test button rendered')

      // For emitted CTA statuses, role and icon are independent of the visible localized message.
      const toneScenarios = [
        ['card.cta.attachFull', 'alert'],
        ['card.cta.draftProtected', 'alert'],
        ['card.cta.copied', 'status'],
      ]
      for (const [dictionary, copyMessage] of [[en, defaultCopy], [zh, '已保存 @error_studio 提示词']]) {
        const labels = new Map(Object.entries(dictionary))
        translated.set('card.cta.copied', copyMessage)
        for (const [statusKey, role] of toneScenarios) {
          if (role === 'alert') translated.set(statusKey, labels.get(statusKey))
          globalThis.__uxSectionToastStub.statusKey = statusKey
          await React.act(async () => { repBtn.click() })
          const statusToast = container.querySelector('.omnimux-inspiration-toast')
          assert.equal(statusToast?.getAttribute('role'), role, statusKey)
          assert.equal(Boolean(statusToast.querySelector('[data-icon="CircleAlert"]')), role === 'alert')
        }
      }
      translated.set('card.cta.copied', defaultCopy)

      // 1. Info toast containing '@error_studio' (and card.cta.copied) must stay role="status", never error.
      globalThis.__uxSectionToastStub.statusKey = 'card.cta.copied'
      await React.act(async () => {
        repBtn.click()
        await flush()
      })
      let toastEl = container.querySelector('.omnimux-inspiration-toast')
      assert.ok(toastEl, 'CTA toast rendered')
      assert.equal(toastEl.textContent.includes('@error_studio'), true)
      assert.equal(toastEl.getAttribute('role'), 'status', 'card.cta.copied with @error_studio must render role=status')
      assert.equal(toastEl.classList.contains('is-error'), false, 'card.cta.copied must not carry .is-error')

      // 2. Real CTA failure (card.cta.draftProtected) renders role="alert" + .is-error + CircleAlert.
      globalThis.__uxSectionToastStub.statusKey = 'card.cta.draftProtected'
      await React.act(async () => {
        repBtn.click()
        await flush()
      })
      toastEl = container.querySelector('.omnimux-inspiration-toast')
      assert.ok(toastEl)
      assert.equal(toastEl.getAttribute('role'), 'alert')
      assert.equal(toastEl.classList.contains('is-error'), true)
      assert.ok(toastEl.querySelector('[data-icon="CircleAlert"]'), 'error toast must render CircleAlert icon')
    } finally {
      await React.act(async () => { root.unmount() })
      delete globalThis.__uxSectionToastStub
    }
  })

  it('reconciles late imports in real InspirationSection with live Rivals filters, account refresh, and 202 completion polling', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const origSetTimeout = globalThis.setTimeout
    const origClearTimeout = globalThis.clearTimeout
    const pollTimers = new Map()
    let nextPollTimerId = 800001
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms === IMPORT_POLL_INTERVAL_MS) {
        const id = nextPollTimerId++
        pollTimers.set(id, () => fn(...args))
        return id
      }
      return origSetTimeout(fn, ms, ...args)
    }
    globalThis.clearTimeout = (id) => {
      if (pollTimers.delete(id)) return
      return origClearTimeout(id)
    }

    let resolveLateAccount
    let resolveLatePost
    let deferLatePost = true
    let classifyKind = 'account'
    let accountFetchCount = 0
    let feedCalls = []
    let getLocalCalls = []
    let postImportCalls = 0
    let serverRowStatus = 'importing'
    globalThis.__uxFullSectionStub = {
      classify: () => Promise.resolve({ ok: true, body: { data: { kind: classifyKind } } }),
      importAccount: () => new Promise((r) => { resolveLateAccount = r }),
      fetchAccounts: () => {
        accountFetchCount += 1
        return Promise.resolve({ ok: true, body: { data: { items: [] } } })
      },
      fetchFeed: (params) => {
        feedCalls.push(params)
        return Promise.resolve({ ok: true, body: { data: { items: [], total: 0, page: 1, has_more: false } } })
      },
      importPost: () => {
        postImportCalls += 1
        if (deferLatePost) return new Promise((r) => { resolveLatePost = r })
        return Promise.resolve({ ok: true, status: 202, body: { data: { id: 'insp_active_sec', title: 'Active Section Post', tags: [] } } })
      },
      getLocal: (id) => {
        getLocalCalls.push(id)
        return Promise.resolve({
          ok: true,
          status: 200,
          body: { data: { id, title: 'Settled Late Post', import_status: serverRowStatus, tags: [] } },
        })
      },
    }
    const emptyComp = (name) => `export function ${name}() { return null }`
    const { InspirationSection } = await bundleClient('InspirationSection.jsx', {
      './api.js': `
        ${FULL_API_STUB
          .replace('export async function importLocalInspiration() { return { ok: true, body: { data: {} } } }', 'export async function importLocalInspiration(...args) { return globalThis.__uxFullSectionStub.importPost(...args) }')
          .replace('export async function getLocalInspiration() { return { ok: false, body: {} } }', 'export async function getLocalInspiration(...args) { return globalThis.__uxFullSectionStub.getLocal(...args) }')}
        export async function patchLocalInspiration() { return { ok: true, body: {} } }
        export function invalidateInspirationCache() {}
        export function whenAuthReady() { return () => {} }
        export function pickImageSources() { return [] }
        export function isUsableCoverSize() { return true }
        export async function listLocalInspirations() { return [] }
      `,
      './rival-api.js': `
        export async function classifyRivalInput(...args) { return globalThis.__uxFullSectionStub.classify(...args) }
        export async function importRivalAccount(...args) { return globalThis.__uxFullSectionStub.importAccount(...args) }
        export async function fetchRivalAccounts(...args) { return globalThis.__uxFullSectionStub.fetchAccounts(...args) }
        export async function fetchRivalStatus() { return { ok: true, body: { data: { quota: null } } } }
        export async function fetchRivalFeed(...args) { return globalThis.__uxFullSectionStub.fetchFeed(...args) }
        export async function refreshRivalAccount() { return { ok: true, body: { data: {} } } }
        export async function removeRivalAccount() { return { ok: true } }
        export async function requestRivalPluginRefresh() { return { ok: false } }
        export async function convertRivalPost() { return { ok: false } }
        export async function markRivalPostDone() { return { ok: true, body: { data: {} } } }
        export async function unmarkRivalPostDone() { return { ok: true, body: { data: { done_at: null } } } }
      `,
      './collection-api.js': `export async function writeCollection() { return { ok: true, body: { data: { collections: [] } } } }`,
      './use-inspiration-collections.js': `
        export function useCollectionDrag() { return {} }
        export function useInspirationCollections() {
          return {
            collections: [],
            busy: false,
            intent: null,
            error: '',
            activeCollection: null,
            selectedSource: null,
            close: () => {},
            confirm: () => {},
            back: () => {},
            rename: () => {},
            cancelSelection: () => {},
            selectSource: () => {},
            remove: () => {},
          }
        }
      `,
      './replicate-to-chat.js': 'export async function oneClickReplicate() { return { ok: true } }',
      './rival-add-to-chat.js': 'export async function addRivalPostToSession() { return { ok: true } }',
      './rival-styles.js': 'export function injectRivalStyles() {}',
      './rival-tokens.js': 'export function injectRivalTokens() {}',
      './card-to-chat.js': 'export async function addCardToSession() { return { ok: true } }',
      './collection-to-chat.js': 'export async function addCollectionToSession() { return { ok: true } }',
      './card-actions.js': 'export function buildCardMenuEntries() { return [] } export async function copyCardLink() { return true }',
      './InspirationCard.jsx': emptyComp('InspirationCard'),
      './InspirationImportModal.jsx': emptyComp('InspirationImportModal'),
      './InspirationPreviewModal.jsx': emptyComp('InspirationPreviewModal'),
      './InspirationDetailSidebar.jsx': emptyComp('InspirationDetailSidebar'),
      './InspirationContextMenu.jsx': emptyComp('InspirationContextMenu'),
      './InspirationCollectionDialog.jsx': emptyComp('InspirationCollectionDialog'),
      './InspirationCollectionMenu.jsx': emptyComp('InspirationCollectionMenu'),
      './InspirationCollectionCard.jsx': `export function toCollectionCardRow(c) { return c } ${emptyComp('InspirationCollectionCard')}`,
      './CollectionHeader.jsx': emptyComp('CollectionHeader'),
      './InspirationListView.jsx': emptyComp('InspirationListView'),
      './RivalAccountColumn.jsx': emptyComp('RivalAccountColumn'),
      './RivalPoolStatusBar.jsx': emptyComp('RivalRefreshButton'),
      './styles.js': 'export function injectInspirationStyles() {}',
      './collection-styles.js': 'export function injectCollectionStyles() {}',
      './open-url.js': 'export function openExternalUrl() { return true } export function isSafeExternalUrl() { return true }',
    })

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const t = (k) => zh[k] || k
    const flush = (ms = 30) => new Promise((r) => origSetTimeout(r, ms))
    const setReactInput = async (input, value, waitMs = 30) => {
      await React.act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value)
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await flush(waitMs)
      })
    }

    try {
      await React.act(async () => {
        root.render(React.createElement(InspirationSection, { t, active: true }))
        await flush()
      })

      // Scenario 2B: Start inline account import on 'public', close dialog, switch to 'rivals',
      // reopen inline dialog, then resolve late account import -> must refresh accounts on 'rivals'.
      const topAddBtn = [...container.querySelectorAll('.omnimux-inspiration-action-row button')].find((b) => b.textContent?.includes(zh['add.btn']))
      assert.ok(topAddBtn, 'top-level inline import button must exist on public tab')
      await React.act(async () => {
        topAddBtn.click()
        await flush()
      })
      const inlineUrl = container.querySelector('[role="dialog"] input[type="url"]')
      assert.ok(inlineUrl)
      await setReactInput(inlineUrl, 'https://www.tiktok.com/@newacc', 360)
      const inlineSubmit = [...container.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === zh['add.submit'])
      await React.act(async () => {
        inlineSubmit?.click()
        await flush()
      })
      assert.equal(typeof resolveLateAccount, 'function')

      const inlineCancel = container.querySelector(`[role="dialog"] button[aria-label="${zh['close']}"]`)
      assert.ok(inlineCancel)
      await React.act(async () => {
        inlineCancel.click()
        await flush()
      })
      const rivalsTabBtn = container.querySelector('button[data-tab="rivals"]')
      assert.ok(rivalsTabBtn)
      await React.act(async () => {
        rivalsTabBtn.click()
        await flush()
      })
      assert.equal(rivalsTabBtn.getAttribute('aria-pressed'), 'true')
      const fetchesBeforeLateAccount = accountFetchCount
      await React.act(async () => {
        topAddBtn.click()
        await flush()
      })
      await React.act(async () => {
        resolveLateAccount({ ok: true, body: { data: { id: 'acc_new', handle: 'newacc', platform: 'tiktok' } } })
        await flush()
      })
      assert.ok(accountFetchCount > fetchesBeforeLateAccount, 'late inline account import resolving after switch to Rivals must reload rival accounts')
      assert.ok(container.querySelector('[role="dialog"] input[type="url"]'), 'reopened inline dialog must remain open on late completion')
      const closeInlineAgain = container.querySelector(`[role="dialog"] button[aria-label="${zh['close']}"]`)
      await React.act(async () => {
        closeInlineAgain?.click()
        await flush()
      })

      // Scenario 2A + 1: On Rivals tab with search q='old', start post import (202 importing),
      // close dialog, change search q='new', reopen dialog, resolve late post import:
      // - reloadRivalFeed must query q='new' (never stale 'old')
      // - tab must remain 'rivals' and reopened RivalImportDialog stay open
      // - 202 importing row must stay tracked in createImportPoller and poll getLocalInspiration!
      classifyKind = 'content'
      const searchInput = container.querySelector(`input[type="search"][aria-label="${zh['rivalAccounts.import.searchPlaceholder']}"]`)
      assert.ok(searchInput, 'rivals search input must exist')
      await setReactInput(searchInput, 'old', 30)

      const openRivalImport = async () => {
        const trigger = [...container.querySelectorAll('.omnimux-rival-content button')].find((b) => b.textContent?.includes(zh['rivalAccounts.import.btn']))
        assert.ok(trigger, 'RivalAccountsPanel inside InspirationSection must expose import button')
        await React.act(async () => {
          trigger.click()
          await flush()
        })
      }
      await openRivalImport()
      const urlInput = container.querySelector('[role="dialog"] input[type="url"]')
      await setReactInput(urlInput, 'https://www.tiktok.com/@sec/video/1', 30)
      const submitBtn = [...container.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === zh['rivalAccounts.import.submit'])
      await React.act(async () => {
        submitBtn?.click()
        await flush()
      })
      assert.equal(postImportCalls, 1)

      const closeBtn = container.querySelector(`[role="dialog"] button[aria-label="${zh['close']}"]`)
      assert.ok(closeBtn)
      await React.act(async () => {
        closeBtn.click()
        await flush()
      })
      await setReactInput(searchInput, 'new', 30)
      await openRivalImport()
      assert.ok(container.querySelector('[role="dialog"] input[type="url"]'))

      feedCalls = []
      await React.act(async () => {
        resolveLatePost({
          ok: true,
          status: 202,
          body: { data: { id: 'insp_late_sec', title: 'Late Section Post', import_status: 'importing', tags: [] } },
        })
        await flush()
      })
      assert.equal(container.querySelector('button[data-tab="rivals"]')?.getAttribute('aria-pressed'), 'true', 'real InspirationSection must stay on rivals tab during late background import')
      assert.ok(container.querySelector('[role="dialog"] input[type="url"]'), 'real InspirationSection must keep reopened RivalImportDialog open')
      assert.equal(feedCalls.some((p) => p?.q === 'new'), true, 'late reconciliation reloadRivalFeed must use current live search q=new')
      assert.equal(feedCalls.some((p) => p?.q === 'old'), false, 'late reconciliation reloadRivalFeed must never reload stale search q=old')

      // Force `[items, landedItem, tab]` sync effect to run across non-local tabs while 202 importing row is tracked:
      // switching rivals -> public -> rivals invokes watch.pollerRef.current.sync(withLandedItem(...)), which must retain background 202 jobs!
      const publicTabBtn = container.querySelector('button[data-tab="public"]')
      assert.ok(publicTabBtn)
      await React.act(async () => {
        publicTabBtn.click()
        await flush()
      })
      await React.act(async () => {
        rivalsTabBtn.click()
        await flush()
      })

      // Trigger poll interval: 202 importing row MUST still be tracked in poller!
      assert.ok(pollTimers.size >= 1, 'late 202 importing row must remain in poller after non-local tab sync')
      serverRowStatus = 'ready'
      const pollCallbacks = [...pollTimers.values()]
      pollTimers.clear()
      await React.act(async () => {
        for (const cb of pollCallbacks) cb()
        await flush()
      })
      assert.deepEqual(getLocalCalls, ['insp_late_sec'], 'poller must poll getLocalInspiration for background-imported 202 row until settled')
      assert.equal(pollTimers.size, 0, 'poller stops cleanly once background-imported row settles to ready')

      // Active-session post import in real InspirationSection moves to 'local' and unmounts Rivals panel.
      deferLatePost = false
      await openRivalImport()
      const urlInput2 = container.querySelector('[role="dialog"] input[type="url"]')
      await setReactInput(urlInput2, 'https://www.tiktok.com/@sec/video/2', 30)
      const submitBtn2 = [...container.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === zh['rivalAccounts.import.submit'])
      await React.act(async () => {
        submitBtn2?.click()
        await flush()
      })
      assert.equal(container.querySelector('button[data-tab="local"]')?.getAttribute('aria-pressed'), 'true', 'active post import in real InspirationSection must navigate to local')
      assert.equal(container.querySelector('.omnimux-rival-content'), null, 'RivalAccountsPanel unmounts after active navigation to local')
    } finally {
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      await React.act(async () => { root.unmount() })
      delete globalThis.__uxFullSectionStub
    }
  })

  it('moves keyboard focus onto browser update when refresh quota is 0 in RivalAccountColumn', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const { RivalAccountColumn } = await bundleClient('RivalAccountColumn.jsx', {
      './open-url.js': 'export function openExternalUrl() { return true } export function isSafeExternalUrl() { return true }',
    })
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const t = (k) => zh[k] || k
    const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms))
    try {
      // For every admitted account menu, disabled cloud refresh hands focus to browser update and no variant focuses Remove.
      for (const [platform, quotaLeft, refreshBusy, expectedLabel] of [
        ['tiktok', 0, false, zh['rivalAccounts.column.pluginRefresh']],
        ['tiktok', 2, true, zh['rivalAccounts.column.pluginRefresh']],
        ['tiktok', 2, false, zh['rivalAccounts.column.refresh']],
        ['xiaohongshu', 2, false, zh['rivalAccounts.column.pluginRefresh']],
      ]) {
        await React.act(async () => {
          root.render(React.createElement(RivalAccountColumn, {
            key: `${platform}:${quotaLeft}:${refreshBusy}`,
            t, active: true,
            accounts: [{ id: 'acc_q', platform, handle: 'fixture', nickname: 'Fixture', status: 'active' }],
            selection: { mode: 'all', ids: [] }, quotaLeft, refreshBusy,
          }))
        })
        const opener = container.querySelector(`button[aria-label="${zh['rivalAccounts.column.more']}"]`)
        assert.ok(opener)
        await React.act(async () => {
          opener.focus()
          opener.click()
        })
        const active = dom.window.document.activeElement
        assert.equal(active?.getAttribute('role'), 'menuitem')
        assert.equal(active?.textContent.trim(), expectedLabel, `focus for ${platform} quota=${quotaLeft} busy=${refreshBusy}`)
        assert.equal(active?.disabled, false)
        assert.equal(active?.classList.contains('is-danger'), false)
      }

      await React.act(async () => {
        root.render(React.createElement(RivalAccountColumn, {
          t,
          active: true,
          accounts: [{ id: 'acc_q', platform: 'tiktok', handle: 'quota0', nickname: 'Quota Zero', status: 'active' }],
          selection: { mode: 'all', ids: [] },
          quotaLeft: 0,
          refreshBusy: false,
        }))
        await flush()
      })
      const moreBtn = container.querySelector(`button[aria-label="${zh['rivalAccounts.column.more']}"]`)
      assert.ok(moreBtn, 'more menu opener must exist')
      await React.act(async () => {
        moreBtn.focus()
        moreBtn.click()
        await flush()
      })
      const menu = container.querySelector('.omnimux-rival-menu[role="menu"]')
      assert.ok(menu, 'menu must open')
      const items = [...menu.querySelectorAll('[role="menuitem"]')]
      const refreshBtn = items.find((b) => b.textContent?.trim() === zh['rivalAccounts.column.refresh'])
      const pluginBtn = items.find((b) => b.textContent?.trim() === zh['rivalAccounts.column.pluginRefresh'])
      const removeBtn = items.find((b) => b.classList.contains('is-danger'))
      assert.equal(refreshBtn?.disabled, true)
      assert.ok(pluginBtn && !pluginBtn.disabled)
      assert.ok(removeBtn)
      assert.equal(dom.window.document.activeElement, pluginBtn, 'exhausted-quota menu must move focus onto pluginRefresh rather than opener or delete')
    } finally {
      await React.act(async () => { root.unmount() })
    }
  })

  it('scopes background 202 landed pin by collectionId and keeps polling across collection open/back', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const origSetTimeout = globalThis.setTimeout
    const origClearTimeout = globalThis.clearTimeout
    const pollTimers = new Map()
    let nextTimer = 910001
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms === IMPORT_POLL_INTERVAL_MS) {
        const id = nextTimer++
        pollTimers.set(id, () => fn(...args))
        return id
      }
      return origSetTimeout(fn, ms, ...args)
    }
    globalThis.clearTimeout = (id) => {
      if (pollTimers.delete(id)) return
      return origClearTimeout(id)
    }

    const getLocalCalls = []
    let serverStatus = 'importing'
    globalThis.__uxColFeedStub = {
      loadAtomic: () => Promise.resolve({
        items: [],
        hasMore: false,
        phase: 'ready',
        collectionData: {
          collections: [
            { id: 'col_A', title: 'Collection A', item_count: 1 },
            { id: 'col_B', title: 'Collection B', item_count: 1 },
          ],
          collection_names: ['Collection A', 'Collection B'],
          collection: { id: 'col_B', title: 'Collection B', items: [] },
        },
      }),
      getLocal: (id) => {
        getLocalCalls.push(id)
        return Promise.resolve({
          ok: true,
          status: 200,
          body: { data: { id, collection_id: 'col_A', title: 'Bg Item', import_status: serverStatus, tags: [] } },
        })
      },
    }

    const { useInspirationFeed } = await bundleClient('use-inspiration-feed.js', {
      './api.js': `
        ${FULL_API_STUB
          .replace('export async function loadInspirationsAtomic() { return { ok: true, data: [] } }', 'export async function loadInspirationsAtomic() { return globalThis.__uxColFeedStub.loadAtomic() }')
          .replace('export async function getLocalInspiration() { return { ok: false, body: {} } }', 'export async function getLocalInspiration(id) { return globalThis.__uxColFeedStub.getLocal(id) }')}
        export function invalidateInspirationCache() {}
        export function whenAuthReady() { return () => {} }
        export async function listLocalInspirations() { return [] }
      `,
    })
    const { useInspirationCollections } = await bundleClient('use-inspiration-collections.js', {
      './collection-api.js': 'export async function writeCollection() { return { ok: true, body: { data: {} } } }',
    })

    let captured
    function Harness() {
      const [collectionId, setCollectionId] = React.useState('col_B')
      const feed = useInspirationFeed({ active: true, collectionId })
      const cols = useInspirationCollections({ feed, collectionId, setCollectionId, t: (k) => k, showToast: () => {} })
      captured = { feed, cols, collectionId }
      return React.createElement('div', { 'data-landed': feed.landedItem?.id || '', 'data-col': collectionId })
    }

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 25) => new Promise((r) => origSetTimeout(r, ms))
    try {
      await React.act(async () => {
        root.render(React.createElement(Harness))
        await flush()
      })

      // Late background import belonging to col_A resolves while user is viewing col_B.
      await React.act(async () => {
        captured.feed.handleImportSuccess(
          { id: 'insp_bg_colA', collection_id: 'col_A', import_status: 'importing', tags: [] },
          { background: true },
        )
        await flush()
      })
      assert.equal(captured.feed.landedItem, null, 'background import for col_A must NOT pin inside unrelated col_B')

      // Navigating into another collection and back calls dropLanded(), which must NOT clear background 202 polling.
      await React.act(async () => {
        captured.cols.open({ id: 'col_A', title: 'Collection A' })
        await flush()
      })
      await React.act(async () => {
        captured.cols.back()
        await flush()
      })
      assert.ok(pollTimers.size >= 1, '202 background job must remain in poller across collection open/back')

      serverStatus = 'ready'
      const pollFn = pollTimers.values().next().value
      pollTimers.clear()
      await React.act(async () => {
        pollFn()
        await flush()
      })
      assert.deepEqual(getLocalCalls, ['insp_bg_colA'], 'poller must still poll background 202 row after collection navigation')
    } finally {
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      await React.act(async () => { root.unmount() })
      delete globalThis.__uxColFeedStub
    }
  })

  it('preserves undone state, write lock, and failure rollback across RivalAccountsPanel unmount/remount', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    let resolveUnmark
    let unmarkCalls = 0
    globalThis.__uxRivalRemountStub = {
      unmark: () => {
        unmarkCalls += 1
        return new Promise((resolve) => { resolveUnmark = resolve })
      },
    }
    const rivalApiStub = `
      export async function fetchRivalAccounts() { return { ok: true, body: { data: { items: [{ id: 'acc_1', platform: 'tiktok', handle: 'alice' }] } } } }
      export async function fetchRivalStatus() { return { ok: true, body: { data: { quota: null } } } }
      export async function fetchRivalFeed() {
        return {
          ok: true,
          body: {
            data: {
              items: [{
                id: 'p_remount',
                account_id: 'acc_1',
                post_id: 'p_remount',
                title: '跨页撤回测试',
                source_url: 'https://www.tiktok.com/@a/video/1',
                posted_at: '2026-01-01T00:00:00.000Z',
                done_at: '2026-01-02T00:00:00.000Z',
                account: { id: 'acc_1', nickname: 'Alice', platform: 'tiktok' },
              }],
              page: 1,
              total: 1,
              has_more: false,
            },
          },
        }
      }
      export async function refreshRivalAccount() { return { ok: true, body: { data: {} } } }
      export async function classifyRivalInput() { return { ok: true, body: { data: { kind: 'content' } } } }
      export async function importRivalAccount() { return { ok: true, body: { data: {} } } }
      export async function convertRivalPost() { return { ok: false } }
      export async function markRivalPostDone() { return { ok: true, body: { data: {} } } }
      export async function unmarkRivalPostDone(...args) { return globalThis.__uxRivalRemountStub.unmark(...args) }
    `
    const { RivalAccountsPanel } = await bundleClient('RivalAccountsPanel.jsx', {
      './api.js': FULL_API_STUB,
      './rival-api.js': rivalApiStub,
      './rival-add-to-chat.js': 'export async function addRivalPostToSession() { return { ok: true } }',
      './replicate-to-chat.js': 'export async function oneClickReplicate() { return { ok: true } }',
      './rival-styles.js': 'export function injectRivalStyles() {}',
      './rival-tokens.js': 'export function injectRivalTokens() {}',
    })
    const { useRivalFeed } = await bundleClient('use-rival-feed.js', {
      './api.js': FULL_API_STUB,
      './rival-api.js': rivalApiStub,
    })

    const t = (k) => zh[k] || k
    function Shell({ showPanel }) {
      const feed = useRivalFeed({ enabled: true, platform: '', sort: 'latest', query: '' })
      return showPanel
        ? React.createElement(RivalAccountsPanel, { t, active: true, feed })
        : React.createElement('div', { 'data-other-tab': 'true' })
    }

    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const flush = (ms = 25) => new Promise((r) => setTimeout(r, ms))
    try {
      await React.act(async () => {
        root.render(React.createElement(Shell, { showPanel: true }))
        await flush()
      })
      await React.act(async () => {
        container.querySelector('[data-act="unmarkDone"]')?.click()
        await flush()
      })
      assert.equal(unmarkCalls, 1)

      // Unmount RivalAccountsPanel while DELETE is still in flight, then remount it.
      await React.act(async () => {
        root.render(React.createElement(Shell, { showPanel: false }))
        await flush()
      })
      assert.equal(container.querySelector('.omnimux-rival-root'), null)
      await React.act(async () => {
        root.render(React.createElement(Shell, { showPanel: true }))
        await flush()
      })

      const remountedMarkBtn = container.querySelector('[data-act="markDone"]')
      assert.ok(remountedMarkBtn, 'remounted panel must preserve optimistic undone state while DELETE is in flight')
      assert.equal(remountedMarkBtn.disabled, true, 'remounted panel must keep pending write lock disabled')
      assert.equal(container.querySelector('[data-act="unmarkDone"]'), null)
      await React.act(async () => { remountedMarkBtn.click() })
      assert.equal(unmarkCalls, 1)

      // Resolve DELETE as failed -> remounted panel rolls back to Done and displays error notice.
      await React.act(async () => {
        resolveUnmark({ ok: false, status: 500, body: { error: 'boom' } })
        await flush()
      })
      assert.ok(container.querySelector('[data-act="unmarkDone"]'), 'failed undo after remount must roll back to Done')
      assert.ok(container.querySelector('.omnimux-rival-notice')?.textContent?.includes(zh['rivalFeed.toast.unmarkDoneFailed']))
    } finally {
      await React.act(async () => { root.unmount() })
      delete globalThis.__uxRivalRemountStub
    }
  })
})
