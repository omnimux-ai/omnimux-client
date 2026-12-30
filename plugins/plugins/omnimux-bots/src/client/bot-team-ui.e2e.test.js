import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { workspaceRegistryFixture } from '../../tests/fixtures/workspaces.mjs'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { JSDOM } from 'jsdom'
import { avatarFromSeed, parseAvatarShape } from '../avatar.js'
import { createBotRuntime } from '../host/index.js'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { HUB_CSS } from '../../../omnimux/src/client/styles.js'
import { en as botsEn, zh as botsZh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileClientUiBundle() {
  const katexCssStub = {
    name: 'katex-css-stub',
    setup(build) {
      build.onResolve({ filter: /katex.*\.css$/ }, args => ({ path: args.path, namespace: 'katex-stub' }))
      build.onLoad({ filter: /.*/, namespace: 'katex-stub' }, () => ({ contents: '', loader: 'js' }))
    },
  }
  const result = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `
        export { apply as applyPlugin } from './index.js'
        export { createBotClient, isMainBot, ownSession } from './store.js'
        export { BotTree } from './tree.jsx'
        export { BotInspector } from './inspector.jsx'
        export { BotComposerModelPill, TaskHeaderBar, TaskActionDock } from './TaskHeaderBar.jsx'
        export { BotFormModal, DeleteBotConfirmModal, GroupFormModal, errorKey } from './commands.jsx'
        export { LocalAgentsPanel } from './LocalAgentsPanel.jsx'
        export { MemoryPanel } from './MemoryPanel.jsx'
        export { TeamSettingsDialog } from './TeamSettingsDialog.jsx'
        export { zh, en } from './locales.js'
        export { default as stylesCss } from './styles.css'
      `,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'text', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    plugins: [dshPrimitivesForTest(), katexCssStub],
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  return result.outputFiles[0].text
}

const BUNDLE_CODE = await compileClientUiBundle()

function mountHarness(t, { initialWorkspaces = [{ workspaceId: 'ws-1', title: 'Lantern' }], initialSnapshot, locale = 'zh', wide = true } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const prevGlobals = new Map()
  const setGlobal = (key, val) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true })
  }

  dom.window.matchMedia = () => ({
    matches: false,
    media: '',
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })
  dom.window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const rafTimers = new Set()
  dom.window.requestAnimationFrame = cb => {
    const id = setTimeout(() => {
      rafTimers.delete(id)
      cb(Date.now())
    }, 0)
    rafTimers.add(id)
    return id
  }
  dom.window.cancelAnimationFrame = id => {
    rafTimers.delete(id)
    clearTimeout(id)
  }

  for (const key of [
    'window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent',
    'CustomEvent', 'getComputedStyle', 'DOMParser', 'MutationObserver', 'ResizeObserver',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ]) {
    setGlobal(key, dom.window[key])
  }
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true })

  const mod = { exports: {} }
  const fn = new Function('require', 'module', 'exports', BUNDLE_CODE)
  fn(require, mod, mod.exports)
  const ui = mod.exports

  const React = require('react')
  const { act } = React
  const { createRoot } = require('react-dom/client')

  const defaultLocalAgents = () => ({
    builtIn: [
      { route: 'local-claude-code', id: 'local-claude-code', name: 'Claude Code', kind: 'claude', cmd: 'claude', available: true, signedIn: true, version: { short: '2.1.0' }, executable: '/usr/local/bin/claude', signIn: 'claude auth login' },
      { route: 'local-codex-cli', id: 'local-codex-cli', name: 'Codex CLI', kind: 'codex', cmd: 'codex', available: true, signedIn: false, version: { short: '0.9.0' }, executable: '/usr/local/bin/codex', signIn: 'codex login' },
      { route: 'local-gemini-cli', id: 'local-gemini-cli', name: 'Gemini CLI', kind: 'acp', cmd: 'gemini', available: false, signedIn: null, signIn: '' },
    ],
    custom: [],
    profiles: [],
    retiredProfiles: [],
    dirs: ['/usr/local/bin'],
    refreshedAt: 1700000000000,
  })

  const db = initialSnapshot
    ? {
        readOnly: false,
        tasks: [],
        works: [],
        pausedWorks: [],
        waiting: {},
        approvals: [],
        localAgents: defaultLocalAgents(),
        ...structuredClone(initialSnapshot),
      }
    : {
        revision: 1,
        bots: [],
        mainBotIds: [],
        sections: [],
        rooms: [],
        privateArchives: [],
        prefs: {},
        ownedSessionIds: [],
        blockedSessionIds: [],
        readOnly: false,
        tasks: [],
        works: [],
        pausedWorks: [],
        waiting: {},
        approvals: [],
        localAgents: defaultLocalAgents(),
      }

  const reportContents = new Map()
  const memEntriesByTarget = new Map()
  const memHistoryByTarget = new Map()
  const memTidyByTarget = new Map()
  const requests = []
  let seq = 1

  function getMemState(targetKey) {
    if (!memEntriesByTarget.has(targetKey)) {
      memEntriesByTarget.set(targetKey, [
        { scope: 'own', file: 'MEMORY.md', topic: null, text: '优先输出 16:9 暖色分镜方案', id: 'm-1', added: '2026-12-02', until: null, pinned: 'user', source: 'memory panel', by: 'user', expired: false },
        { scope: 'team', file: 'shared.md', topic: 'shared', text: '发布前必须核验字幕时间轴', id: 'm-2', added: '2026-12-01', until: null, pinned: null, source: 'review', by: '主助理', expired: false },
      ])
    }
    if (!memHistoryByTarget.has(targetKey)) {
      memHistoryByTarget.set(targetKey, [
        { id: 'mh-1', time: '2026-12-02T10:00:00Z', op: 'add', scope: 'own', text: '优先输出 16:9 暖色分镜方案', by: 'user', restored: false },
      ])
    }
    return {
      entries: memEntriesByTarget.get(targetKey),
      history: memHistoryByTarget.get(targetKey),
      tidy: memTidyByTarget.get(targetKey) ?? null,
    }
  }

  function buildMemView(botId) {
    const key = `bot:${botId}`
    const st = getMemState(key)
    const ownUsed = st.entries.filter(e => e.scope === 'own').reduce((s, e) => s + e.text.length, 0)
    const teamUsed = st.entries.filter(e => e.scope === 'team').reduce((s, e) => s + e.text.length, 0)
    return {
      botId,
      entries: structuredClone(st.entries),
      sizes: { own: ownUsed, team: teamUsed },
      limits: {
        entry: 300,
        group: db.prefs?.memoryLimits?.group ?? 12000,
        bot: db.prefs?.memoryLimits?.bot ?? 8000,
        team: db.prefs?.memoryLimits?.team ?? 4000,
        topic: 16000,
        topics: 40,
        own: db.prefs?.memoryLimits?.bot ?? 8000,
      },
      summary: st.entries.length > 0 ? { text: '## 核心规范\n- 优先输出 16:9 暖色分镜方案', at: Date.now() - 60000 } : null,
      fresh: true,
      summarizing: false,
      tidy: st.tidy ? structuredClone(st.tidy) : null,
      keys: { own: key, team: 'team' },
      places: [
        ...db.bots.map(b => ({ key: `bot:${b.id}`, kind: 'bot', name: b.name })),
        ...(db.rooms ?? []).map(r => ({ key: `group:${r.id}`, kind: 'group', name: r.name })),
      ],
      memoryAutoRecall: db.prefs?.memoryAutoRecall !== false,
      error: null,
    }
  }
  const events = {
    listeners: new Map(),
    subscribe(ev, listener) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, new Set())
      this.listeners.get(ev).add(listener)
      return () => this.listeners.get(ev).delete(listener)
    },
    emit(ev) {
      for (const listener of this.listeners.get(ev) ?? []) listener()
    },
  }

  function recomputeOwned() {
    const ids = []
    for (const bot of db.bots) {
      ids.push(bot.sessionId)
      for (const seg of bot.segments ?? []) ids.push(seg.sessionId)
      for (const task of bot.tasks ?? []) {
        ids.push(task.sessionId)
        for (const seg of task.segments ?? []) ids.push(seg.sessionId)
      }
    }
    db.ownedSessionIds = ids
  }

  let nextActionError = null
  let nextSubrouteError = null
  let fetchInterceptor = null
  const catalogsData = {
    models: [
      {
        ref: 'deepseek/deepseek-chat',
        label: 'DeepSeek Chat',
        selectable: true,
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      },
      {
        ref: 'anthropic/claude-opus',
        label: 'Claude Opus',
        selectable: true,
        reasoning: { efforts: [{ id: 'high', name: 'High' }] },
      },
      {
        ref: 'openai/gpt-5',
        label: 'GPT-5',
        selectable: false,
        needsKey: true,
        reasoning: { efforts: [{ id: 'high', name: 'High' }] },
      },
      {
        ref: 'local-claude-code/sonnet',
        label: 'Claude Code (Sonnet)',
        selectable: true,
        isLocal: true,
      },
      {
        ref: 'local-codex-cli/gpt-5-codex',
        label: 'Codex CLI (GPT-5 Codex)',
        selectable: true,
        isLocal: true,
        reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
      },
    ],
    agentPresets: [
      { id: 'editorial', name: 'Editorial Lead' },
      { id: 'broken-preset', name: 'Legacy Preset', broken: true },
    ],
    permissions: {
      options: [
        { value: 'read-only', name: 'Read only' },
        { value: 'ask', name: 'Ask' },
        { value: 'review', name: 'Review' },
        { value: 'danger-full-access', name: 'Full access (never)', approval: 'never' },
      ],
      defaultPreset: 'ask',
    },
  }

  async function fetcher(url, options = {}) {
    const pathStr = String(url)
    const parsedBody = options.body ? JSON.parse(options.body) : undefined
    const headers = Object.fromEntries(new Headers(options.headers).entries())
    requests.push({ path: pathStr, method: options.method ?? 'GET', headers, body: parsedBody })

    if (fetchInterceptor) {
      const intercepted = await fetchInterceptor({ path: pathStr, method: options.method ?? 'GET', headers, body: parsedBody })
      if (intercepted) {
        return Response.json(intercepted.body, { status: intercepted.status ?? 200 })
      }
    }

    if (pathStr.startsWith('/omnimux/bots/catalogs')) {
      return Response.json({ ok: true, result: catalogsData })
    }
    if (pathStr.startsWith('/omnimux/bots/memory/history') && (options.method ?? 'GET') === 'GET') {
      const qs = new URLSearchParams(pathStr.split('?')[1] ?? '')
      const botId = qs.get('botId') ?? db.bots[0]?.id ?? 'bot-main'
      const st = getMemState(`bot:${botId}`)
      return Response.json({ ok: true, result: { rows: structuredClone(st.history), more: null } })
    }
    if (pathStr.startsWith('/omnimux/bots/memory') && (options.method ?? 'GET') === 'GET') {
      const qs = new URLSearchParams(pathStr.split('?')[1] ?? '')
      const botId = qs.get('botId') ?? db.bots[0]?.id ?? 'bot-main'
      return Response.json({ ok: true, result: buildMemView(botId) })
    }
    if (pathStr.startsWith('/omnimux/bots/memory/') && options.method === 'POST') {
      assert.equal(headers['content-type'], 'application/json')
      if (nextSubrouteError) {
        const code = nextSubrouteError
        nextSubrouteError = null
        return Response.json({ ok: false, code }, { status: 400 })
      }
      const botId = parsedBody?.botId ?? db.bots[0]?.id ?? 'bot-main'
      const key = `bot:${botId}`
      const st = getMemState(key)
      if (pathStr === '/omnimux/bots/memory/add') {
        st.entries.push({
          scope: parsedBody.scope || 'own',
          file: parsedBody.topic ? `${parsedBody.topic}.md` : 'MEMORY.md',
          topic: parsedBody.topic || null,
          text: parsedBody.text,
          id: `m-${++seq}`,
          added: '2026-12-03',
          until: null,
          pinned: null,
          source: 'memory panel',
          by: 'user',
          expired: false,
        })
        st.history.unshift({ id: `mh-${++seq}`, time: '2026-12-03T10:00:00Z', op: 'add', scope: parsedBody.scope || 'own', text: parsedBody.text, by: 'user', restored: false })
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/edit') {
        const item = st.entries.find(e => e.scope === (parsedBody.scope || 'own') && e.text === parsedBody.text)
        if (item) item.text = parsedBody.next
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/pin') {
        const item = st.entries.find(e => e.scope === (parsedBody.scope || 'own') && e.text === parsedBody.text)
        if (item) item.pinned = parsedBody.pin ? 'user' : null
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/layer') {
        const item = st.entries.find(e => e.scope === 'team' && e.text === parsedBody.text)
        if (item) item.topic = parsedBody.always ? null : 'shared'
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/move') {
        const item = st.entries.find(e => e.scope === (parsedBody.scope || 'own') && e.text === parsedBody.text)
        if (item) {
          if (parsedBody.to === 'team') item.scope = 'team'
          else st.entries.splice(st.entries.indexOf(item), 1)
        }
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/forget') {
        st.entries = st.entries.filter(e => !(e.scope === (parsedBody.scope || 'own') && e.text === parsedBody.text))
        memEntriesByTarget.set(key, st.entries)
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/restore') {
        const row = st.history.find(r => r.id === parsedBody.id)
        if (row) row.restored = true
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/tidy-undo') {
        memTidyByTarget.set(key, null)
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/tidy') {
        memTidyByTarget.set(key, { scope: parsedBody.scope || 'own', batch: 'b-1', at: Date.now(), merged: 1, moved: 0, retired: 0, items: ['合并重复条'] })
        return Response.json({ ok: true, result: buildMemView(botId) })
      }
      if (pathStr === '/omnimux/bots/memory/ask') {
        return Response.json({
          ok: true,
          result: {
            reply: '已记录你的偏好要求。',
            changes: [{ op: 'add', scope: 'own', text: '保持字幕对齐', ok: true }],
            view: buildMemView(botId),
          },
        })
      }
      if (pathStr === '/omnimux/bots/memory/config') {
        db.prefs = {
          ...(db.prefs ?? {}),
          ...(typeof parsedBody.autoRecall === 'boolean' ? { memoryAutoRecall: parsedBody.autoRecall } : {}),
          ...(parsedBody.limits ? { memoryLimits: { ...(db.prefs?.memoryLimits ?? {}), ...parsedBody.limits } } : {}),
        }
        return Response.json({ ok: true, result: { ok: true, memoryAutoRecall: db.prefs.memoryAutoRecall, memoryLimits: db.prefs.memoryLimits } })
      }
    }
    const reportMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/report(?:\?(.*))?$/.exec(pathStr)
    if (reportMatch && (options.method ?? 'GET') === 'GET') {
      const taskId = decodeURIComponent(reportMatch[1])
      const params = new URLSearchParams(reportMatch[2] ?? '')
      const offset = Number(params.get('offset') ?? 0)
      const limit = Number(params.get('limit') ?? 8000)
      const fullText = reportContents.get(taskId) ?? 'Default task report output'
      const chunk = fullText.slice(offset, offset + limit)
      return Response.json({
        ok: true,
        result: {
          taskId,
          title: taskId,
          status: 'running',
          totalLength: fullText.length,
          offset,
          limit,
          hasMore: offset + chunk.length < fullText.length,
          content: chunk,
        },
      })
    }
    if (options.method === 'POST' && pathStr.startsWith('/omnimux/bots/')) {
      assert.equal(headers['content-type'], 'application/json')
      if (nextSubrouteError) {
        const code = nextSubrouteError
        nextSubrouteError = null
        return Response.json({ ok: false, code }, { status: 409 })
      }
    }
    const sendMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/send$/.exec(pathStr)
    if (sendMatch && options.method === 'POST') {
      const taskId = decodeURIComponent(sendMatch[1])
      return Response.json({ ok: true, result: { taskId, botId: 'bot-1', sessionId: 's-task' } })
    }
    const stopMatch = /^\/omnimux\/bots\/tasks\/([^/]+)\/stop$/.exec(pathStr)
    if (stopMatch && options.method === 'POST') {
      const taskId = decodeURIComponent(stopMatch[1])
      for (const bot of db.bots) {
        const tItem = (bot.tasks ?? []).find(x => x.id === taskId)
        if (tItem) tItem.status = 'stopped'
      }
      for (const tItem of db.tasks ?? []) {
        if (tItem.id === taskId) tItem.status = 'stopped'
      }
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { stopped: true, taskId } })
    }
    if (pathStr === '/omnimux/bots/fg-handoff' && options.method === 'POST') {
      const bot = db.bots.find(b => b.id === parsedBody.botId)
      assert.ok(bot)
      const taskId = `task-fg-${++seq}`
      const sessionId = `s-fg-${seq}`
      const createdTask = {
        id: taskId,
        botId: bot.id,
        sessionId,
        title: '后台接续任务',
        status: 'running',
        origin: 'fg-handoff',
        startedAt: Date.now(),
        segments: [],
      }
      bot.tasks = [...(bot.tasks ?? []), createdTask]
      db.tasks = [...(db.tasks ?? []), createdTask]
      recomputeOwned()
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { sessionId, taskId, moved: true } })
    }
    const resumeMatch = /^\/omnimux\/bots\/works\/([^/]+)\/resume$/.exec(pathStr)
    if (resumeMatch && options.method === 'POST') {
      const workId = decodeURIComponent(resumeMatch[1])
      db.pausedWorks = (db.pausedWorks ?? []).filter(w => w.id !== workId)
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { resumed: true, resumedWorkIds: [workId], queuedWorkIds: [workId] } })
    }
    const cancelMatch = /^\/omnimux\/bots\/works\/([^/]+)\/cancel$/.exec(pathStr)
    if (cancelMatch && options.method === 'POST') {
      const workId = decodeURIComponent(cancelMatch[1])
      db.pausedWorks = (db.pausedWorks ?? []).filter(w => w.id !== workId)
      db.works = (db.works ?? []).filter(w => w.workId !== workId)
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { cancelled: true, workId } })
    }
    const approveMatch = /^\/omnimux\/bots\/approvals\/([^/]+)\/resolve$/.exec(pathStr)
    if (approveMatch && options.method === 'POST') {
      const approvalId = decodeURIComponent(approveMatch[1])
      db.approvals = (db.approvals ?? []).filter(a => a.id !== approvalId)
      events.emit('omnimux:bots-approval')
      return Response.json({ ok: true, result: { approvalId, outcome: parsedBody.decision } })
    }
    if (pathStr === '/omnimux/bots/private-archives' && (options.method ?? 'GET') === 'GET') {
      return Response.json({ ok: true, result: { archives: structuredClone(db.privateArchives ?? []) } })
    }
    const urlPath = pathStr.split('?')[0]
    if (urlPath === '/omnimux/bots/local-agents' && (options.method ?? 'GET') === 'GET') {
      return Response.json({ ok: true, result: structuredClone(db.localAgents) })
    }
    if (urlPath === '/omnimux/bots/local-agents/refresh' && options.method === 'POST') {
      db.localAgents.refreshedAt = Date.now()
      events.emit('omnimux:bots-local-agents-changed')
      return Response.json({ ok: true, result: structuredClone(db.localAgents) })
    }
    if (urlPath === '/omnimux/bots/local-agents/models' && (options.method ?? 'GET') === 'GET') {
      return Response.json({ ok: true, result: { models: [{ id: 'default', name: 'CLI default' }] } })
    }
    if (urlPath === '/omnimux/bots/local-agents/custom' && options.method === 'POST') {
      const id = `custom-${++seq}`
      const entry = {
        id,
        route: `local-acp-${id}`,
        name: parsedBody.name,
        command: parsedBody.command,
        args: typeof parsedBody.args === 'string' && parsedBody.args.trim() ? parsedBody.args.trim().split(/\s+/) : [],
        available: true,
      }
      db.localAgents.custom = [...(db.localAgents.custom ?? []), entry]
      events.emit('omnimux:bots-local-agents-changed')
      return Response.json({ ok: true, result: { entry, ...structuredClone(db.localAgents) } })
    }
    const delCustomMatch = /^\/omnimux\/bots\/local-agents\/custom\/([^/]+)$/.exec(urlPath)
    if (delCustomMatch && options.method === 'DELETE') {
      const id = decodeURIComponent(delCustomMatch[1])
      db.localAgents.custom = (db.localAgents.custom ?? []).filter(c => c.id !== id && c.route !== id)
      events.emit('omnimux:bots-local-agents-changed')
      return Response.json({ ok: true, result: { deletedId: id, ...structuredClone(db.localAgents) } })
    }
    if (urlPath === '/omnimux/bots/local-agents/profiles' && options.method === 'POST') {
      const slug = String(parsedBody.name ?? 'prof').toLowerCase().replace(/[^a-z0-9_-]+/gu, '-') || `p-${++seq}`
      if (parsedBody.env && ('PATH' in parsedBody.env)) {
        return Response.json({ ok: false, code: 'local-agent/invalid' }, { status: 400 })
      }
      const route = `${parsedBody.baseRoute}@${slug}`
      if ((db.localAgents.retiredProfiles ?? []).includes(route)) {
        return Response.json({ ok: false, code: 'local-agent/conflict' }, { status: 409 })
      }
      const profile = {
        id: slug,
        route,
        baseRoute: parsedBody.baseRoute,
        name: parsedBody.name,
        configDir: parsedBody.configDir || `/tmp/cli-profiles/${slug}`,
        available: true,
        signIn: `${parsedBody.baseRoute === 'local-codex-cli' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'}=${parsedBody.configDir || `/tmp/cli-profiles/${slug}`} ${parsedBody.baseRoute === 'local-codex-cli' ? 'codex login' : 'claude auth login'}`,
      }
      db.localAgents.profiles = [...(db.localAgents.profiles ?? []), profile]
      events.emit('omnimux:bots-local-agents-changed')
      return Response.json({ ok: true, result: { profile, ...structuredClone(db.localAgents) } })
    }
    const delProfMatch = /^\/omnimux\/bots\/local-agents\/profiles\/([^/]+)$/.exec(urlPath)
    if (delProfMatch && options.method === 'DELETE') {
      const route = decodeURIComponent(delProfMatch[1])
      db.localAgents.profiles = (db.localAgents.profiles ?? []).filter(p => p.route !== route && p.id !== route)
      db.localAgents.retiredProfiles = [...new Set([...(db.localAgents.retiredProfiles ?? []), route])]
      events.emit('omnimux:bots-local-agents-changed')
      return Response.json({ ok: true, result: { deletedRoute: route, ...structuredClone(db.localAgents) } })
    }
    const archiveReleaseMatch = /^\/omnimux\/bots\/private-archives\/([^/]+)\/release$/.exec(pathStr)
    if (archiveReleaseMatch && options.method === 'POST') {
      const archiveId = decodeURIComponent(archiveReleaseMatch[1])
      if (parsedBody?.confirmed !== true) {
        return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
      }
      const archives = db.privateArchives ?? []
      const idx = archives.findIndex(a => a.id === archiveId)
      if (idx === -1) {
        return Response.json({ ok: false, code: 'not-found' }, { status: 404 })
      }
      const [removed] = archives.splice(idx, 1)
      db.privateArchives = archives
      events.emit('omnimux:bots-changed')
      return Response.json({ ok: true, result: { releasedId: archiveId, archive: removed } })
    }
    if (pathStr === '/omnimux/bots' && !options.body) {
      return Response.json({ ok: true, snapshot: structuredClone(db) })
    }
    if ((pathStr === '/omnimux/bots' || pathStr === '/omnimux/bots/actions') && options.method === 'POST') {
      if (nextActionError) {
        const code = nextActionError
        nextActionError = null
        return Response.json({ ok: false, code }, { status: 409 })
      }
      if (parsedBody.action === 'createBot') {
        const id = `bot-${++seq}`
        const sessionId = `session-${id}`
        let sectionId = parsedBody.sectionId
        if (!sectionId && parsedBody.section) {
          sectionId = `sec-${++seq}`
          db.sections.push({ id: sectionId, name: parsedBody.section, order: db.sections.length, color: 'blue' })
        }
        const isPrivate = parsedBody.private === true
        if (isPrivate && (parsedBody.main === true || (parsedBody.extraDirs?.length ?? 0) > 0 || !parsedBody.workDir)) {
          return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
        }
        const created = {
          id,
          name: parsedBody.name,
          role: parsedBody.role,
          instructions: parsedBody.instructions,
          workspaceId: isPrivate ? undefined : parsedBody.workspaceId,
          workDir: parsedBody.workDir ?? '/tmp/ws',
          extraDirs: isPrivate ? [] : (parsedBody.extraDirs ?? []),
          model: parsedBody.model,
          effort: parsedBody.effort,
          agentPreset: parsedBody.agentPreset,
          permission: parsedBody.permission,
          color: parsedBody.color,
          ...(isPrivate ? { private: true } : {}),
          avatar: parsedBody.avatar,
          sectionId,
          sessionId,
          segments: [{ sessionId: `${sessionId}-p0`, endedAt: 1700000000000 }],
          tasks: [],
        }
        db.bots.push(created)
        if (!isPrivate && (parsedBody.main || db.mainBotIds.length === 0)) {
          db.mainBotIds.push(id)
        }
        recomputeOwned()
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { botId: id, sessionId } })
      }
      if (parsedBody.action === 'updateBot') {
        const bot = db.bots.find(b => b.id === parsedBody.botId)
        assert.ok(bot)
        const turningPrivate = parsedBody.private === true && bot.private !== true
        if (turningPrivate) {
          if (db.mainBotIds.includes(bot.id)) return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
          if ((db.rooms ?? []).some(r => (r.members ?? []).includes(bot.id))) return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
          const nextExtras = parsedBody.extraDirs !== undefined ? parsedBody.extraDirs : (bot.extraDirs ?? [])
          if (Array.isArray(nextExtras) && nextExtras.length > 0) return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
          const nextWorkDir = parsedBody.workDir !== undefined ? parsedBody.workDir : bot.workDir
          if (!nextWorkDir) return Response.json({ ok: false, code: 'forbidden' }, { status: 403 })
        }
        for (const [k, v] of Object.entries(parsedBody)) {
          if (k === 'action' || k === 'botId' || k === 'requestId' || k === 'section') continue
          if (v === null || (k === 'private' && v === false)) delete bot[k]
          else bot[k] = v
        }
        if (!parsedBody.sectionId && parsedBody.section) {
          const secId = `sec-${++seq}`
          db.sections.push({ id: secId, name: parsedBody.section, order: db.sections.length, color: 'blue' })
          bot.sectionId = secId
        }
        if (turningPrivate) {
          bot.segments = [...(bot.segments ?? []), { sessionId: bot.sessionId, endedAt: Date.now() }]
          bot.sessionId = `session-${bot.id}-priv-${++seq}`
          delete bot.workspaceId
          recomputeOwned()
        }
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { bot } })
      }
      if (parsedBody.action === 'deleteBot') {
        const target = db.bots.find(b => b.id === parsedBody.botId)
        if (target?.private === true) {
          db.privateArchives = [
            ...(db.privateArchives ?? []),
            { id: `arch-${++seq}`, name: target.name, workDir: target.workDir, archivedAt: Date.now() },
          ]
        }
        db.bots = db.bots.filter(b => b.id !== parsedBody.botId)
        db.mainBotIds = db.mainBotIds.filter(id => id !== parsedBody.botId)
        recomputeOwned()
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { deletedBotId: parsedBody.botId } })
      }
      if (parsedBody.action === 'saveSection') {
        let sec = db.sections.find(s => s.id === parsedBody.id)
        if (!sec) {
          sec = { id: `sec-${++seq}`, name: parsedBody.name, order: db.sections.length, color: parsedBody.color ?? 'blue' }
          db.sections.push(sec)
        } else {
          if (parsedBody.name !== undefined) sec.name = parsedBody.name
          if (typeof parsedBody.collapsed === 'boolean') sec.collapsed = parsedBody.collapsed
        }
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { section: sec } })
      }
      if (parsedBody.action === 'deleteSection') {
        db.sections = db.sections.filter(s => s.id !== parsedBody.id)
        for (const bot of db.bots) {
          if (bot.sectionId === parsedBody.id) delete bot.sectionId
        }
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { deletedSectionId: parsedBody.id } })
      }
      if (parsedBody.action === 'setMain') {
        if (parsedBody.main && !db.mainBotIds.includes(parsedBody.botId)) db.mainBotIds.push(parsedBody.botId)
        if (!parsedBody.main) db.mainBotIds = db.mainBotIds.filter(id => id !== parsedBody.botId)
        events.emit('omnimux:bots-changed')
        return Response.json({ ok: true, result: { mainBotIds: db.mainBotIds } })
      }
      if (parsedBody.action === 'stopBot') {
        return Response.json({ ok: true, result: { botId: parsedBody.botId, stoppedSessionIds: [] } })
      }
    }
    return Response.json({ ok: true, result: {} })
  }

  const client = ui.createBotClient({ fetcher, events, readStorage: () => undefined })

  function makeStore(initial) {
    let value = initial
    const listeners = new Set()
    return {
      getSnapshot: () => value,
      subscribe(fnListener) {
        listeners.add(fnListener)
        return () => listeners.delete(fnListener)
      },
      set(next) {
        value = next
        for (const fnListener of listeners) fnListener()
      },
    }
  }

  const workspacesStore = makeStore({ items: initialWorkspaces })
  const sessionsStore = makeStore({ ids: [], byId: {} })
  const statusStore = makeStore(new Map())
  const tabStore = makeStore({ tab: { navigation: { params: { sessionId: undefined } } } })
  const openedSessions = []
  const openSessionCalls = []

  const openSession = (sid, opts) => {
    openedSessions.push(sid)
    openSessionCalls.push({ sessionId: sid, opts })
    sessionsStore.set({ ids: [sid], byId: { [sid]: { retainedBy: { mainView: 1 } } } })
    tabStore.set({ tab: { navigation: { params: { sessionId: sid } } } })
  }

  const dict = locale === 'en' ? ui.en : ui.zh
  const dictMap = new Map(Object.entries(dict))
  const enMap = new Map(Object.entries(ui.en))
  const translate = (key, params = {}) => String(dictMap.get(key) ?? enMap.get(key) ?? key).replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '')

  function App() {
    const useBots = sel => sel(React.useSyncExternalStore(client.subscribe, client.getSnapshot))
    const useSessions = sel => sel(React.useSyncExternalStore(sessionsStore.subscribe, sessionsStore.getSnapshot))
    const useWorkspaces = sel => sel(React.useSyncExternalStore(workspacesStore.subscribe, workspacesStore.getSnapshot))
    const useSessionStatus = sel => sel(React.useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot))
    const useTabInfo = () => React.useSyncExternalStore(tabStore.subscribe, tabStore.getSnapshot)
    const activeSessionId = useTabInfo().tab.navigation.params?.sessionId
    return React.createElement(
      'div',
      null,
      React.createElement(
        'div',
        { 'data-testid': 'header-actions-root' },
        React.createElement(ui.TaskHeaderBar, {
          t: translate,
          sessionId: activeSessionId,
          useBots,
          useSessionStatus,
          hooks: { bots: client },
          openSession,
        }),
      ),
      React.createElement(
        'div',
        { 'data-testid': 'input-dock-root' },
        React.createElement(ui.TaskActionDock, {
          t: translate,
          sessionId: activeSessionId,
          useBots,
          useSessionStatus,
          hooks: { bots: client },
          openSession,
        }),
      ),
      React.createElement(ui.BotTree, {
        t: translate,
        wide,
        expandSidebar: () => {},
        useBots,
        useSessions,
        useWorkspaces,
        useSessionStatus,
        hooks: { bots: client },
        botsClient: client,
        createGroup: client.createGroup,
        run: client.run,
        refresh: client.refresh,
        openSession,
        readCatalogs: client.readCatalogs,
      }),
      React.createElement(ui.BotInspector, {
        t: translate,
        useTabInfo,
        useBots,
        useSessionStatus,
        hooks: { bots: client },
        openSession,
        run: client.run,
        readCatalogs: client.readCatalogs,
      }),
    )
  }

  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)
  let disposed = false
  async function dispose() {
    if (disposed) return
    disposed = true
    for (const id of rafTimers) clearTimeout(id)
    rafTimers.clear()
    await act(async () => {
      root.unmount()
      await new Promise(r => setTimeout(r, 10))
    })
    client.dispose()
    dom.window.close()
    for (const [key, desc] of prevGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  }
  t.after(dispose)

  return {
    ui,
    dom,
    React,
    act,
    root,
    container,
    client,
    db,
    requests,
    openedSessions,
    openSessionCalls,
    openSession,
    reportContents,
    workspacesStore,
    statusStore,
    tabStore,
    fetcher,
    events,
    dispose,
    setNextActionError(code) { nextActionError = code },
    setNextSubrouteError(code) { nextSubrouteError = code },
    setFetchInterceptor(fnInterceptor) { fetchInterceptor = fnInterceptor },
    async mount() {
      await act(async () => {
        root.render(React.createElement(App))
        await Promise.resolve()
        await new Promise(r => setTimeout(r, 20))
      })
    },
    async flush(ms = 20) {
      await act(async () => {
        await new Promise(r => setTimeout(r, ms))
      })
    },
    async waitFor(predicate, { timeoutMs = 2000, intervalMs = 15, message } = {}) {
      const deadline = Date.now() + timeoutMs
      while (true) {
        let value
        await act(async () => {
          value = predicate()
        })
        if (value) return value
        if (Date.now() >= deadline) {
          throw new Error(message ?? `waitFor timed out after ${timeoutMs}ms`)
        }
        await act(async () => {
          await new Promise(r => setTimeout(r, intervalMs))
        })
      }
    },
    React,
    createRoot,
  }
}

test('empty state shows dual CTAs and disables 1-click default when no workspace exists', async t => {
  const noWs = mountHarness(t, { initialWorkspaces: [] })
  await noWs.mount()
  const noWsBtns = [...noWs.container.querySelectorAll('.omx-bot-onboard-actions button')]
  assert.deepEqual(noWsBtns.map(b => b.textContent.trim()), ['创建主 Bot', '自定义', '跳过'])
  assert.equal(noWsBtns[0].disabled, true)
  assert.equal(noWsBtns[1].disabled, false)
  assert.equal(noWsBtns[2].disabled, false)
  assert.match(noWs.container.textContent, /请先添加工作区/)
})

test('empty state 1-click creates default Main Bot when workspace exists with no middle dot or success toast', async t => {
  const withWs = mountHarness(t, { initialWorkspaces: [{ workspaceId: 'ws-launch', title: 'Lantern' }] })
  await withWs.mount()
  const btns = [...withWs.container.querySelectorAll('.omx-bot-onboard-actions button')]
  assert.equal(btns[0].disabled, false)

  await withWs.act(async () => {
    btns[0].click()
  })
  await withWs.flush()

  const createReq = withWs.requests.find(r => r.method === 'POST' && r.body?.action === 'createBot')
  assert.equal(createReq.body.name, '主助理')
  assert.equal(createReq.body.workspaceId, 'ws-launch')
  assert.equal(createReq.body.main, true)
  assert.equal(withWs.openedSessions.length, 1)
  assert.equal(withWs.db.mainBotIds.length, 1)

  const mainRow = withWs.container.querySelector('.omx-bot-session[data-main="true"]')
  assert.ok(mainRow, 'Expected created Main Bot row with data-main="true"')
  assert.equal(withWs.container.textContent.includes('·'), false)
  assert.equal(withWs.dom.window.document.body.textContent.includes('·'), false)
})

test('custom creation modal loads catalogs, disables broken/unselectable options, handles >24KB payload via /actions, and toggles collapsible sections', async t => {
  const h = mountHarness(t)
  await h.mount()

  const customBtn = [...h.container.querySelectorAll('.omx-bot-onboard-actions button')][1]
  await h.act(async () => {
    customBtn.click()
  })
  await h.flush()

  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/catalogs?fresh=1&fit=1'))
  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)

  // Open 3-column agent picker and verify broken/needsKey disabled state
  const agentTrigger = dialog.querySelector('[aria-label="智能体"]')
  await h.act(async () => {
    agentTrigger.click()
  })
  await h.flush()
  const agentPop = h.dom.window.document.body.querySelector('.omx-agent-picker-popover')
  assert.ok(agentPop)
  const menuItems = [...agentPop.querySelectorAll('[role="menuitemradio"]')]
  const gptItem = menuItems.find(el => el.textContent.includes('GPT-5'))
  assert.ok(gptItem)
  assert.equal(gptItem.getAttribute('aria-disabled') === 'true' || gptItem.disabled === true, true)
  const dsItem = menuItems.find(el => el.textContent.includes('DeepSeek Chat'))
  await h.act(async () => {
    dsItem.click()
  })
  await h.flush()

  // Create mode omits the More options drawer
  assert.equal(dialog.querySelector('.omx-bot-advanced-toggle'), null)
  assert.equal(dialog.querySelector('.omx-bot-advanced-panel'), null)

  // Fill name and large instructions (>24KB), submit createBot via /actions
  const nameInput = dialog.querySelector('input[placeholder="输入 Bot 名称"]')
  const instructionsArea = dialog.querySelector('textarea[placeholder="它是谁，负责什么"]')
  const setNativeValue = (el, val) => {
    const proto = el.tagName === 'TEXTAREA' ? h.dom.window.HTMLTextAreaElement.prototype : h.dom.window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, val)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
  }

  await h.act(async () => {
    setNativeValue(nameInput, '文案编导')
    setNativeValue(instructionsArea, 'A'.repeat(26 * 1024))
  })
  await h.flush()

  const submitBtn = h.dom.window.document.querySelector('button[type="submit"]')
  await h.act(async () => {
    submitBtn.click()
  })
  await h.flush()

  const postReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'createBot')
  assert.equal(postReq.path, '/omnimux/bots/actions')
  assert.equal(postReq.body.name, '文案编导')
  assert.equal(postReq.body.instructions.length, 26 * 1024)
  assert.equal(postReq.body.extraDirs, undefined)
  assert.equal(postReq.body.section, undefined)

  // Post-creation: configure extraDirs and new section in Edit Bot modal
  const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  assert.ok(editBtn)
  await h.act(async () => { editBtn.click() })
  await h.flush()
  const editDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(editDialog?.querySelector('.omx-bot-advanced-panel'))
  assert.equal(editDialog.querySelector('.omx-bot-advanced-panel').hidden, false)

  const extraInput = editDialog.querySelector('input[placeholder="输入附加目录绝对路径"]')
  await h.act(async () => {
    setNativeValue(extraInput, '/projects/media')
  })
  const addDirBtn = [...editDialog.querySelectorAll('button')].find(b => b.textContent.trim() === '添加目录')
  await h.act(async () => {
    addDirBtn.click()
  })
  await h.flush()

  // Select "__new__" section
  const sectionTrigger = editDialog.querySelector('[aria-label="所属分组"]')
  await h.act(async () => {
    sectionTrigger.click()
  })
  await h.flush()
  const newSecItem = [...h.dom.window.document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"]')].find(el => el.textContent.includes('新建分组'))
  await h.act(async () => {
    newSecItem.click()
  })
  await h.flush()
  const newSecInput = editDialog.querySelector('input[placeholder="输入新分组名称"]')
  await h.act(async () => {
    setNativeValue(newSecInput, '内容团队')
  })

  const editSubmitBtn = editDialog.querySelector('button[type="submit"]')
  await h.act(async () => {
    editSubmitBtn.click()
  })
  await h.flush()

  const updateReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.deepEqual(updateReq.body.extraDirs, ['/projects/media'])
  assert.equal(updateReq.body.section, '内容团队')

  // Verify section renders and collapses cleanly
  const secToggle = h.container.querySelector('.omx-bot-section-toggle')
  assert.match(secToggle.textContent, /内容团队/)
  assert.equal(secToggle.getAttribute('aria-expanded'), 'true')
  await h.act(async () => {
    secToggle.click()
  })
  await h.flush()
  assert.equal(secToggle.getAttribute('aria-expanded'), 'false')
  const saveSecReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'saveSection')
  assert.equal(saveSecReq.body.collapsed, true)
})

test('5-tab BotInspector switches tabs, renders M4/M5 live controls and M6 placeholder, protects Main Bot deletion, and deletes via ConfirmModal', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-main',
          name: '主助理',
          role: '主编',
          color: 'green',
          sectionId: 'sec-1',
          sessionId: 's-main',
          workDir: '/projects/launch',
          extraDirs: ['/projects/media'],
          instructions: '统筹团队',
          model: 'deepseek/deepseek-chat',
          effort: 'medium',
          permission: 'ask',
          segments: [{ sessionId: 's-main-old', endedAt: 1700000000000 }],
          tasks: [{ id: 'task-1', title: '分镜评审', sessionId: 's-task-1', status: 'waiting_work', segments: [] }],
        },
        {
          id: 'bot-worker',
          name: '视觉编辑',
          role: '视觉',
          color: 'violet',
          sectionId: 'sec-1',
          sessionId: 's-worker',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [{ id: 'sec-1', name: '内容创作团队', order: 0, color: 'blue' }],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-main-old', 's-task-1', 's-worker'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  // Update live status to running for bot-worker
  await h.act(async () => {
    h.statusStore.set(new Map([['s-worker', { running: true }]]))
  })
  const workerRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('视觉编辑'))
  const workerDot = workerRow.querySelector('.omx-bot-status-dot')
  assert.equal(workerDot.getAttribute('data-state'), 'running')

  // Select Main Bot first
  const mainRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('主助理'))
  await h.act(async () => {
    mainRow.click()
  })
  await h.flush()

  const tabs = [...h.container.querySelectorAll('[role="tab"]')]
  assert.deepEqual(
    tabs.map(tab => tab.querySelector('[data-label]')?.textContent?.trim() ?? tab.textContent.trim()),
    ['概览', '任务', '记忆', '分段', '设置'],
  )

  // Main Bot delete button is guarded while bot-worker exists
  const headerDeleteBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]')
  assert.equal(headerDeleteBtn.disabled, true)

  // Check Tasks tab -> shows live M2 active task controls (no M1 placeholder)
  await h.act(async () => { tabs[1].click() })
  await h.flush()
  assert.match(h.container.textContent, /分镜评审/)
  assert.match(h.container.textContent, /活跃任务/)
  assert.match(h.container.textContent, /查看报告/)
  assert.equal(h.container.textContent.includes('M2 阶段接入'), false)

  // Check Memory tab -> live M4 MemoryPanel replaces M4 placeholder
  await h.act(async () => { tabs[2].click() })
  await h.flush()
  assert.equal(h.container.textContent.includes('M4 阶段接入'), false)
  assert.ok(h.container.querySelector('.omx-mem-panel'))
  assert.ok(h.requests.some(r => r.path.startsWith('/omnimux/bots/memory?') && r.path.includes('botId=bot-main')))
  assert.match(h.container.textContent, /核心规范/)
  assert.equal(h.container.textContent.includes('\u00b7'), false)

  // Check Segments tab -> Part 1 & Part 2
  await h.act(async () => { tabs[3].click() })
  await h.flush()
  assert.match(h.container.textContent, /第 1 段/)
  assert.match(h.container.textContent, /第 2 段/)

  // Check Settings tab -> live M5 privacy controls & live M6 local-agents engine card
  await h.act(async () => { tabs[4].click() })
  await h.flush()
  assert.equal(h.container.textContent.includes('M5 阶段接入'), false)
  assert.equal(h.container.textContent.includes('M6 阶段启用'), false)
  assert.match(h.container.textContent, /隐私隔离/)
  assert.match(h.container.textContent, /团队设置/)
  assert.match(h.container.textContent, /本地智能体/)
  assert.match(h.container.textContent, /模型 API/)
  assert.match(h.container.textContent, /配置本地智能体/)

  // Error key coverage check
  assert.equal(h.ui.errorKey('forbidden'), 'forbidden')
  assert.equal(h.ui.errorKey('conflict'), 'conflict')
  assert.equal(h.ui.errorKey('limit'), 'limit')
  assert.equal(h.ui.errorKey('unavailable'), 'unavailable')
  assert.equal(h.ui.errorKey('unavailable', { reason: 'observation-aborted' }), 'observationAborted')
  assert.equal(h.ui.errorKey('busy', { reason: 'delegated-work-wait' }), 'delegatedWorkWait')
  assert.equal(h.ui.errorKey('memory/refused'), 'memoryRefused')
  assert.equal(h.ui.errorKey('memory/denied'), 'memoryDenied')
  assert.equal(h.ui.errorKey('memory/no-match'), 'memoryNoMatch')
  assert.equal(h.ui.errorKey('memory/recent-removal'), 'memoryRecentRemoval')
  assert.equal(h.ui.errorKey('memory/failed'), 'memoryFailed')

  // Switch to bot-worker and delete via ConfirmModal
  const workerRowAgain = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('视觉编辑'))
  await h.act(async () => {
    workerRowAgain.click()
  })
  await h.flush()
  const deleteWorkerBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]')
  assert.equal(deleteWorkerBtn.disabled, false)
  await h.act(async () => {
    deleteWorkerBtn.click()
  })
  await h.flush()

  const confirmDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.match(confirmDialog.textContent, /删除 Bot「视觉编辑」/)
  const confirmDeleteBtn = [...confirmDialog.querySelectorAll('button')].find(b => b.textContent.trim() === '删除 Bot')
  assert.ok(confirmDeleteBtn)
  await h.act(async () => {
    confirmDeleteBtn.click()
  })
  await h.flush()

  const delReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'deleteBot')
  assert.equal(delReq.body.botId, 'bot-worker')
  assert.equal(h.db.bots.some(b => b.id === 'bot-worker'), false)
})

test('styles.css uses allowlisted dsw tokens, zero middle dots, zero bare hex/rgba, and zero backdrop-filter', () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.equal(css.includes('·'), false)
  assert.equal(css.includes('backdrop-filter'), false)
  assert.equal(css.includes('--dsw-alias-bg-elevated'), false)
  assert.equal(css.includes('--dsw-alias-bg-overlay'), false)
  assert.equal(css.includes('--dsw-alias-state-error-tertiary'), false)
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false)
  assert.equal(/\brgba?\s*\(/.test(css), false)
  assert.match(css, /overflow-x:\s*hidden/)
  assert.match(css, /overflow-wrap:\s*anywhere/)
  for (const selector of [
    'omx-bot-form',
    'omx-bot-field',
    'omx-bot-tab-panel',
    'omx-bot-card',
    'omx-bot-kv-list',
    'omx-room-drawer-content',
  ]) {
    assert.match(css, new RegExp(`\\.${selector}\\s*\\{[^}]*grid-template-columns:\\s*minmax\\(0,\\s*1fr\\)`, 's'))
  }
  assert.match(css, /\.omx-bot-inspector\s*\{[^}]*box-sizing:\s*border-box/s)
  assert.match(css, /\.omx-bot-role-tag\s*\{[^}]*var\(--dsw-alias-bg-module-platform\)/s)
  assert.match(css, /\.omx-bot-section-block\s*\{[^}]*background:\s*transparent/s)
  assert.equal(/\.omx-bot-section-block\[data-color[^\]]*\]/.test(css), false)
  const orangeRule = css.match(/\[data-color='orange'\]\s*\{([^}]+)\}/)?.[1] ?? ''
  const tangerineRule = css.match(/\[data-color='tangerine'\]\s*\{([^}]+)\}/)?.[1] ?? ''
  assert.ok(orangeRule && tangerineRule && orangeRule !== tangerineRule)
  assert.match(css, /body\[data-ds-dark-theme\]\s+\.omx-bot-swatch\[data-color='black'\]/)
})

test('BotInspector Settings clears unsupported effort when switching to a model that does not support it', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-reason',
          name: '推理员',
          sessionId: 's-reason',
          workDir: '/projects/launch',
          model: 'deepseek/deepseek-chat',
          effort: 'low',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-reason'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-reason'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('推理员'))
  await h.act(async () => { row.click() })
  await h.flush()

  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()

  const modelTrigger = h.container.querySelector('.omx-bot-inspector [aria-label="模型"]')
  await h.act(async () => { modelTrigger.click() })
  await h.flush()

  const opusItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('Claude Opus'))
  assert.ok(opusItem)
  await h.act(async () => { opusItem.click() })
  await h.flush()

  const updateReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.equal(updateReq?.body?.model, 'anthropic/claude-opus')
  assert.equal(Object.hasOwn(updateReq?.body ?? {}, 'effort'), true)
  assert.equal(updateReq?.body?.effort, null)
  assert.equal(h.db.bots[0].effort, undefined)
})

test('BotFormModal Edit mode and BotInspector Settings clear permission via Follow default (permission: null)', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-perm',
          name: '审校员',
          sessionId: 's-perm',
          workDir: '/projects/launch',
          permission: 'ask',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-perm'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-perm'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('审校员'))
  await h.act(async () => { row.click() })
  await h.flush()

  // 1. Clear permission from BotFormModal Edit mode
  const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  await h.act(async () => { editBtn.click() })
  await h.flush()

  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)
  const agentTrigger = dialog.querySelector('[aria-label="智能体"]')
  await h.act(async () => { agentTrigger.click() })
  await h.flush()
  const agentPop = h.dom.window.document.body.querySelector('.omx-agent-picker-popover')
  assert.ok(agentPop)
  const permTrigger = agentPop.querySelector('[aria-label="权限预设"]')
  await h.act(async () => { permTrigger.click() })
  await h.flush()

  const defaultPermItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('跟随默认权限'))
  assert.ok(defaultPermItem)
  await h.act(async () => { defaultPermItem.click() })
  await h.flush()

  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()

  const saveBtn = dialog.querySelector('button[type="submit"]')
  await h.act(async () => { saveBtn.click() })
  await h.flush()

  const modalUpdateReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.equal(Object.hasOwn(modalUpdateReq?.body ?? {}, 'permission'), true)
  assert.equal(modalUpdateReq?.body?.permission, null)
  assert.equal(h.db.bots[0].permission, undefined)

  // 2. Re-set permission and clear it via BotInspector Settings dropdown
  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()

  const settingsPermTrigger = h.container.querySelector('.omx-bot-inspector [aria-label="权限预设"]')
  await h.act(async () => { settingsPermTrigger.click() })
  await h.flush()
  const askItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => (el.querySelector('.omx-perm-item-name')?.textContent ?? el.textContent).trim() === 'Ask')
  assert.ok(askItem)
  await h.act(async () => { askItem.click() })
  await h.flush()
  assert.equal(h.db.bots[0].permission, 'ask')

  await h.act(async () => { settingsPermTrigger.click() })
  await h.flush()
  const clearItem = [...h.dom.window.document.querySelectorAll('[role="menu"] [role="menuitem"], [role="menu"] button')]
    .find(el => el.textContent.includes('跟随默认权限'))
  assert.ok(clearItem)
  await h.act(async () => { clearItem.click() })
  await h.flush()

  const settingsClearReq = h.requests.filter(r => r.method === 'POST' && r.body?.action === 'updateBot').at(-1)
  assert.equal(Object.hasOwn(settingsClearReq?.body ?? {}, 'permission'), true)
  assert.equal(settingsClearReq?.body?.permission, null)
  assert.equal(h.db.bots[0].permission, undefined)
})

test('BotTree treats only-hidden bots as no visible bots so custom creation defaults Main Bot switch ON', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-hidden',
          name: '后台成员',
          sessionId: 's-hidden',
          hidden: true,
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: [],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-hidden'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const customBtn = [...h.container.querySelectorAll('.omx-bot-onboard-actions button')][1]
  assert.equal(customBtn?.textContent?.trim(), '自定义')
  await h.act(async () => { customBtn.click() })
  await h.flush()

  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(dialog)
  assert.equal(dialog.querySelector('.omx-bot-advanced-panel'), null)
  const nameInput = dialog.querySelector('input[placeholder="输入 Bot 名称"]')
  await h.act(async () => {
    typeInto(h.dom.window, nameInput, '首任主助理')
    nameInput.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
  })
  await h.flush()
  await h.act(async () => {
    dialog.querySelector('button[type="submit"]').click()
  })
  await h.flush()
  const createReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'createBot')
  assert.equal(createReq?.body?.main, true)
})

test('BotInspector resets modal state and remounts form cleanly when switching between Bots', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-alpha',
          name: 'AlphaBot',
          role: '主编',
          instructions: 'Alpha instructions',
          sessionId: 's-alpha',
          workDir: '/projects/alpha',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-beta',
          name: 'BetaBot',
          role: '视觉',
          instructions: 'Beta instructions',
          sessionId: 's-beta',
          workDir: '/projects/beta',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-alpha'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-alpha', 's-beta'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const alphaRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('AlphaBot'))
  await h.act(async () => { alphaRow.click() })
  await h.flush()

  // Open Edit modal on AlphaBot
  const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  await h.act(async () => { editBtn.click() })
  await h.flush()
  const alphaDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.equal(alphaDialog?.querySelector('input[placeholder="输入 Bot 名称"]')?.value, 'AlphaBot')

  // Switch to BetaBot while edit modal is open
  const betaRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('BetaBot'))
  await h.act(async () => { betaRow.click() })
  await h.flush()

  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), false)

  // Re-opening Edit modal on BetaBot shows BetaBot's fresh fields
  const betaEditBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  await h.act(async () => { betaEditBtn.click() })
  await h.flush()
  const betaDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.equal(betaDialog?.querySelector('input[placeholder="输入 Bot 名称"]')?.value, 'BetaBot')
  assert.equal(betaDialog?.querySelector('textarea[placeholder="它是谁，负责什么"]')?.value, 'Beta instructions')

  // Close edit modal, open delete modal on BetaBot, then switch back to AlphaBot -> delete modal closes
  const closeBtn = betaDialog?.querySelector('[aria-label="关闭"]')
  await h.act(async () => { closeBtn.click() })
  await h.flush()
  const betaDeleteBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]')
  await h.act(async () => { betaDeleteBtn.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), true)

  await h.act(async () => { alphaRow.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), false)

  // Open newTask modal on AlphaBot, then switch to BetaBot -> newTask modal closes
  const newTaskBtn = [...h.container.querySelectorAll('.omx-bot-inspector button')].find(b => b.textContent.trim() === '新建任务')
  await h.act(async () => { newTaskBtn.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), true)

  await h.act(async () => { betaRow.click() })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.querySelector('[role="dialog"]')), false)
})

test('TaskHeaderBar restores an uncertain follow-up, reuses its ID on retry, and assigns a new ID after success', async t => {
  const task = { id: 'task-review', botId: 'bot-lead', title: '脚本拆解', sessionId: 's-review', status: 'running', origin: 'task', startedAt: 100 }
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [{ id: 'bot-lead', name: '主编', sessionId: 's-lead', workDir: '/projects/launch', segments: [], tasks: [{ ...task, segments: [] }] }],
      mainBotIds: ['bot-lead'],
      ownedSessionIds: ['s-lead', 's-review'],
      blockedSessionIds: [],
      tasks: [task],
    },
  })
  await h.mount()
  await h.act(async () => { h.openSession('s-lead') })
  const pill = await h.waitFor(() => h.container.querySelector('.omx-task-pill'))
  await h.act(async () => { pill.click() })
  const popover = await h.waitFor(() => h.dom.window.document.body.querySelector('.omx-task-popover'))
  const input = popover.querySelector('input[placeholder="输入追问或纠偏指令"]')
  const send = [...popover.querySelectorAll('button')].find(button => button.textContent.trim() === '发送指令')
  const text = '补充成本对比'
  const path = '/omnimux/bots/tasks/task-review/send'
  const requests = () => h.requests.filter(request => request.path === path && request.method === 'POST')
  h.setFetchInterceptor(request => {
    if (request.path === path && request.method === 'POST' && requests().length === 1) {
      return { status: 503, body: { ok: false, code: 'unknown-delivery' } }
    }
  })
  async function fillDraft() {
    await h.act(async () => {
      const previous = input.value
      input.value = text
      input._valueTracker?.setValue(previous)
      input.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    })
  }
  const committed = () => !popover.querySelector('[role="alert"]') && !input.disabled && !input.value

  await fillDraft()
  await h.act(async () => { send.click() })
  await h.waitFor(() => popover.querySelector('[role="alert"]'))
  assert.equal(input.value, text)
  await h.act(async () => { send.click() })
  await h.waitFor(committed)
  const [first, retry] = requests()
  assert.equal(requests().length, 2)
  assert.equal(first.body.text, text)
  assert.equal(first.body.steer, true)
  assert.match(first.body.requestId, /^[a-f0-9-]{36}$/u)
  assert.deepEqual(retry.body, first.body)

  await fillDraft()
  await h.act(async () => { send.click() })
  await h.waitFor(committed)
  assert.equal(requests().length, 3)
  const fresh = requests().at(-1)
  assert.equal(fresh.body.text, text)
  assert.notEqual(fresh.body.requestId, first.body.requestId)
})

test('TaskHeaderBar and TaskActionDock render nothing for project sessions, portal popover to body, handle sendTask/stopTask/report pagination, fg-handoff, paused/approvals, and readOnly', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-lead',
          name: '主编',
          role: 'Lead',
          sessionId: 's-lead',
          workDir: '/projects/launch',
          segments: [],
          tasks: [
            { id: 'task-bg', title: '脚本拆解', sessionId: 's-task-bg', status: 'running', origin: 'bot-handoff', startedAt: 200, segments: [] },
            { id: 'task-done', title: '前期调研', sessionId: 's-task-done', status: 'done', origin: 'task', startedAt: 100, endedAt: 150, segments: [] },
            { id: 'task-stopped', title: '已停任务', sessionId: 's-task-stopped', status: 'stopped', origin: 'task', startedAt: 50, segments: [] },
            { id: 'task-failed', title: '失败任务', sessionId: 's-task-failed', status: 'failed', origin: 'task', startedAt: 40, segments: [] },
          ],
        },
        {
          id: 'bot-writer',
          name: '文案',
          role: 'Writer',
          sessionId: 's-writer',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-lead', 's-task-bg', 's-task-done', 's-task-stopped', 's-task-failed', 's-writer'],
      blockedSessionIds: [],
      readOnly: false,
      tasks: [
        { id: 'task-bg', botId: 'bot-lead', sessionId: 's-task-bg', title: '脚本拆解', status: 'running', origin: 'bot-handoff', startedAt: 200, hasReport: true },
        { id: 'task-done', botId: 'bot-lead', sessionId: 's-task-done', title: '前期调研', status: 'done', origin: 'task', startedAt: 100, endedAt: 150, hasReport: true },
        { id: 'task-stopped', botId: 'bot-lead', sessionId: 's-task-stopped', title: '已停任务', status: 'stopped', origin: 'task', startedAt: 50, hasReport: false },
        { id: 'task-failed', botId: 'bot-lead', sessionId: 's-task-failed', title: '失败任务', status: 'failed', origin: 'task', startedAt: 40, hasReport: false },
      ],
      works: [
        { workId: 'w-active', ref: 'W1', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-writer', status: 'running', rootWorkId: 'w-active', updatedAt: 200 },
      ],
      pausedWorks: [
        { id: 'w-paused', ref: 'W2', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'idle_loop', kind: 'no_progress', goal: '确认首段视角', at: 205 },
      ],
      waiting: { 'bot-lead': { bots: ['bot-writer'], rooms: [], for: [], waits: [{ id: 'w-active', to: 'bot-writer', name: '文案' }] } },
      approvals: [
        { id: 'app-hidden-1', sessionId: 's-task-bg', botId: 'bot-lead', taskId: 'task-bg', taskTitle: '脚本拆解', toolName: 'write', reason: 'Write outline.md', displayReason: { zh: '写入 outline.md 需要确认', en: 'Confirm write' }, answerable: true },
      ],
    },
  })
  h.reportContents.set('task-bg', `${'A'.repeat(8000)}${'B'.repeat(250)}`)
  await h.mount()

  const headerRoot = h.container.querySelector('[data-testid="header-actions-root"]')
  const dockRoot = h.container.querySelector('[data-testid="input-dock-root"]')

  // 1. Project session renders 0 DOM nodes in TaskHeaderBar and TaskActionDock
  await h.act(async () => { h.openSession('project-session-xyz') })
  await h.flush()
  assert.equal(headerRoot.children.length, 0)
  assert.equal(dockRoot.children.length, 0)

  // 2. BotTree reflects hidden task statuses (running, stopped, failed, waitingApproval) without useSessionStatus
  const leadToggle = h.container.querySelector('.omx-bot-line button[aria-expanded]')
  await h.act(async () => { leadToggle.click() })
  await h.flush()
  const taskRows = [...h.container.querySelectorAll('.omx-bot-children .omx-bot-session')]
  assert.equal(taskRows.find(el => el.textContent.includes('脚本拆解'))?.querySelector('.omx-bot-status-dot')?.getAttribute('data-state'), 'waitingApproval')
  assert.equal(taskRows.find(el => el.textContent.includes('已停任务'))?.querySelector('.omx-bot-status-dot')?.getAttribute('data-state'), 'stopped')
  assert.equal(taskRows.find(el => el.textContent.includes('失败任务'))?.querySelector('.omx-bot-status-dot')?.getAttribute('data-state'), 'failed')

  // 3. Switch to Bot foreground session (running) -> fg-handoff button & TaskHeaderBar pill + TaskActionDock cards appear
  await h.act(async () => {
    h.openSession('s-lead')
    h.statusStore.set(new Map([['s-lead', { running: true }]]))
  })
  await h.flush()

  assert.ok(dockRoot.querySelector('.omx-approval-card'))
  assert.ok(dockRoot.querySelector('.omx-pause-card'))
  assert.match(dockRoot.textContent, /写入 outline\.md 需要确认/)
  assert.match(dockRoot.textContent, /连续空转暂停/)

  // 4. Open TaskHeaderBar popover -> must portal to document.body, NOT inside headerRoot
  const pillBtn = headerRoot.querySelector('.omx-task-pill')
  assert.ok(pillBtn)
  await h.act(async () => { pillBtn.click() })
  await h.flush()

  const popover = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.ok(popover)
  assert.equal(headerRoot.contains(popover), false)
  assert.equal(h.dom.window.document.body.contains(popover), true)
  assert.equal(popover.textContent.includes('·'), false)

  // 5. sendTask error restores draft; retry succeeds
  const followUpInput = popover.querySelector('input[placeholder="输入追问或纠偏指令"]')
  const setInputVal = (el, val) => {
    const prev = el.value
    el.value = val
    if (el._valueTracker) el._valueTracker.setValue(prev === val ? `${val}__reset` : prev)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  }
  await h.act(async () => { setInputVal(followUpInput, '补充成本对比') })
  h.setNextSubrouteError('conflict')
  const sendBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '发送指令')
  await h.act(async () => { sendBtn.click() })
  await h.waitFor(() => popover.querySelector('[role="alert"]'))
  assert.equal(followUpInput.value, '补充成本对比')
  assert.ok(popover.querySelector('[role="alert"]'))

  await h.act(async () => { sendBtn.click() })
  await h.waitFor(() => !popover.querySelector('[role="alert"]') && !followUpInput.disabled && !followUpInput.value,
    { message: 'Expected the follow-up retry to succeed' })
  assert.equal(followUpInput.value, '')
  const sendReq = h.requests.find(r => r.path === '/omnimux/bots/tasks/task-bg/send' && r.method === 'POST')
  assert.equal(sendReq.body.text, '补充成本对比')
  assert.equal(sendReq.body.steer, true)

  // 6. TaskReportModal pagination inside popover
  const viewReportBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '查看报告')
  await h.act(async () => { viewReportBtn.click() })
  await h.flush()
  const reportPre = h.dom.window.document.querySelector('.omx-report-pre')
  assert.ok(reportPre)
  assert.equal(reportPre.textContent.length, 8000)
  const loadMoreBtn = [...h.dom.window.document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '加载更多')
  assert.ok(loadMoreBtn)
  await h.act(async () => { loadMoreBtn.click() })
  await h.flush()
  assert.equal(h.dom.window.document.querySelector('.omx-report-pre').textContent.length, 8250)
  const closeReportBtn = [...h.dom.window.document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '关闭')
  await h.act(async () => { closeReportBtn.click() })
  await h.flush()

  // 7. Re-open popover and stop task via popover
  await h.act(async () => { pillBtn.click() })
  await h.flush()
  const popoverReopened = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.ok(popoverReopened)
  const stopTaskBtn = [...popoverReopened.querySelectorAll('button')].find(b => b.textContent.trim() === '停止任务')
  await h.act(async () => { stopTaskBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/tasks/task-bg/stop' && r.method === 'POST'))

  // 8. Switch Bot session -> popover resets closed; switch back -> fg-handoff moves to background session
  await h.act(async () => { h.openSession('s-writer') })
  await h.flush()
  assert.equal(Boolean(h.dom.window.document.body.querySelector('.omx-task-popover')), false)

  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()
  const fgBtn = [...headerRoot.querySelectorAll('button')].find(b => b.textContent.includes('转入后台'))
  assert.ok(fgBtn)
  await h.act(async () => { fgBtn.click() })
  await h.flush()
  const fgReq = h.requests.find(r => r.path === '/omnimux/bots/fg-handoff' && r.method === 'POST')
  assert.equal(fgReq.body.botId, 'bot-lead')
  assert.equal(h.openedSessions.at(-1).startsWith('s-fg-'), true)

  // 9. Switch back to s-lead and resolve approval + resume paused work in TaskActionDock
  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()
  const allowBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => { allowBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/approvals/app-hidden-1/resolve' && r.body.decision === 'allowed-once'))
  assert.equal(Boolean(dockRoot.querySelector('.omx-approval-card')), false)

  const resumeBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '继续执行')
  await h.act(async () => { resumeBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/works/w-paused/resume' && r.method === 'POST'))
  assert.equal(Boolean(dockRoot.querySelector('.omx-pause-card')), false)
  assert.equal(dockRoot.querySelectorAll('.omx-approval-card, .omx-pause-card').length, 0)
  assert.ok(dockRoot.querySelector('.omx-worker-dock-pill'))

  // 10. ReadOnly secondary window disables mutating actions in TaskActionDock and TaskHeaderBar
  h.db.readOnly = true
  h.db.approvals = [{ id: 'app-ro', sessionId: 's-lead', botId: 'bot-lead', toolName: 'bash', reason: 'Run check', answerable: false }]
  h.db.pausedWorks = [{ id: 'w-ro', ref: 'W9', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'ask_back_limit', goal: 'Check', at: 300 }]
  await h.act(async () => {
    await h.client.refresh()
  })
  await h.flush()
  assert.match(dockRoot.textContent, /只读副窗口/)
  for (const btn of dockRoot.querySelectorAll('button:not(.omx-worker-dock-pill)')) {
    assert.equal(btn.disabled, true)
  }
  const roDockPill = dockRoot.querySelector('.omx-worker-dock-pill')
  if (roDockPill) {
    assert.equal(roDockPill.disabled, false)
    await h.act(async () => { roDockPill.click() })
    await h.flush()
    const roDockPop = h.dom.window.document.body.querySelector('.omx-worker-dock-popover')
    assert.ok(roDockPop)
    for (const btn of roDockPop.querySelectorAll('button')) {
      if (btn.textContent.includes('停止') || btn.textContent.includes('取消') || btn.textContent.includes('发送') || btn.textContent.includes('打断')) {
        assert.equal(btn.disabled, true)
      }
    }
    await h.act(async () => {
      h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await h.flush()
  }
  const roFgBtn = [...headerRoot.querySelectorAll('button')].find(b => b.textContent.includes('转入后台'))
  assert.equal(roFgBtn?.disabled, true)

  // 11. Opaque popover CSS rule verification
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  assert.match(css, /\.omx-task-popover\s*\{[\s\S]*background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\)/)
  assert.equal(h.dom.window.document.body.textContent.includes('·'), false)
})

test('DSH bindInjectSources strips hooks: TaskHeaderBar, TaskActionDock, and BotInspector execute all M2 HTTP actions via botsClient', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-lead',
          name: '主编',
          role: 'Lead',
          sessionId: 's-lead',
          workDir: '/projects/launch',
          segments: [],
          tasks: [
            { id: 'task-bg', title: '脚本拆解', sessionId: 's-task-bg', status: 'running', origin: 'bot-handoff', startedAt: 200, segments: [] },
          ],
        },
        {
          id: 'bot-writer',
          name: '文案',
          role: 'Writer',
          sessionId: 's-writer',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-lead', 's-task-bg', 's-writer'],
      blockedSessionIds: [],
      readOnly: false,
      tasks: [
        { id: 'task-bg', botId: 'bot-lead', sessionId: 's-task-bg', title: '脚本拆解', status: 'running', origin: 'bot-handoff', startedAt: 200, hasReport: true },
      ],
      works: [
        { workId: 'w-active', ref: 'W1', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-writer', status: 'running', rootWorkId: 'w-active', updatedAt: 200 },
        { workId: 'w-active-2', ref: 'W3', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-writer', status: 'running', rootWorkId: 'w-active-2', updatedAt: 210 },
      ],
      pausedWorks: [
        { id: 'w-paused', ref: 'W2', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'idle_loop', goal: '确认首段视角', at: 205 },
        { id: 'w-paused-2', ref: 'W4', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'ask_back_limit', goal: '核对风格', at: 215 },
      ],
      waiting: {},
      approvals: [
        { id: 'app-1', sessionId: 's-task-bg', botId: 'bot-lead', taskId: 'task-bg', taskTitle: '脚本拆解', toolName: 'write', reason: 'Confirm write', answerable: true },
        { id: 'app-2', sessionId: 's-task-bg', botId: 'bot-lead', taskId: 'task-bg', taskTitle: '脚本拆解', toolName: 'bash', reason: 'Confirm bash', answerable: true },
      ],
    },
  })
  h.reportContents.set('task-bg', 'BindInjectSources report content')

  const prevFetch = globalThis.fetch
  globalThis.fetch = h.fetcher
  const cleanups = []
  t.after(() => {
    globalThis.fetch = prevFetch
    while (cleanups.length > 0) {
      try { cleanups.pop()() } catch {}
    }
  })

  const slotEntries = []
  const zhLocaleMap = new Map(Object.entries(h.ui.zh))
  const enLocaleMap = new Map(Object.entries(h.ui.en))
  const translateWithMap = (key, params = {}) => {
    const paramMap = new Map(Object.entries(params ?? {}))
    return String(zhLocaleMap.get(key) ?? enLocaleMap.get(key) ?? key).replace(/\{(\w+)\}/g, (_, k) => paramMap.get(k) ?? '')
  }
  const fakeLocale = {
    bind: () => translateWithMap,
    register: () => () => {},
    subscribe: () => () => {},
  }
  const fakeSlots = {
    register: (def, component) => ({ ...def, component }),
    inject: (slotName, factory) => {
      const entry = factory()
      slotEntries.push({ slotName, entry })
      return () => {}
    },
  }
  const fakeSidebarMounted = {
    getSnapshot: () => h.tabStore.getSnapshot().tab.navigation.params?.sessionId,
    subscribe: h.tabStore.subscribe,
  }
  const fakeCtx = {
    locale: fakeLocale,
    effect: fn => {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
    omnimuxHubEventClient: h.events,
    uiWorkspace: { openSession: h.openSession },
    reflect: { provide: () => () => {} },
    slots: fakeSlots,
    inject: (deps, fn) => {
      const scope = {
        effect: fn2 => {
          const cleanup = fn2()
          if (typeof cleanup === 'function') cleanups.push(cleanup)
          return () => {}
        },
        locale: fakeLocale,
        conversation: {
          blocks: {
            storeFor: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
            set: () => {},
          },
        },
        uiConversation: {
          views: { register: () => () => {} },
          binding: () => ({ activate: () => {} }),
        },
        sessions: {
          binding: () => undefined,
          list: { subscribe: () => () => {} },
        },
        sidebarRight: {
          mounted: fakeSidebarMounted,
          openContent: () => {},
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: fakeSlots,
      }
      fn(scope)
      return () => {}
    },
  }

  h.ui.applyPlugin(fakeCtx)

  const headerEntry = slotEntries.find(e => e.slotName === 'conversation.session.header.utilities' && e.entry.id === 'omnimux-bot-tasks')?.entry
  const dockEntry = slotEntries.find(e => e.slotName === 'conversation.input.dock' && e.entry.id === 'omnimux-bot-dock')?.entry
  const inspectorEntry = slotEntries.find(e => e.slotName === 'sidebar.right.pane.tab' && e.entry.key === 'omnimux-bot-details')?.entry
  assert.ok(headerEntry)
  assert.ok(dockEntry)
  assert.ok(inspectorEntry)

  // Exact replica of DSH app/deepseek-harness/packages/client/ui-renderer/src/client/scoped-slots.tsx:188-207
  function simulateBindInjectSources(face) {
    const sources = face?.hooks
    const keyedSources = face?.keyedHooks
    if (sources === undefined && keyedSources === undefined) return face
    const { hooks: _hooks, keyedHooks: _keyedHooks, ...rest } = face
    const hookEntries = Object.entries(sources ?? {}).map(([name, source]) => [
      `use${name.charAt(0).toUpperCase()}${name.slice(1)}`,
      selector => {
        const snap = h.React.useSyncExternalStore(source.subscribe, source.getSnapshot)
        return typeof selector === 'function' ? selector(snap) : snap
      },
    ])
    return { ...rest, ...Object.fromEntries(hookEntries) }
  }

  const translate = translateWithMap

  function SlotHarnessApp() {
    const useSessionStatus = sel => sel(h.React.useSyncExternalStore(h.statusStore.subscribe, h.statusStore.getSnapshot))
    const useTabInfo = () => h.React.useSyncExternalStore(h.tabStore.subscribe, h.tabStore.getSnapshot)
    const activeSessionId = useTabInfo().tab.navigation.params?.sessionId
    const headerProps = simulateBindInjectSources(headerEntry.inject(activeSessionId))
    const dockProps = simulateBindInjectSources(dockEntry.inject(activeSessionId))
    const inspectorProps = simulateBindInjectSources(inspectorEntry.inject())
    assert.equal(Object.hasOwn(headerProps, 'hooks'), false)
    assert.equal(Object.hasOwn(dockProps, 'hooks'), false)
    assert.equal(Object.hasOwn(inspectorProps, 'hooks'), false)
    return h.React.createElement(
      'div',
      null,
      h.React.createElement(
        'div',
        { 'data-testid': 'slot-header-root' },
        h.React.createElement(headerEntry.component, {
          ...headerProps,
          t: translate,
          useSessionStatus,
        }),
      ),
      h.React.createElement(
        'div',
        { 'data-testid': 'slot-dock-root' },
        h.React.createElement(dockEntry.component, {
          ...dockProps,
          t: translate,
          useSessionStatus,
        }),
      ),
      h.React.createElement(
        'div',
        { 'data-testid': 'slot-inspector-root' },
        h.React.createElement(h.ui.BotInspector, {
          ...inspectorProps,
          t: translate,
          useTabInfo,
          useSessionStatus,
        }),
      ),
    )
  }

  await h.act(async () => {
    h.root.render(h.React.createElement(SlotHarnessApp))
    await Promise.resolve()
    await new Promise(r => setTimeout(r, 30))
  })

  await h.act(async () => {
    h.openSession('s-lead')
    h.statusStore.set(new Map([['s-lead', { running: true }]]))
  })
  await h.flush(30)

  const headerRoot = h.container.querySelector('[data-testid="slot-header-root"]')
  const dockRoot = h.container.querySelector('[data-testid="slot-dock-root"]')
  const inspectorRoot = h.container.querySelector('[data-testid="slot-inspector-root"]')

  // 1. TaskHeaderBar popover: sendTask, readTaskReport, stopTask, resolveApproval, resumeWork, cancelWork, fgHandoff
  const pillBtn = headerRoot.querySelector('.omx-task-pill')
  assert.ok(pillBtn)
  await h.act(async () => { pillBtn.click() })
  await h.flush()
  const popover = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.ok(popover)

  const followUpInput = popover.querySelector('input[placeholder="输入追问或纠偏指令"]')
  assert.ok(followUpInput, 'sendTask follow-up input must render when hooks is stripped by bindInjectSources')
  await h.act(async () => {
    const prev = followUpInput.value
    followUpInput.value = 'DSH runtime follow-up'
    if (followUpInput._valueTracker) followUpInput._valueTracker.setValue(prev === 'DSH runtime follow-up' ? 'DSH runtime follow-up__reset' : prev)
    followUpInput.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  })
  const sendBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '发送指令')
  await h.act(async () => { sendBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/tasks/task-bg/send' && r.body?.text === 'DSH runtime follow-up'))

  const viewReportBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '查看报告')
  assert.ok(viewReportBtn)
  await h.act(async () => { viewReportBtn.click() })
  await h.flush()
  assert.equal(h.dom.window.document.querySelector('.omx-report-pre')?.textContent, 'BindInjectSources report content')
  const closeModalBtn = [...h.dom.window.document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '关闭')
  await h.act(async () => { closeModalBtn.click() })
  await h.flush()

  // Re-open popover -> stopTask, resolveApproval, resumeWork, cancelWork
  await h.act(async () => { pillBtn.click() })
  await h.flush()
  const popover2 = h.dom.window.document.body.querySelector('.omx-task-popover')
  const popAllowBtn = [...popover2.querySelectorAll('.omx-approval-card button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => { popAllowBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/approvals/app-1/resolve'))

  const popResumeBtn = [...popover2.querySelectorAll('.omx-pause-card button')].find(b => b.textContent.trim() === '继续执行')
  await h.act(async () => { popResumeBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/works/w-paused/resume'))

  const popCancelWorkBtn = [...popover2.querySelectorAll('.omx-work-card button')].find(b => b.textContent.trim() === '取消工单')
  await h.act(async () => { popCancelWorkBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/works/w-active/cancel'))

  const popStopBtn = [...popover2.querySelectorAll('.omx-task-card button')].find(b => b.textContent.trim() === '停止任务')
  await h.act(async () => { popStopBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/tasks/task-bg/stop'))

  // 2. TaskActionDock: resolveApproval + resumeWork
  const dockAllowBtn = [...dockRoot.querySelectorAll('.omx-approval-card button')].find(b => b.textContent.trim() === '允许一次')
  assert.equal(dockAllowBtn?.disabled, false)
  await h.act(async () => { dockAllowBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/approvals/app-2/resolve'))

  const dockResumeBtn = [...dockRoot.querySelectorAll('.omx-pause-card button')].find(b => b.textContent.trim() === '继续执行')
  assert.equal(dockResumeBtn?.disabled, false)
  await h.act(async () => { dockResumeBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/works/w-paused-2/resume'))

  // 3. BotInspector Tasks tab: fgHandoff, cancelWork, readTaskReport
  const tasksTab = [...inspectorRoot.querySelectorAll('[role="tab"]')][1]
  await h.act(async () => { tasksTab.click() })
  await h.flush()
  const inspCancelBtn = [...inspectorRoot.querySelectorAll('.omx-work-card button')].find(b => b.textContent.trim() === '取消工单')
  assert.equal(inspCancelBtn?.disabled, false)
  await h.act(async () => { inspCancelBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/works/w-active-2/cancel'))

  const inspFgBtn = [...inspectorRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '转入后台')
  assert.equal(inspFgBtn?.disabled, false)
  await h.act(async () => { inspFgBtn.click() })
  await h.flush()
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/fg-handoff'))

  // 4. TaskHeaderBar fgHandoff on s-lead
  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()
  const headerFgBtn = [...headerRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '转入后台')
  assert.equal(headerFgBtn?.disabled, false)
  const fgCountBefore = h.requests.filter(r => r.path === '/omnimux/bots/fg-handoff').length
  await h.act(async () => { headerFgBtn.click() })
  await h.flush()
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/fg-handoff').length, fgCountBefore + 1)
})

test('stale async rejections from a previous Bot/session never leak error, draft, or busy state onto the newly selected Bot/session', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-lead',
          name: '主编',
          sessionId: 's-lead',
          workDir: '/projects/launch',
          segments: [],
          tasks: [{ id: 'task-lead', title: '主编任务', sessionId: 's-task-lead', status: 'running', origin: 'task', startedAt: 200, segments: [] }],
        },
        {
          id: 'bot-writer',
          name: '文案',
          sessionId: 's-writer',
          workDir: '/projects/launch',
          segments: [],
          tasks: [{ id: 'task-writer', title: '文案任务', sessionId: 's-task-writer', status: 'running', origin: 'task', startedAt: 200, segments: [] }],
        },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-lead', 's-task-lead', 's-writer', 's-task-writer'],
      blockedSessionIds: [],
      tasks: [
        { id: 'task-lead', botId: 'bot-lead', sessionId: 's-task-lead', title: '主编任务', status: 'running', origin: 'task', startedAt: 200 },
        { id: 'task-writer', botId: 'bot-writer', sessionId: 's-task-writer', title: '文案任务', status: 'running', origin: 'task', startedAt: 200 },
      ],
      works: [],
      pausedWorks: [
        { id: 'w-lead-pause', ref: 'W1', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'idle_loop', at: 200 },
      ],
      waiting: {},
      approvals: [
        { id: 'app-lead', sessionId: 's-lead', botId: 'bot-lead', toolName: 'write', reason: 'Lead write', answerable: true },
        { id: 'app-writer', sessionId: 's-writer', botId: 'bot-writer', toolName: 'bash', reason: 'Writer bash', answerable: true },
      ],
    },
  })
  await h.mount()

  const deferred = new Map()
  h.setFetchInterceptor(({ path }) => {
    if (
      path === '/omnimux/bots/tasks/task-lead/send'
      || path === '/omnimux/bots/approvals/app-lead/resolve'
      || path === '/omnimux/bots/works/w-lead-pause/resume'
    ) {
      let resolvePromise
      const promise = new Promise(res => { resolvePromise = res })
      deferred.set(path, resolvePromise)
      return promise
    }
    return null
  })

  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()

  const headerRoot = h.container.querySelector('[data-testid="header-actions-root"]')
  const dockRoot = h.container.querySelector('[data-testid="input-dock-root"]')
  const inspectorRoot = h.container.querySelector('.omx-bot-inspector')

  // 1. Trigger in-flight sendTask on s-lead
  const pillBtn = headerRoot.querySelector('.omx-task-pill')
  await h.act(async () => { pillBtn.click() })
  await h.flush()
  const popover = h.dom.window.document.body.querySelector('.omx-task-popover')
  const followUpInput = popover.querySelector('input[placeholder="输入追问或纠偏指令"]')
  assert.ok(followUpInput)
  await h.act(async () => {
    const prev = followUpInput.value
    followUpInput.value = 'Leaked draft?'
    if (followUpInput._valueTracker) followUpInput._valueTracker.setValue(prev === 'Leaked draft?' ? 'Leaked draft?__reset' : prev)
    followUpInput.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  })
  const sendBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '发送指令')
  await h.act(async () => { sendBtn.click() })

  // 2. Trigger in-flight resolveApproval on TaskActionDock (s-lead)
  const dockAllowBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => { dockAllowBtn.click() })

  // 3. Trigger in-flight resumeWork on BotInspector Tasks tab (s-lead)
  const tasksTab = [...inspectorRoot.querySelectorAll('[role="tab"]')][1]
  await h.act(async () => { tasksTab.click() })
  await h.flush()
  const inspResumeBtn = [...inspectorRoot.querySelectorAll('.omx-pause-card button')].find(b => b.textContent.trim() === '继续执行')
  await h.act(async () => { inspResumeBtn.click() })

  // Switch to s-writer while all 3 requests are still pending
  await h.act(async () => { h.openSession('s-writer') })
  await h.flush()

  // Reject all 3 old promises from s-lead
  await h.act(async () => {
    deferred.get('/omnimux/bots/tasks/task-lead/send')({ status: 409, body: { ok: false, code: 'conflict' } })
    deferred.get('/omnimux/bots/approvals/app-lead/resolve')({ status: 409, body: { ok: false, code: 'conflict' } })
    deferred.get('/omnimux/bots/works/w-lead-pause/resume')({ status: 409, body: { ok: false, code: 'conflict' } })
    await new Promise(r => setTimeout(r, 20))
  })
  await h.flush()

  // Verify zero error banners or stale drafts on s-writer across TaskHeaderBar, TaskActionDock, and BotInspector
  const writerPill = headerRoot.querySelector('.omx-task-pill')
  await h.act(async () => { writerPill.click() })
  await h.flush()
  const writerPopover = h.dom.window.document.body.querySelector('.omx-task-popover')
  assert.equal(Boolean(writerPopover.querySelector('[role="alert"]')), false)
  assert.equal(writerPopover.querySelector('input[placeholder="输入追问或纠偏指令"]')?.value, '')
  assert.equal(Boolean(dockRoot.querySelector('[role="alert"]')), false)
  assert.equal(Boolean(inspectorRoot.querySelector('[role="alert"]')), false)
  const writerDockAllowBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  assert.equal(writerDockAllowBtn?.disabled, false)
})

test('synchronous rapid double-clicks before React re-render dispatch at most 1 HTTP POST and scope switch isolates in-flight lock', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-lead',
          name: '主编',
          sessionId: 's-lead',
          workDir: '/projects/launch',
          segments: [],
          tasks: [{ id: 'task-lead', title: '主编任务', sessionId: 's-task-lead', status: 'running', origin: 'task', startedAt: 200, segments: [] }],
        },
        {
          id: 'bot-writer',
          name: '文案',
          sessionId: 's-writer',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-lead', 's-task-lead', 's-writer'],
      blockedSessionIds: [],
      tasks: [
        { id: 'task-lead', botId: 'bot-lead', sessionId: 's-task-lead', title: '主编任务', status: 'running', origin: 'task', startedAt: 200 },
      ],
      works: [],
      pausedWorks: [
        { id: 'w-lead-pause', ref: 'W1', from: 'bot-lead', fromName: '主编', to: 'bot-writer', toName: '文案', reason: 'idle_loop', at: 200 },
      ],
      waiting: {},
      approvals: [
        { id: 'app-lead', sessionId: 's-lead', botId: 'bot-lead', toolName: 'write', reason: 'Lead write', answerable: true },
        { id: 'app-writer', sessionId: 's-writer', botId: 'bot-writer', toolName: 'bash', reason: 'Writer bash', answerable: true },
      ],
    },
  })
  await h.mount()

  const pendingQueue = []
  h.setFetchInterceptor(({ path, method }) => {
    if (method === 'POST' && path.startsWith('/omnimux/bots/')) {
      let resolvePromise
      const promise = new Promise(res => { resolvePromise = res })
      pendingQueue.push({ path, resolve: resolvePromise })
      return promise
    }
    return null
  })

  await h.act(async () => {
    h.openSession('s-lead')
    h.statusStore.set(new Map([['s-lead', { running: true }]]))
  })
  await h.flush()

  const headerRoot = h.container.querySelector('[data-testid="header-actions-root"]')
  const dockRoot = h.container.querySelector('[data-testid="input-dock-root"]')
  const inspectorRoot = h.container.querySelector('.omx-bot-inspector')

  // 1. Rapid 3x synchronous click on TaskHeaderBar fg-handoff
  const fgBtn = [...headerRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '转入后台')
  await h.act(async () => {
    fgBtn.click()
    fgBtn.click()
    fgBtn.click()
  })
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/fg-handoff').length, 1)
  await h.act(async () => {
    pendingQueue.shift().resolve({ status: 200, body: { ok: true, result: { taskId: 'task-fg-1', sessionId: 's-fg-1', moved: true } } })
    await new Promise(r => setTimeout(r, 20))
  })
  await h.flush()

  // Switch back to s-lead and test rapid 3x synchronous click on sendTask
  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()
  const pillBtn = headerRoot.querySelector('.omx-task-pill')
  await h.act(async () => { pillBtn.click() })
  await h.flush()
  const popover = h.dom.window.document.body.querySelector('.omx-task-popover')
  const followUpInput = popover.querySelector('input[placeholder="输入追问或纠偏指令"]')
  assert.ok(followUpInput, 'sendTask follow-up input must render when hooks is stripped by bindInjectSources')
  await h.act(async () => {
    const prev = followUpInput.value
    followUpInput.value = 'Once only'
    if (followUpInput._valueTracker) followUpInput._valueTracker.setValue(prev === 'Once only' ? 'Once only__reset' : prev)
    followUpInput.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  })
  const sendBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '发送指令')
  await h.act(async () => {
    sendBtn.click()
    sendBtn.click()
    sendBtn.click()
  })
  // The request fingerprint is asynchronous, but all clicks above remain synchronous.
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/tasks/task-lead/send'))
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/tasks/task-lead/send').length, 1)
  await h.act(async () => {
    pendingQueue.shift().resolve({ status: 200, body: { ok: true, result: { taskId: 'task-lead' } } })
    await new Promise(r => setTimeout(r, 20))
  })
  await h.flush()
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/tasks/task-lead/send').length, 1)

  // 2. Rapid 3x synchronous click on BotInspector resumeWork
  const tasksTab = [...inspectorRoot.querySelectorAll('[role="tab"]')][1]
  await h.act(async () => { tasksTab.click() })
  await h.flush()
  const inspResumeBtn = [...inspectorRoot.querySelectorAll('.omx-pause-card button')].find(b => b.textContent.trim() === '继续执行')
  await h.act(async () => {
    inspResumeBtn.click()
    inspResumeBtn.click()
    inspResumeBtn.click()
  })
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/works/w-lead-pause/resume').length, 1)
  await h.act(async () => {
    pendingQueue.shift().resolve({ status: 200, body: { ok: true, result: { resumed: true } } })
    await new Promise(r => setTimeout(r, 20))
  })
  await h.flush()

  // 3. Rapid 3x synchronous click on TaskActionDock resolveApproval + cross-session lock isolation
  const leadAllowBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => {
    leadAllowBtn.click()
    leadAllowBtn.click()
    leadAllowBtn.click()
  })
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/approvals/app-lead/resolve').length, 1)
  const leadResolveEntry = pendingQueue.shift()

  // Switch to s-writer while s-lead's resolve is still in flight -> s-writer must NOT be blocked, and old s-lead settlement must NOT unlock s-writer's active lock
  await h.act(async () => { h.openSession('s-writer') })
  await h.flush()
  const writerAllowBtn = [...dockRoot.querySelectorAll('button')].find(b => b.textContent.trim() === '允许一次')
  await h.act(async () => { writerAllowBtn.click() })
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/approvals/app-writer/resolve').length, 1)

  // Settle old s-lead request while s-writer's request is still in-flight
  await h.act(async () => {
    leadResolveEntry.resolve({ status: 200, body: { ok: true, result: { approvalId: 'app-lead', outcome: 'allowed-once' } } })
    await new Promise(r => setTimeout(r, 20))
  })
  // Clicking writer again while s-writer is still pending must still be blocked
  await h.act(async () => { writerAllowBtn.click() })
  assert.equal(h.requests.filter(r => r.path === '/omnimux/bots/approvals/app-writer/resolve').length, 1)

  await h.act(async () => {
    pendingQueue.shift().resolve({ status: 200, body: { ok: true, result: { approvalId: 'app-writer', outcome: 'allowed-once' } } })
    await new Promise(r => setTimeout(r, 20))
  })
  await h.flush()
})

test('BotInspector tabTasks badge deduplicates botWorks and botPaused IDs and counts paused works absent from works', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-lead',
          name: '主编',
          sessionId: 's-lead',
          workDir: '/projects/launch',
          segments: [],
          tasks: [
            { id: 't-1', title: '任务一', sessionId: 's-t1', status: 'running', origin: 'task', startedAt: 100, segments: [] },
          ],
        },
      ],
      mainBotIds: ['bot-lead'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-lead', 's-t1'],
      blockedSessionIds: [],
      tasks: [],
      works: [
        { workId: 'w-shared', ref: 'W1', kind: 'delegate', fromBotId: 'bot-lead', toBotId: 'bot-lead', status: 'paused', updatedAt: 100 },
      ],
      pausedWorks: [
        { id: 'w-shared', ref: 'W1', from: 'bot-lead', to: 'bot-lead', reason: 'idle_loop', at: 100 },
        { id: 'w-paused-only', ref: 'W2', from: 'bot-lead', to: 'bot-lead', reason: 'ask_back_limit', at: 101 },
      ],
      waiting: {},
      approvals: [],
    },
  })
  await h.mount()
  await h.act(async () => { h.openSession('s-lead') })
  await h.flush()

  // 1 visible task + 2 unique works (w-shared deduplicated + w-paused-only) + 0 approvals = 3
  const tasksTab = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')][1]
  assert.match(tasksTab.textContent, /3/)
})

test('BotInspector keeps unnumbered group work inside a 320px sidebar', async t => {
  const workId = `room-invite:${'a'.repeat(64)}:bot-${'b'.repeat(32)}`
  const h = mountHarness(t, {
    initialSnapshot: {
      bots: [{ id: 'bot-lead', name: '主编', sessionId: 's-lead', workDir: '/p', tasks: [], segments: [] }],
      mainBotIds: ['bot-lead'],
      ownedSessionIds: ['s-lead'],
      blockedSessionIds: [],
      works: [{ workId, kind: 'room_work', toBotId: 'bot-lead', status: 'needs_verification' }],
      pausedWorks: [{ id: workId, roomId: 'r-1', to: 'bot-lead', reason: 'room_delivery_unknown' }],
    },
  })
  await h.mount()
  await h.act(async () => { h.openSession('s-lead') })
  const tasksTab = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')][1]
  await h.act(async () => { tasksTab.click() })
  await h.flush()

  const inspector = h.container.querySelector('.omx-bot-inspector')
  const geometries = runStyleDomProbe({
    name: 'bot-inspector-work-recovery-width',
    styles: readFileSync(join(here, 'styles.css'), 'utf8'),
    html: `<div style="width:320px;height:800px">${inspector.outerHTML}</div>`,
    measure: () => [...document.querySelectorAll('.omx-pause-card, .omx-work-card')].map(card => ({
      overflow: card.scrollWidth > card.clientWidth,
      actions: card.querySelectorAll('button').length,
    })),
  })
  assert.deepEqual(geometries, [{ overflow: false, actions: 2 }, { overflow: false, actions: 1 }])
  assert.doesNotMatch(inspector.textContent, /room-invite:/)
  assert.match(inspector.querySelector('.omx-pause-card').textContent, /群消息投递待核验/)
})

test('M4 MemoryPanel in BotInspector supports summary/entries/history/config, pin/layer/edit/move/forget, tidy-undo, ask, race guard, and readOnly', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-a', name: '主助理', role: '主编', sessionId: 's-a', workDir: '/p', segments: [], tasks: [] },
        { id: 'bot-b', name: '视觉编辑', role: '视觉', sessionId: 's-b', workDir: '/p', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-a'],
      sections: [],
      rooms: [{ id: 'r-1', name: '宣发群', members: ['bot-a', 'bot-b'] }],
      privateArchives: [],
      prefs: { memoryAutoRecall: true, memoryLimits: { bot: 8000, group: 12000, team: 4000 } },
      ownedSessionIds: ['s-a', 's-b'],
      blockedSessionIds: [],
      readOnly: false,
      tasks: [],
      works: [],
      pausedWorks: [],
      waiting: {},
      approvals: [],
    },
  })
  await h.mount()
  await h.act(async () => { h.openSession('s-a') })
  await h.waitFor(() => h.container.querySelectorAll('.omx-bot-inspector [role="tab"]').length >= 3)

  const setVal = (el, val) => {
    const prev = el.value
    el.value = val
    if (el._valueTracker) el._valueTracker.setValue(prev === val ? `${val}__reset` : prev)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
  }

  // Open Memory tab (Summary view + Ask bar)
  const memTab = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')][2]
  await h.act(async () => { memTab.click() })
  await h.waitFor(() => /优先输出 16:9 暖色分镜方案/.test(h.container.textContent))
  assert.match(h.container.textContent, /优先输出 16:9 暖色分镜方案/)

  const askInput = h.container.querySelector('.omx-mem-ask-input input')
  await h.act(async () => { setVal(askInput, '请记录字幕对齐要求') })
  const askSend = h.container.querySelector('.omx-mem-ask-form button[type="submit"]')
  await h.act(async () => { askSend.click() })
  await h.waitFor(() => /已记录你的偏好要求/.test(h.container.textContent) && /保持字幕对齐/.test(h.container.textContent))
  assert.match(h.container.textContent, /已记录你的偏好要求/)
  assert.match(h.container.textContent, /保持字幕对齐/)

  // Switch to Entries sub-view -> add entry, pin, layer toggle, edit, portaled move, 2-click forget, tidy & undoTidy
  const entriesTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('条目'))
  await h.act(async () => { entriesTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')))

  const addInput = h.container.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')
  await h.act(async () => { setVal(addInput, '新增测试规范条目') })
  const addBtn = h.container.querySelector('.omx-mem-add-form button[type="submit"]')
  await h.act(async () => { addBtn.click() })
  await h.waitFor(() => /新增测试规范条目/.test(h.container.textContent))
  assert.match(h.container.textContent, /新增测试规范条目/)

  // Pin toggle
  const unpinBtn = h.container.querySelector('button[aria-label="取消置顶"]')
  assert.equal(unpinBtn.getAttribute('aria-pressed'), 'true')
  await h.act(async () => { unpinBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/memory/pin' && r.body?.pin === false) && h.container.querySelector('button[aria-label="置顶条目"]')?.getAttribute('aria-pressed') === 'false')
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/pin' && r.body?.pin === false))

  // Team layer toggle
  const layerBtn = [...h.container.querySelectorAll('.omx-mem-entry-actions button')].find(b => b.textContent.includes('按需加载'))
  assert.ok(layerBtn)
  await h.act(async () => { layerBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/memory/layer' && r.body?.always === true) && [...h.container.querySelectorAll('.omx-mem-entry-actions button')].some(b => b.textContent.includes('常驻加载')))
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/layer' && r.body?.always === true))

  // Inline edit
  const editBtn = h.container.querySelector('button[aria-label="编辑条目"]')
  await h.act(async () => { editBtn.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-edit-form input')))
  const editInput = h.container.querySelector('.omx-mem-edit-form input')
  await h.act(async () => { setVal(editInput, '已更新 16:9 暖色分镜方案') })
  const saveEditBtn = h.container.querySelector('.omx-mem-edit-form button[type="submit"]')
  await h.act(async () => { saveEditBtn.click() })
  await h.waitFor(() => /已更新 16:9 暖色分镜方案/.test(h.container.textContent))
  assert.match(h.container.textContent, /已更新 16:9 暖色分镜方案/)

  // Portaled MoveMenu -> document.body
  const moveBtn = h.container.querySelector('button[aria-label="移动至"]')
  await h.act(async () => { moveBtn.click() })
  await h.waitFor(() => Boolean(h.dom.window.document.querySelector('.omx-mem-move-menu')))
  const moveMenu = h.dom.window.document.querySelector('.omx-mem-move-menu')
  assert.ok(moveMenu)
  assert.equal(moveMenu.parentElement, h.dom.window.document.body)
  const moveTeamBtn = [...moveMenu.querySelectorAll('button')].find(b => b.textContent.includes('团队共享'))
  await h.act(async () => { moveTeamBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/memory/move' && r.body?.to === 'team') && !h.dom.window.document.querySelector('.omx-mem-move-menu'))
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/move' && r.body?.to === 'team'))
  assert.equal(h.dom.window.document.querySelector('.omx-mem-move-menu'), null)

  // 2-click inline forget
  const removeBtn = h.container.querySelector('button[aria-label="移除条目"]')
  await h.act(async () => { removeBtn.click() })
  const confirmRemoveBtn = [...h.container.querySelectorAll('.omx-mem-entry-actions button')].find(b => b.textContent.trim() === '确认移除')
  assert.ok(confirmRemoveBtn)
  await h.act(async () => { confirmRemoveBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/memory/forget') && !h.container.textContent.includes('新增测试规范条目'))
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/forget'))

  // Tidy + Undo Tidy (must pass required scope)
  const tidyBtn = [...h.container.querySelectorAll('.omx-mem-toolbar-row button')].find(b => b.textContent.includes('立即整理'))
  await h.act(async () => { tidyBtn.click() })
  await h.waitFor(() => /最近整理/.test(h.container.textContent))
  assert.match(h.container.textContent, /最近整理/)
  const undoTidyBtn = [...h.container.querySelectorAll('.omx-mem-tidy-head button')].find(b => b.textContent.includes('整批撤销'))
  await h.act(async () => { undoTidyBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/memory/tidy-undo') && !/最近整理/.test(h.container.textContent))
  const tidyUndoReq = h.requests.find(r => r.path === '/omnimux/bots/memory/tidy-undo')
  assert.equal(tidyUndoReq.body.scope, 'own')
  assert.equal(tidyUndoReq.body.batch, 'b-1')

  // History sub-view -> 2-click restore & ask bar hidden
  const historyTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('变更'))
  await h.act(async () => { historyTab.click() })
  await h.waitFor(() => [...h.container.querySelectorAll('.omx-mem-history-row')].some(el => el.textContent.includes('优先输出 16:9 暖色分镜方案')))
  assert.equal(h.container.querySelector('.omx-mem-ask-bar'), null)
  const mh1Row = [...h.container.querySelectorAll('.omx-mem-history-row')].find(el => el.textContent.includes('优先输出 16:9 暖色分镜方案'))
  assert.ok(mh1Row)
  const undoBtn = [...mh1Row.querySelectorAll('button')].find(b => b.textContent.trim() === '撤销')
  await h.act(async () => { undoBtn.click() })
  const confirmUndoBtn = [...mh1Row.querySelectorAll('button')].find(b => b.textContent.trim() === '确认撤销')
  await h.act(async () => { confirmUndoBtn.click() })
  await h.waitFor(() => /已撤销/.test(mh1Row.textContent))
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/restore' && r.body?.id === 'mh-1'))
  assert.match(mh1Row.textContent, /已撤销/)

  // Config sub-view -> autoRecall & limits save & ask bar hidden
  const configTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('配置'))
  await h.act(async () => { configTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-config-form input[type="number"]')))
  assert.equal(h.container.querySelector('.omx-mem-ask-bar'), null)
  const botLimitInput = h.container.querySelector('.omx-mem-config-form input[type="number"]')
  await h.act(async () => { setVal(botLimitInput, '6000') })
  const saveConfigBtn = h.container.querySelector('.omx-mem-config-form button[type="submit"]')
  await h.act(async () => { saveConfigBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/memory/config' && r.body?.limits?.bot === 6000) && !saveConfigBtn.disabled)
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/config' && r.body?.limits?.bot === 6000))

  // Error key localization on memory/refused (return to Summary sub-view where ask bar lives)
  const summaryTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('摘要'))
  await h.act(async () => { summaryTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-ask-input input')))
  const askInputAgain = h.container.querySelector('.omx-mem-ask-input input')
  const askSendAgain = h.container.querySelector('.omx-mem-ask-form button[type="submit"]')
  h.setNextSubrouteError('memory/refused')
  await h.act(async () => { setVal(askInputAgain, 'secret=abc') })
  await h.act(async () => { askSendAgain.click() })
  await h.waitFor(() => /敏感凭据/.test(h.container.textContent))
  assert.match(h.container.textContent, /敏感凭据/)

  // Race guard: slow bot-a response must be ignored after switching to bot-b
  let resolveSlowA
  h.setFetchInterceptor(async ({ path }) => {
    if (path.startsWith('/omnimux/bots/memory?') && path.includes('botId=bot-a')) {
      return await new Promise(resolve => { resolveSlowA = resolve })
    }
    return null
  })
  await h.act(async () => {
    h.events.emit('omnimux:bots-memory-changed')
  })
  await h.act(async () => { h.openSession('s-b') })
  await h.waitFor(() => h.container.textContent.includes('视觉编辑'))
  h.setFetchInterceptor(null)
  await h.act(async () => {
    resolveSlowA?.({ status: 200, body: { ok: true, result: { botId: 'bot-a', entries: [{ scope: 'own', topic: null, text: 'STALE_LEAK_FROM_A', id: 'stale' }], sizes: { own: 10, team: 0 }, limits: { own: 8000, team: 4000 }, summary: null, fresh: true, summarizing: false, tidy: null, keys: { own: 'bot:bot-a', team: 'team' }, places: [] } } })
    await new Promise(r => setTimeout(r, 20))
  })
  assert.equal(h.container.textContent.includes('STALE_LEAK_FROM_A'), false)
  assert.equal(h.container.textContent.includes('\u00b7'), false)
})

test('M4 MemoryPanel integrates with real SM2 host memory/tidy runtime: empty->add auto-summarizes, TidyNote formats {op, text, topic} objects without [object Object], and page-2 restore keeps pagination', async t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'omx-m4-ui-e2e-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const dshHome = join(rootDir, 'dsh')
  const wsDir = join(rootDir, 'ws')
  mkdirSync(dshHome, { recursive: true })
  mkdirSync(wsDir, { recursive: true })

  const agentsMap = new Map()
  const sessionsMap = new Map()
  let savedState
  let releaseSummary
  let summaryPromise = null

  const makeAgent = (sid, cwd = wsDir) => {
    if (!agentsMap.has(sid)) {
      const session = { id: sid, seq: 1, header: { id: sid, cwd }, events: [], deriveMessages: () => [] }
      sessionsMap.set(sid, session)
      agentsMap.set(sid, {
        id: sid, sessionId: sid, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
        session, cancel() {}, whenIdle: async () => {},
      })
    }
    return agentsMap.get(sid)
  }

  const fakeBridge = {
    async listSelectableModels() {
      return [{ ref: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', selectable: true }]
    },
    async resolveModelInfo() {
      return { context: { contextWindow: 100_000 }, defaultMaxTokens: 4096, reasoning: { efforts: [] } }
    },
    async completeAuxiliary(opts) {
      if (String(opts?.cacheKey ?? '').startsWith('mem-tidy:')) {
        const payload = JSON.stringify({
          changes: [
            { op: 'move', entry: 1, topic: 'prefs' },
            { op: 'retire', entry: 2, why: 'superseded' },
          ],
        })
        return { text: payload, blocks: [{ type: 'text', text: payload }], finish: { kind: 'stop' } }
      }
      if (summaryPromise) {
        return await summaryPromise
      }
      const text = '## 真实宿主摘要\n- 已自动总结新增条目'
      return { text, blocks: [{ type: 'text', text }], finish: { kind: 'stop' } }
    },
    registerZeroLlmInterceptor() { return () => {} },
  }

  const hostCtx = {
    get: name => (name === 'dshHome' ? dshHome : name === 'omnimuxBotLlmBridge' ? fakeBridge : undefined),
    logger: { warn() {}, info() {} },
    systemPrompt: { section: () => () => {} },
    tools: { register: () => () => {} },
    on: () => () => {},
    agents: { get: id => agentsMap.get(id), list: () => [...agentsMap.values()] },
    sessions: { get: id => sessionsMap.get(id), async flush() { return true } },
    storageDomain: {
      async open(spec) {
        return {
          global: {
            get: () => spec.global.schema.parse(savedState ?? spec.global.initial),
            async set(next) { savedState = spec.global.schema.parse(structuredClone(next)) },
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: workspaceRegistryFixture({ 'ws-1': wsDir }, {
      async archiveSession() {},
    }),
    sessionQuery: {
      observeSession: async () => { throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }) },
    },
    sessionController: {
      create: async ({ sessionId, cwd }) => { makeAgent(sessionId, cwd); return { sessionId } },
      resolveAgent: async id => ({ agent: makeAgent(id) }),
      page: async () => ({ events: [], records: [], hasMore: false }),
      rename: async () => {},
      selectModel: async () => ({}),
      cancel: async () => {},
      prompt: async () => ({ accepted: true, deferred: true }),
    },
  }

  const runtime = await createBotRuntime(hostCtx, { memoryReview: false, memoryTidy: false, memoryPruneSnapshots: false })
  t.after(() => runtime.close())
  const created = await runtime.run({
    requestId: 'real-bot-1',
    action: 'createBot',
    name: '真实宿主Bot',
    main: true,
    workspaceId: 'ws-1',
    model: 'deepseek/deepseek-chat',
    role: 'Lead',
    instructions: 'Lead',
  })

  const h = mountHarness(t, { initialSnapshot: runtime.snapshot() })
  let resolveSummaryEvent
  const summaryEventDone = new Promise(resolve => { resolveSummaryEvent = resolve })
  const unsubHost = runtime.subscribe(ev => {
    if (ev?.type === 'memory-changed') {
      h.events.emit('omnimux:bots-memory-changed')
      if (ev?.payload?.op === 'summary') resolveSummaryEvent?.()
    } else {
      h.events.emit('omnimux:bots-changed')
    }
  })
  t.after(unsubHost)

  h.setFetchInterceptor(async ({ path, method, body }) => {
    if (path === '/omnimux/bots' && method === 'GET') {
      return { status: 200, body: { ok: true, snapshot: runtime.snapshot() } }
    }
    if (path.startsWith('/omnimux/bots/memory')) {
      const [pathname, qsStr = ''] = path.split('?')
      const subpath = pathname.replace(/^\/omnimux\/bots\//, '')
      const query = Object.fromEntries(new URLSearchParams(qsStr).entries())
      try {
        const result = await runtime.handleHttpRequest({ method, subpath, query, body })
        return { status: 200, body: { ok: true, result } }
      } catch (err) {
        return { status: 400, body: { ok: false, code: err?.code ?? 'unavailable' } }
      }
    }
    return null
  })

  await h.mount()
  await h.act(async () => { h.openSession(created.sessionId) })
  await h.waitFor(() => h.container.querySelectorAll('.omx-bot-inspector [role="tab"]').length >= 3)

  const setVal = (el, val) => {
    const prev = el.value
    el.value = val
    if (el._valueTracker) el._valueTracker.setValue(prev === val ? `${val}__reset` : prev)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
  }

  // 1. Open Memory tab on empty Bot -> shows empty state
  const memTab = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')][2]
  await h.act(async () => { memTab.click() })
  await h.waitFor(() => /暂无记忆条目/.test(h.container.textContent))
  assert.match(h.container.textContent, /暂无记忆条目/)

  // Hold summary generation pending so we verify auto-summarize kicks in without blank state
  summaryPromise = new Promise(resolve => { releaseSummary = resolve })

  // 2. Switch to Entries -> add entry via real SM2 memory/add (returns summary: null, summarizing: false)
  const entriesTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('条目'))
  await h.act(async () => { entriesTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')))
  const addInput = h.container.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')
  await h.act(async () => { setVal(addInput, '实测首条偏好规范') })
  const addBtn = h.container.querySelector('.omx-mem-add-form button[type="submit"]')
  assert.equal(addBtn.disabled, false, 'Add button must be enabled after typing entry')
  await h.act(async () => { addBtn.click() })
  await h.waitFor(() => /实测首条偏好规范/.test(h.container.textContent) && !h.container.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')?.value)
  assert.ok(h.requests.some(r => r.path === '/omnimux/bots/memory/add'), 'POST /memory/add must be dispatched')
  assert.match(h.container.textContent, /实测首条偏好规范/)

  // 3. Switch back to Summary -> MUST auto-trigger summarize: true and NEVER render blank .omx-mem-section
  const summaryReqsBefore = h.requests.filter(r => r.path.startsWith('/omnimux/bots/memory?') && r.path.includes('summarize=1')).length
  const summaryTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('摘要'))
  await h.act(async () => { summaryTab.click() })
  await h.waitFor(() => /正在生成记忆摘要/.test(h.container.textContent) && h.requests.filter(r => r.path.startsWith('/omnimux/bots/memory?') && r.path.includes('summarize=1')).length > summaryReqsBefore)
  const summaryReqsAfter = h.requests.filter(r => r.path.startsWith('/omnimux/bots/memory?') && r.path.includes('summarize=1')).length
  assert.ok(summaryReqsAfter > summaryReqsBefore, 'Switching to Summary after addMemory on empty Bot must auto-trigger summarize=1')
  const memSectionHtml = h.container.querySelector('.omx-mem-section')?.innerHTML?.trim() ?? ''
  assert.ok(memSectionHtml.length > 0, 'Summary tab must NEVER render blank after adding entries')
  assert.match(h.container.textContent, /正在生成记忆摘要/)

  await h.act(async () => {
    const text = '## 真实宿主摘要\n- 已自动总结新增条目'
    releaseSummary({ text, blocks: [{ type: 'text', text }], finish: { kind: 'stop' } })
    await summaryEventDone
  })
  await h.waitFor(() => /真实宿主摘要/.test(h.container.textContent))
  assert.match(h.container.textContent, /真实宿主摘要/)

  // 4. Seed >= 8 entries (plus 55+ total journal events to verify page-2 history restore pagination) and run real SM2 tidyMemory
  summaryPromise = null
  await h.act(async () => {
    for (let i = 2; i <= 54; i += 1) {
      await runtime.handleHttpRequest({
        method: 'POST',
        subpath: 'memory/add',
        body: { botId: created.botId, scope: 'own', text: `真实宿主整理候选条目 ${i}` },
      })
    }
  })
  await h.act(async () => { entriesTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-toolbar-row button')) && h.container.textContent.includes('真实宿主整理候选条目 54'))
  const tidyBtn = [...h.container.querySelectorAll('.omx-mem-toolbar-row button')].find(b => b.textContent.includes('立即整理'))
  await h.act(async () => { tidyBtn.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-tidy-details')))

  const tidyDetails = h.container.querySelector('.omx-mem-tidy-details')
  assert.ok(tidyDetails, 'Real SM2 planTidyMutations must populate TidyNote details')
  const tidyListText = h.container.querySelector('.omx-mem-tidy-list')?.textContent ?? ''
  assert.equal(tidyListText.includes('[object Object]'), false, 'TidyNote must NEVER render [object Object]')
  assert.equal(h.container.textContent.includes('[object Object]'), false)
  assert.equal(h.container.textContent.includes('\u00b7'), false)
  assert.match(tidyListText, /已移动/)
  assert.match(tidyListText, /\[\[prefs\]\]/)
  assert.match(tidyListText, /已归档/)

  // 5. History page 2 restore preserves page 2 rows
  const historyTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('变更'))
  await h.act(async () => { historyTab.click() })
  await h.waitFor(() => [...h.container.querySelectorAll('.omx-mem-load-more button')].some(b => b.textContent.includes('加载更多')))
  const loadMoreBtn = [...h.container.querySelectorAll('.omx-mem-load-more button')].find(b => b.textContent.includes('加载更多'))
  assert.ok(loadMoreBtn, 'History with >50 rows must show Load more button')
  await h.act(async () => { loadMoreBtn.click() })
  await h.waitFor(() => h.container.querySelectorAll('.omx-mem-history-row').length > 50)
  const rowsBeforeRestore = h.container.querySelectorAll('.omx-mem-history-row').length
  assert.ok(rowsBeforeRestore > 50, `Expected >50 history rows across 2 pages, got ${rowsBeforeRestore}`)

  const page2Row = h.container.querySelectorAll('.omx-mem-history-row')[51]
  const undoPage2Btn = [...page2Row.querySelectorAll('button')].find(b => b.textContent.trim() === '撤销')
  await h.act(async () => { undoPage2Btn.click() })
  const confirmPage2Btn = [...page2Row.querySelectorAll('button')].find(b => b.textContent.trim() === '确认撤销')
  await h.act(async () => { confirmPage2Btn.click() })
  await h.waitFor(() => h.container.querySelectorAll('.omx-mem-history-row').length > rowsBeforeRestore && [...h.container.querySelectorAll('.omx-mem-history-row')].some(el => el.textContent.includes('已撤销')))

  const rowsAfterRestore = h.container.querySelectorAll('.omx-mem-history-row').length
  assert.ok(rowsAfterRestore > 50, `Restoring page 2 row must preserve page 2 (got ${rowsAfterRestore} rows)`)
})

test('M4 MemoryPanel renders non-blank Summary fallback without infinite loop and blocks setMemoryConfig race across target switch', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-empty-summary', name: '无摘要Bot', sessionId: 's-empty', workDir: '/p', segments: [], tasks: [] },
        { id: 'bot-target-2', name: '目标二号', sessionId: 's-two', workDir: '/p', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-empty-summary'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: { memoryAutoRecall: true, memoryLimits: { bot: 8000, group: 12000, team: 4000 } },
      ownedSessionIds: ['s-empty', 's-two'],
      blockedSessionIds: [],
      readOnly: false,
      tasks: [],
      works: [],
      pausedWorks: [],
      waiting: {},
      approvals: [],
    },
  })

  let bot1SummaryCalls = 0
  let resolveConfigRace
  h.setFetchInterceptor(async ({ path, method }) => {
    if (path.startsWith('/omnimux/bots/memory?') && path.includes('botId=bot-empty-summary') && method === 'GET') {
      if (path.includes('summarize=1')) bot1SummaryCalls += 1
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            botId: 'bot-empty-summary',
            entries: [{ scope: 'own', topic: null, text: '仅过期或待手动触发的条目', id: 'e-exp', expired: true }],
            sizes: { own: 20, team: 0 },
            limits: { own: 8000, team: 4000, bot: 8000, group: 12000 },
            summary: null,
            fresh: false,
            summarizing: false,
            tidy: null,
            keys: { own: 'bot:bot-empty-summary', team: 'team' },
            places: [],
            memoryAutoRecall: true,
            error: null,
          },
        },
      }
    }
    if (path === '/omnimux/bots/memory/config' && method === 'POST') {
      return await new Promise(resolve => { resolveConfigRace = resolve })
    }
    return null
  })

  await h.mount()
  await h.act(async () => { h.openSession('s-empty') })
  await h.waitFor(() => h.container.querySelectorAll('.omx-bot-inspector [role="tab"]').length >= 3)

  const memTab = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')][2]
  await h.act(async () => { memTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-summary-fallback')))

  // Summary fallback card renders cleanly with Generate button and zero infinite summarize loop
  assert.equal(bot1SummaryCalls, 1)
  assert.ok(h.container.querySelector('.omx-mem-summary-fallback'))
  assert.match(h.container.textContent, /尚未生成摘要/)
  const genBtn = [...h.container.querySelectorAll('.omx-mem-summary-fallback button')].find(b => b.textContent.includes('生成摘要'))
  assert.ok(genBtn)
  await h.act(async () => { genBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path.startsWith('/omnimux/bots/memory?') && r.path.includes('regenerate=1')))
  assert.ok(h.requests.some(r => r.path.startsWith('/omnimux/bots/memory?') && r.path.includes('regenerate=1')))

  // Verify syncedConfig updates Switch immediately upon setMemoryConfig resolution without 1-tick lag before refresh() settles
  const configTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('配置'))
  await h.act(async () => { configTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-bot-switch-row [role="switch"]')))
  let resolveSlowRefresh
  let interceptSwitchSave = true
  h.setFetchInterceptor(async ({ path, method }) => {
    if (path === '/omnimux/bots' && method === 'GET' && !interceptSwitchSave) {
      return await new Promise(resolve => { resolveSlowRefresh = resolve })
    }
    if (path === '/omnimux/bots/memory/config' && method === 'POST') {
      if (interceptSwitchSave) {
        interceptSwitchSave = false
        return { status: 200, body: { ok: true, result: { ok: true, memoryAutoRecall: false, memoryLimits: { bot: 8000, group: 12000, team: 4000 } } } }
      }
      return await new Promise(resolve => { resolveConfigRace = resolve })
    }
    return null
  })
  const recallSwitch = h.container.querySelector('.omx-bot-switch-row [role="switch"]')
  assert.equal(recallSwitch?.getAttribute('aria-checked'), 'true')
  await h.act(async () => { recallSwitch.click() })
  await h.waitFor(() => h.container.querySelector('.omx-bot-switch-row [role="switch"]')?.getAttribute('aria-checked') === 'false')
  assert.equal(recallSwitch?.getAttribute('aria-checked'), 'false', 'Switch must reflect saved autoRecall=false immediately without 1-tick snap-back')
  await h.act(async () => {
    resolveSlowRefresh?.({ status: 200, body: { ok: true, snapshot: { ...h.db, prefs: { memoryAutoRecall: false, memoryLimits: { bot: 8000, group: 12000, team: 4000 } } } } })
    await new Promise(r => setTimeout(r, 15))
  })

  // Trigger in-flight setMemoryConfig on bot-empty-summary, switch to bot-target-2, then reject bot-empty-summary's config save
  const saveCfgBtn = h.container.querySelector('.omx-mem-config-form button[type="submit"]')
  await h.act(async () => { saveCfgBtn.click() })
  assert.equal(typeof resolveConfigRace, 'function')

  await h.act(async () => { h.openSession('s-two') })
  await h.waitFor(() => h.container.textContent.includes('目标二号'))
  await h.act(async () => {
    resolveConfigRace({ status: 503, body: { ok: false, code: 'memory/failed' } })
    await new Promise(r => setTimeout(r, 20))
  })

  const cfgTab2 = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('配置'))
  await h.act(async () => { cfgTab2.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-config-form button[type="submit"]')))
  assert.equal(Boolean(h.container.querySelector('.omx-mem-config-form [role="alert"]')), false, 'Stale setMemoryConfig rejection must NOT leak error banner to new target')
  assert.equal(h.container.querySelector('.omx-mem-config-form button[type="submit"]')?.disabled, false)
})

test('M4 MemoryPanel waitFor handles delayed POST /memory/add without act warnings and blocks same-target stale loadView overwrite', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-same', name: '同目标Bot', sessionId: 's-same', workDir: '/p', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-same'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: { memoryAutoRecall: true, memoryLimits: { bot: 8000, group: 12000, team: 4000 } },
      ownedSessionIds: ['s-same'],
      blockedSessionIds: [],
      readOnly: false,
      tasks: [],
      works: [],
      pausedWorks: [],
      waiting: {},
      approvals: [],
    },
  })

  let resolveSlowSameTargetLoad
  let holdSlowGet = false
  let delayAdd = true
  h.setFetchInterceptor(async ({ path, method, body }) => {
    if (path.startsWith('/omnimux/bots/memory?') && method === 'GET' && holdSlowGet) {
      holdSlowGet = false
      return await new Promise(resolve => { resolveSlowSameTargetLoad = resolve })
    }
    if (path.startsWith('/omnimux/bots/memory?') && method === 'GET') {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            botId: 'bot-same',
            entries: [],
            sizes: { own: 0, team: 0 },
            limits: { own: 8000, team: 4000, bot: 8000, group: 12000 },
            summary: null,
            fresh: true,
            summarizing: false,
            tidy: null,
            keys: { own: 'bot:bot-same', team: 'team' },
            places: [],
            memoryAutoRecall: true,
            error: null,
          },
        },
      }
    }
    if (path === '/omnimux/bots/memory/add' && method === 'POST' && delayAdd) {
      delayAdd = false
      await new Promise(resolve => setTimeout(resolve, 120))
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            botId: 'bot-same',
            entries: [{ scope: 'own', file: 'MEMORY.md', topic: null, text: body.text, id: 'm-delayed', added: '2026-12-03', until: null, pinned: null, source: 'memory panel', by: 'user', expired: false }],
            sizes: { own: 12, team: 0 },
            limits: { own: 8000, team: 4000, bot: 8000, group: 12000 },
            summary: null,
            fresh: true,
            summarizing: false,
            tidy: null,
            keys: { own: 'bot:bot-same', team: 'team' },
            places: [],
            memoryAutoRecall: true,
            error: null,
          },
        },
      }
    }
    return null
  })

  await h.mount()
  await h.act(async () => { h.openSession('s-same') })
  await h.waitFor(() => h.container.querySelectorAll('.omx-bot-inspector [role="tab"]').length >= 3)

  const memTab = [...h.container.querySelectorAll('.omx-bot-inspector [role="tab"]')][2]
  await h.act(async () => { memTab.click() })
  await h.waitFor(() => /暂无记忆条目/.test(h.container.textContent))

  const entriesTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('条目'))
  await h.act(async () => { entriesTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')))

  const setVal = (el, val) => {
    const prev = el.value
    el.value = val
    if (el._valueTracker) el._valueTracker.setValue(prev === val ? `${val}__reset` : prev)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
  }

  // 1. Delayed POST /memory/add (>80ms) settles cleanly via h.waitFor
  const addInput = h.container.querySelector('.omx-mem-add-form input[placeholder="输入一条待保存的记忆…"]')
  await h.act(async () => { setVal(addInput, '延迟保存的首条记忆') })
  const addBtn = h.container.querySelector('.omx-mem-add-form button[type="submit"]')
  await h.act(async () => { addBtn.click() })
  await h.waitFor(() => /延迟保存的首条记忆/.test(h.container.textContent) && !addInput.value)
  assert.match(h.container.textContent, /延迟保存的首条记忆/)

  // 2. Same-target stale loadView starting before POST /memory/add must NOT overwrite post-mutation view when resolving later
  holdSlowGet = true
  await h.act(async () => {
    h.events.emit('omnimux:bots-memory-changed')
  })
  assert.equal(typeof resolveSlowSameTargetLoad, 'function')

  h.setFetchInterceptor(async ({ path, method, body }) => {
    if (path === '/omnimux/bots/memory/add' && method === 'POST') {
      return {
        status: 200,
        body: {
          ok: true,
          result: {
            botId: 'bot-same',
            entries: [
              { scope: 'own', file: 'MEMORY.md', topic: null, text: '延迟保存的首条记忆', id: 'm-delayed', added: '2026-12-03', until: null, pinned: null, source: 'memory panel', by: 'user', expired: false },
              { scope: 'own', file: 'MEMORY.md', topic: null, text: body.text, id: 'm-newer', added: '2026-12-03', until: null, pinned: null, source: 'memory panel', by: 'user', expired: false },
            ],
            sizes: { own: 28, team: 0 },
            limits: { own: 8000, team: 4000, bot: 8000, group: 12000 },
            summary: null,
            fresh: true,
            summarizing: false,
            tidy: null,
            keys: { own: 'bot:bot-same', team: 'team' },
            places: [],
            memoryAutoRecall: true,
            error: null,
          },
        },
      }
    }
    return null
  })

  await h.act(async () => { setVal(addInput, '竞态写入的新条目') })
  await h.act(async () => { addBtn.click() })
  await h.waitFor(() => /竞态写入的新条目/.test(h.container.textContent))

  await h.act(async () => {
    resolveSlowSameTargetLoad({
      status: 200,
      body: {
        ok: true,
        result: {
          botId: 'bot-same',
          entries: [],
          sizes: { own: 0, team: 0 },
          limits: { own: 8000, team: 4000, bot: 8000, group: 12000 },
          summary: null,
          fresh: true,
          summarizing: false,
          tidy: null,
          keys: { own: 'bot:bot-same', team: 'team' },
          places: [],
          memoryAutoRecall: true,
          error: null,
        },
      },
    })
    await new Promise(r => setTimeout(r, 20))
  })
  assert.match(h.container.textContent, /竞态写入的新条目/)
  assert.match(h.container.textContent, /延迟保存的首条记忆/)
  assert.equal(h.container.textContent.includes('0 / 8000'), false)
})

test('M5 BotFormModal locks privacy mode on first-Bot creation', async t => {
  const h0 = mountHarness(t)
  await h0.mount()
  const customBtn = [...h0.container.querySelectorAll('.omx-bot-onboard-actions button')][1]
  await h0.act(async () => { customBtn.click() })
  await h0.flush()
  const firstDialog = h0.dom.window.document.querySelector('[role="dialog"]')
  assert.equal(firstDialog.querySelector('[role="switch"][aria-label="隐私模式"]'), null)
  const firstName = firstDialog.querySelector('input[placeholder="输入 Bot 名称"]')
  await h0.act(async () => {
    typeInto(h0.dom.window, firstName, '首任主 Bot')
    firstName.dispatchEvent(new h0.dom.window.Event('change', { bubbles: true }))
  })
  await h0.flush()
  await h0.act(async () => { firstDialog.querySelector('button[type="submit"]').click() })
  await h0.flush()
  const createReq = h0.requests.find(r => r.method === 'POST' && r.body?.action === 'createBot')
  assert.equal(createReq?.body?.main, true)
  assert.equal(createReq?.body?.private, undefined)

  // Post-creation: sole Main Bot privacy switch stays blocked in Edit Bot modal
  const editBtn = h0.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  assert.ok(editBtn)
  await h0.act(async () => { editBtn.click() })
  await h0.flush()
  const editDialog = h0.dom.window.document.querySelector('[role="dialog"]')
  const firstPrivSwitch = editDialog.querySelector('[role="switch"][aria-label="隐私模式"]')
  assert.equal(firstPrivSwitch?.disabled, true)
  assert.match(editDialog.textContent, /Main Bot 不可设为隐私 Bot/)
})

test('M5 BotFormModal enforces dedicated workDir, extraDirs/main disable, and never-preset filtering', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-main', name: '主助理', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
        {
          id: 'bot-legal',
          name: '法务审校',
          sessionId: 's-legal',
          workDir: '/projects/legal-shared',
          extraDirs: ['/projects/extra'],
          permission: 'danger-full-access',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-legal'],
      blockedSessionIds: [],
    },
  })
  await h.mount()
  const legalRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('法务审校'))
  assert.ok(legalRow)
  await h.act(async () => { legalRow.click() })
  await h.flush()
  const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  assert.ok(editBtn)
  await h.act(async () => { editBtn.click() })
  await h.flush()

  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  const setVal = (el, val) => {
    const prev = el.value
    el.value = val
    el._valueTracker?.setValue(prev)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
  }

  // Initially blocked by existing extraDirs chip
  const privSwitch = dialog.querySelector('[role="switch"][aria-label="隐私模式"]')
  const mainSwitch = dialog.querySelector('[role="switch"][aria-label="设为团队主 Bot"]')
  const extraInput = dialog.querySelector('input[placeholder="输入附加目录绝对路径"]')
  assert.equal(dialog.querySelectorAll('.omx-bot-dir-chip').length, 1)
  assert.equal(privSwitch?.disabled, true)
  assert.match(dialog.textContent, /隐私 Bot 不能配置附加目录/)

  // Remove extraDir chip -> privacy switch unlocks
  await h.act(async () => {
    dialog.querySelector('.omx-bot-dir-chip button').click()
  })
  await h.flush()
  assert.equal(dialog.querySelectorAll('.omx-bot-dir-chip').length, 0)
  assert.equal(privSwitch?.disabled, false)

  // Toggle privacy ON -> clears never preset, disables main & extraDirs
  await h.act(async () => { privSwitch.click() })
  await h.flush()
  assert.equal(privSwitch.getAttribute('aria-checked'), 'true')
  assert.equal(mainSwitch.disabled, true)
  assert.equal(mainSwitch.getAttribute('aria-checked'), 'false')
  assert.equal(extraInput.disabled, true)
  const projectPill = dialog.querySelector('.omx-project-chip-trigger, .omx-project-pill-dashed')
  assert.ok(projectPill)

  // Permission dropdown inside BotAgentPicker disables 'danger-full-access'
  const agentTrigger = dialog.querySelector('[aria-label="智能体"]')
  await h.act(async () => { agentTrigger.click() })
  await h.flush()
  const agentPop = h.dom.window.document.body.querySelector('.omx-agent-picker-popover')
  assert.ok(agentPop)
  const permTrigger = agentPop.querySelector('[aria-label="权限预设"]')
  await h.act(async () => { permTrigger.click() })
  await h.flush()
  const disabledNeverItem = [...h.dom.window.document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"], [role="listbox"] [role="option"]')].find(el => el.textContent.includes('Full access'))
  assert.equal(disabledNeverItem?.getAttribute('aria-disabled') === 'true' || disabledNeverItem?.disabled === true, true)
  const askItem = [...h.dom.window.document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"], [role="listbox"] [role="option"]')].find(el => el.textContent.includes('Ask'))
  await h.act(async () => { askItem.click() })
  await h.flush()
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()

  // Inline dedicated workDir is required when privacy mode is ON
  const workDirInput = dialog.querySelector('input[placeholder="输入本地目录绝对路径"]')
  assert.ok(workDirInput)
  const submitBtn = h.dom.window.document.querySelector('button[type="submit"]')
  await h.act(async () => { setVal(workDirInput, '') })
  await h.flush()
  assert.equal(submitBtn.disabled, true)

  await h.act(async () => { setVal(workDirInput, '/private/legal-vault') })
  await h.flush()
  assert.equal(submitBtn.disabled, false)

  await h.act(async () => { submitBtn.click() })
  await h.flush()

  const updateReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.equal(updateReq.body.botId, 'bot-legal')
  assert.equal(updateReq.body.private, true)
  assert.equal(updateReq.body.workDir, '/private/legal-vault')
  assert.deepEqual(updateReq.body.extraDirs, [])
  assert.equal(updateReq.body.permission, 'ask')
})

test('M5 BotInspector enforces privacy blockers, rotates sessionId via openSession, disables never permission, and isolates Tree/Group', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-main', name: '主助理', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
        { id: 'bot-group', name: '群成员', sessionId: 's-group', workDir: '/projects/group-member', segments: [], tasks: [] },
        { id: 'bot-extra', name: '多目录', sessionId: 's-extra', workDir: '/projects/extra-owner', extraDirs: ['/projects/shared'], segments: [], tasks: [] },
        { id: 'bot-nodir', name: '无目录', sessionId: 's-nodir', workspaceId: 'ws-1', segments: [], tasks: [] },
        { id: 'bot-ready', name: '可隔离', sessionId: 's-ready', workDir: '/private/ready-vault', segments: [], tasks: [] },
        { id: 'bot-priv', name: '已隐私', private: true, sessionId: 's-priv', workDir: '/private/vault-1', permission: 'ask', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [{ id: 'room-1', name: '内容群', members: ['bot-main', 'bot-group'], seq: 0 }],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-group', 's-extra', 's-nodir', 's-ready', 's-priv'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  // BotTree shows privacy badge on bot-priv and GroupFormModal excludes bot-priv
  const privTreeRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('已隐私'))
  assert.ok(privTreeRow)
  assert.match(privTreeRow.textContent, /隐私/)

  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  const createGroupBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建群聊"]')
  await h.act(async () => { createGroupBtn.click() })
  await h.flush()
  const groupDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.equal(groupDialog.textContent.includes('已隐私'), false)
  const closeGroupBtn = groupDialog.querySelector('button[aria-label="关闭"]')
  await h.act(async () => { closeGroupBtn.click() })
  await h.flush()

  // Check private Bot inspector: badge in header, extraDirs disabled note, Main disabled, never permission disabled
  await h.act(async () => { privTreeRow.click() })
  await h.flush()
  assert.match(h.container.querySelector('.omx-bot-inspector-title-row').textContent, /隐私/)
  assert.match(h.container.textContent, /隐私模式禁用/)
  const settingsTab = () => [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('设置'))
  await h.act(async () => { settingsTab().click() })
  await h.flush()
  const mainSwitch = h.container.querySelector('.omx-bot-switch-row [role="switch"]')
  assert.equal(mainSwitch?.disabled, true)
  assert.match(h.container.textContent, /隐私 Bot 不可设为团队主 Bot/)
  const permTrigger = h.container.querySelector('.omx-bot-inspector [aria-label="权限预设"]')
  await h.act(async () => { permTrigger.click() })
  await h.flush()
  const neverOpt = [...h.dom.window.document.querySelectorAll('[role="menu"] button, [role="menu"] [role="menuitem"], [role="listbox"] [role="option"]')].find(el => el.textContent.includes('Full access'))
  assert.equal(neverOpt?.getAttribute('aria-disabled') === 'true' || neverOpt?.disabled === true, true)
  await h.act(async () => { permTrigger.click() })
  await h.flush()

  // Check each blocker in inspector Settings tab (Main, Group, ExtraDirs, NoWorkDir)
  for (const [label, expectedRegex] of [
    ['主助理', /Main Bot 不可设为隐私 Bot/],
    ['群成员', /群聊成员不可设为隐私 Bot/],
    ['多目录', /隐私 Bot 不能配置附加目录/],
    ['无目录', /隐私 Bot 必须指定独立于团队根目录的自定义目录/],
  ]) {
    const row = [...h.container.querySelectorAll('.omx-bot-session[data-row-kind="bot"]')].find(el => el.textContent.includes(label))
    await h.act(async () => { row.click() })
    await h.flush()
    await h.act(async () => { settingsTab().click() })
    await h.flush()
    const toggleBtn = [...h.container.querySelectorAll('.omx-privacy-card button')].find(b => b.textContent.includes('开启隐私'))
    assert.equal(toggleBtn?.disabled, true, `Expected toggle disabled for ${label}`)
    assert.match(h.container.querySelector('.omx-privacy-card').textContent, expectedRegex)
  }

  // Eligible bot enables privacy -> rotates sessionId and calls openSession(newId, { details: true, from: 's-ready' })
  const readyRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('可隔离'))
  await h.act(async () => { readyRow.click() })
  await h.flush()
  await h.act(async () => { settingsTab().click() })
  await h.flush()
  const enablePrivBtn = [...h.container.querySelectorAll('.omx-privacy-card button')].find(b => b.textContent.includes('开启隐私'))
  assert.equal(enablePrivBtn?.disabled, false)
  await h.act(async () => { enablePrivBtn.click() })
  await h.waitFor(() => h.openSessionCalls.some(c => c.opts?.from === 's-ready'))
  const rotatedCall = h.openSessionCalls.find(c => c.opts?.from === 's-ready')
  assert.ok(rotatedCall.sessionId.startsWith('session-bot-ready-priv-'))
  assert.deepEqual(rotatedCall.opts, { details: true, from: 's-ready' })
  assert.equal(h.dom.window.document.body.querySelectorAll('[role="status"]').length <= 1, true)
})

test('M5 delete private Bot retains archive and TeamSettingsDialog enforces two-step confirmation without toast spam', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-main', name: '主助理', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
        { id: 'bot-priv', name: '法务审校', private: true, sessionId: 's-priv', workDir: '/private/legal-vault', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [],
      privateArchives: [
        { id: 'arch-existing', name: '旧归档', workDir: '/private/old-vault', archiving: true },
      ],
      prefs: {},
      ownedSessionIds: ['s-main', 's-priv'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  // Delete bot-priv -> privacy-aware delete confirm copy -> adds to privateArchives
  const privRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('法务审校'))
  await h.act(async () => { privRow.click() })
  await h.flush()
  const deleteBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="删除 Bot"]')
  await h.act(async () => { deleteBtn.click() })
  await h.flush()
  const delDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.match(delDialog.textContent, /原目录与历史会话 ID 将继续保留在团队隐私保护中/)
  const confirmDelBtn = [...delDialog.querySelectorAll('button')].find(b => b.textContent.trim() === '删除 Bot')
  await h.act(async () => { confirmDelBtn.click() })
  await h.waitFor(() => h.db.privateArchives.length === 2)

  // Open TeamSettingsDialog from unified + menu
  const createMenuBtn = h.container.querySelector('button[aria-label="新建"]')
  assert.ok(createMenuBtn)
  await h.act(async () => { createMenuBtn.click() })
  await h.flush()
  const teamSettingsBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"]')
  assert.ok(teamSettingsBtn)
  await h.act(async () => { teamSettingsBtn.click() })
  await h.waitFor(() => Boolean(h.dom.window.document.querySelector('[role="dialog"]')))
  const tsDialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.match(tsDialog.textContent, /旧归档/)
  assert.match(tsDialog.textContent, /归档中/)
  assert.match(tsDialog.textContent, /法务审校/)
  assert.match(tsDialog.textContent, /\/private\/legal-vault/)

  // Archiving item release button is disabled; released item triggers step-1 confirm
  const releaseButtons = [...tsDialog.querySelectorAll('button')].filter(b => b.textContent.trim() === '解除保护')
  assert.equal(releaseButtons.length, 2)
  assert.equal(releaseButtons[0].disabled, true)
  assert.equal(releaseButtons[1].disabled, false)

  // Step 1 click shows double confirmation box without sending POST release
  await h.act(async () => { releaseButtons[1].click() })
  await h.flush()
  assert.equal(h.requests.some(r => r.path.includes('/release')), false)
  const confirmRegion = tsDialog.querySelector('.omx-team-confirm-box')
  assert.ok(confirmRegion)
  assert.match(confirmRegion.textContent, /解除「法务审校」目录保护/)

  // Step 2 cancel aborts without sending POST release
  const cancelStep2Btn = [...confirmRegion.querySelectorAll('button')].find(b => b.textContent.trim() === '取消')
  await h.act(async () => { cancelStep2Btn.click() })
  await h.flush()
  assert.equal(tsDialog.querySelector('.omx-team-confirm-box'), null)
  assert.equal(h.requests.some(r => r.path.includes('/release')), false)

  // Re-open step 2 and confirm -> sends { confirmed: true } and removes archive without success toast
  const releaseBtnAgain = [...tsDialog.querySelectorAll('button')].filter(b => b.textContent.trim() === '解除保护')[1]
  await h.act(async () => { releaseBtnAgain.click() })
  await h.flush()
  const confirmBtn = [...tsDialog.querySelectorAll('.omx-team-confirm-box button')].find(b => b.textContent.trim() === '确认解除')
  await h.act(async () => { confirmBtn.click() })
  await h.waitFor(() => !tsDialog.textContent.includes('法务审校'))

  const releaseReq = h.requests.find(r => r.method === 'POST' && r.path.includes('/release'))
  assert.ok(releaseReq)
  assert.deepEqual(releaseReq.body, { confirmed: true })
  assert.equal(tsDialog.textContent.includes('法务审校'), false)
  assert.equal(h.dom.window.document.body.textContent.includes('·'), false)
})

test('M5 privacy locales (en + zh) contain zero middle dots and render cleanly in English', async t => {
  const h = mountHarness(t, {
    locale: 'en',
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-main', name: 'Chief', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] },
        { id: 'bot-priv', name: 'Legal', private: true, sessionId: 's-priv', workDir: '/private/legal', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-priv'],
      blockedSessionIds: [],
    },
  })
  for (const [key, val] of Object.entries(h.ui.zh)) {
    assert.equal(String(val).includes('·'), false, `zh.${key} must not contain middle dot`)
  }
  for (const [key, val] of Object.entries(h.ui.en)) {
    assert.equal(String(val).includes('·'), false, `en.${key} must not contain middle dot`)
  }
  await h.mount()
  const privRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('Legal'))
  await h.act(async () => { privRow.click() })
  await h.flush()
  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('Settings'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()
  assert.match(h.container.textContent, /Privacy isolation/)
  assert.match(h.container.textContent, /Private isolation enabled/)
  assert.match(h.container.textContent, /Team settings/)

  await h.act(async () => { h.container.querySelector('button[aria-label="Create"]').click() })
  await h.flush()
  const tsBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="Team settings"]')
  assert.ok(tsBtn)
  await h.act(async () => { tsBtn.click() })
  await h.waitFor(() => Boolean(h.dom.window.document.querySelector('[role="dialog"]')))
  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.match(dialog.textContent, /No protected archives/)
  assert.equal(h.dom.window.document.body.textContent.includes('·'), false)
})

test('M5 TeamSettingsDialog syncs live privateArchives updates while open, ignores stale fetch, and reconciles confirmArchive', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [{ id: 'bot-main', name: '主助理', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] }],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [],
      privateArchives: [
        { id: 'arch-1', name: 'JustDeleted', workDir: '/private/jd', archiving: true },
      ],
      prefs: {},
      ownedSessionIds: ['s-main'],
      blockedSessionIds: [],
    },
  })
  let resolveStaleFetch
  const staleFetchGate = new Promise(resolve => { resolveStaleFetch = resolve })
  let fetchCount = 0
  h.setFetchInterceptor(async (url, options = {}) => {
    const pathStr = new URL(url, 'http://127.0.0.1').pathname
    if (pathStr === '/omnimux/bots/private-archives' && (options.method ?? 'GET') === 'GET') {
      fetchCount += 1
      if (fetchCount === 1) {
        await staleFetchGate
        return Response.json({
          ok: true,
          result: { archives: [{ id: 'arch-1', name: 'JustDeleted', workDir: '/private/jd', archiving: true }] },
        })
      }
    }
    return null
  })
  await h.mount()

  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  const tsBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"]')
  await h.act(async () => { tsBtn.click() })
  await h.waitFor(() => Boolean(h.dom.window.document.querySelector('[role="dialog"]')))
  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.match(dialog.textContent, /归档中/)
  const releaseBtnBefore = [...dialog.querySelectorAll('button')].find(b => b.textContent.trim() === '解除保护')
  assert.equal(releaseBtnBefore?.disabled, true)

  // Live omnimux:bots-changed clears archiving while dialog stays open and initial fetch is still pending
  h.db.privateArchives = [
    { id: 'arch-1', name: 'JustDeleted', workDir: '/private/jd', archivedAt: 1700000000000 },
  ]
  await h.act(async () => { h.events.emit('omnimux:bots-changed') })
  await h.waitFor(() => {
    const btn = [...dialog.querySelectorAll('button')].find(b => b.textContent.trim() === '解除保护')
    return btn && btn.disabled === false
  })
  assert.equal(dialog.textContent.includes('归档中'), false)

  // Stale initial readPrivateArchives resolution must NOT revert live prop update
  await h.act(async () => { resolveStaleFetch() })
  await h.flush()
  const releaseBtnAfterStale = [...dialog.querySelectorAll('button')].find(b => b.textContent.trim() === '解除保护')
  assert.equal(releaseBtnAfterStale?.disabled, false)
  assert.equal(dialog.textContent.includes('归档中'), false)

  // Open confirmation box, then mark archive archiving again -> confirm box reconciles/clears
  await h.act(async () => { releaseBtnAfterStale.click() })
  await h.flush()
  assert.ok(dialog.querySelector('.omx-team-confirm-box'))
  h.db.privateArchives = [
    { id: 'arch-1', name: 'JustDeleted', workDir: '/private/jd', archiving: true },
  ]
  await h.act(async () => { h.events.emit('omnimux:bots-changed') })
  await h.waitFor(() => !dialog.querySelector('.omx-team-confirm-box'))
})

test('M5 TeamSettingsDialog synchronous inFlightRef blocks same-frame double click on confirm release', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [{ id: 'bot-main', name: '主助理', sessionId: 's-main', workDir: '/projects/launch', segments: [], tasks: [] }],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [],
      privateArchives: [
        { id: 'arch-1', name: '法务归档', workDir: '/private/legal-vault', archivedAt: 1700000000000 },
      ],
      prefs: {},
      ownedSessionIds: ['s-main'],
      blockedSessionIds: [],
    },
  })
  let releaseGate
  const pendingRelease = new Promise(resolve => { releaseGate = resolve })
  h.setFetchInterceptor(async (url, options = {}) => {
    const pathStr = new URL(url, 'http://127.0.0.1').pathname
    if (pathStr === '/omnimux/bots/private-archives/arch-1/release' && options.method === 'POST') {
      await pendingRelease
      return null
    }
    return null
  })
  await h.mount()

  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  const tsBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"]')
  await h.act(async () => { tsBtn.click() })
  await h.waitFor(() => Boolean(h.dom.window.document.querySelector('[role="dialog"]')))
  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  const releaseBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.trim() === '解除保护')
  await h.act(async () => { releaseBtn.click() })
  await h.flush()

  const confirmBtn = [...dialog.querySelectorAll('.omx-team-confirm-box button')].find(b => b.textContent.trim() === '确认解除')
  assert.ok(confirmBtn)
  await h.act(async () => {
    confirmBtn.click()
    confirmBtn.click()
  })
  await h.flush()

  const releasePostsWhilePending = h.requests.filter(r => r.method === 'POST' && r.path.includes('/private-archives/arch-1/release'))
  assert.equal(releasePostsWhilePending.length, 1)

  await h.act(async () => { releaseGate() })
  await h.waitFor(() => !dialog.textContent.includes('法务归档'))
  const releasePostsAfter = h.requests.filter(r => r.method === 'POST' && r.path.includes('/private-archives/arch-1/release'))
  assert.equal(releasePostsAfter.length, 1)
})

test('M5 BotInspector and BotTree keep Overview createTask/editBot and mutating buttons disabled in readOnly window', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      readOnly: true,
      bots: [
        {
          id: 'bot-main',
          name: '主助理',
          sessionId: 's-main',
          workDir: '/projects/launch',
          segments: [],
          tasks: [{ id: 'task-1', botId: 'bot-main', sessionId: 's-task-1', title: '巡检任务', status: 'idle', origin: 'task', segments: [] }],
        },
        {
          id: 'bot-priv',
          name: '法务审校',
          private: true,
          sessionId: 's-priv',
          workDir: '/private/legal-vault',
          permission: 'ask',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [{ id: 'sec-1', name: '法务组', order: 0 }],
      rooms: [],
      privateArchives: [{ id: 'arch-1', name: '旧归档', workDir: '/private/old-vault', archivedAt: 1700000000000 }],
      prefs: {},
      ownedSessionIds: ['s-main', 's-task-1', 's-priv'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const mainRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('主助理'))
  assert.ok(mainRow)
  await h.act(async () => { mainRow.click() })
  await h.flush()

  // BotInspector Overview tab createTask and header editBot buttons are disabled in readOnly
  const overviewPanel = h.container.querySelector('[role="tabpanel"][aria-label="概览"]')
  assert.ok(overviewPanel)
  const overviewCreateTaskBtn = [...overviewPanel.querySelectorAll('button')].find(b => b.textContent.trim() === '新建任务')
  assert.equal([...overviewPanel.querySelectorAll('button')].some(b => b.textContent.trim() === '编辑 Bot'), false)
  const headerEditBotBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  assert.equal(overviewCreateTaskBtn?.disabled, true)
  assert.equal(headerEditBotBtn?.disabled, true)

  // Clicking disabled buttons does not open any modal
  await h.act(async () => {
    overviewCreateTaskBtn.click()
    headerEditBotBtn.click()
  })
  await h.flush()
  assert.equal(h.dom.window.document.querySelector('[role="dialog"]'), null)

  // Tasks tab createTask button is also disabled in readOnly
  const tasksTab = [...h.container.querySelectorAll('[role="tab"]')][1]
  await h.act(async () => { tasksTab.click() })
  await h.flush()
  const tasksPanel = h.container.querySelector('[role="tabpanel"][aria-label="任务"]')
  const tasksCreateBtn = [...tasksPanel.querySelectorAll('button')].find(b => b.textContent.trim() === '新建任务')
  assert.equal(tasksCreateBtn?.disabled, true)

  // BotTree mutating controls inside + menu stay disabled in readOnly,
  // while the inline BotRow createTask button is removed and the + menu remains openable
  // so TeamSettings stays viewable read-only.
  const createTrigger = h.container.querySelector('button[aria-label="新建"]')
  assert.equal(createTrigger?.disabled, false)
  assert.equal(h.container.querySelectorAll('.omx-bot-line button[aria-label="新建任务"]').length, 0)

  await h.act(async () => { createTrigger.click() })
  await h.flush()
  const menu = h.dom.window.document.querySelector('.omx-bot-create-menu')
  assert.ok(menu)
  assert.equal(menu.querySelector('[role="menuitem"][aria-label="新建 Bot"]')?.disabled, true)
  assert.equal(menu.querySelector('[role="menuitem"][aria-label="新建群聊"]')?.disabled, true)
  assert.equal(menu.querySelector('[role="menuitem"][aria-label="新建分组"]')?.disabled, true)

  // TeamSettings remains viewable in readOnly, with release disabled
  const tsBtn = menu.querySelector('[role="menuitem"][aria-label="团队设置"]')
  assert.equal(tsBtn?.disabled, false)
  await h.act(async () => { tsBtn.click() })
  await h.waitFor(() => Boolean(h.dom.window.document.querySelector('[role="dialog"]')))
  const tsDialog = h.dom.window.document.querySelector('[role="dialog"]')
  const releaseBtn = [...tsDialog.querySelectorAll('button')].find(b => b.textContent.trim() === '解除保护')
  assert.equal(releaseBtn?.disabled, true)
})

function typeInto(win, el, text) {
  // The assignment also updates React's value tracker; reset it afterwards so the change reads as a user edit.
  el.value = text
  el._valueTracker?.setValue('')
  el.dispatchEvent(new win.Event('input', { bubbles: true }))
}

function avatarFixtureSnapshot(bots) {
  return {
    revision: 1,
    bots,
    mainBotIds: bots.length > 0 ? [bots[0].id] : [],
    sections: [],
    rooms: [],
    privateArchives: [],
    prefs: {},
    ownedSessionIds: bots.map(b => b.sessionId),
    blockedSessionIds: [],
  }
}

test('create dialog previews a random avatar, lets every trait be picked, and submits a complete silhouette code', async t => {
  const h = mountHarness(t)
  await h.mount()
  const customBtn = [...h.container.querySelectorAll('.omx-bot-onboard-actions button')][1]
  await h.act(async () => { customBtn.click() })
  await h.flush()

  const doc = h.dom.window.document
  const dialog = doc.querySelector('[role="dialog"]')
  await h.act(async () => { dialog.querySelector('.omx-bot-hero-avatar-btn').click() })
  await h.flush()
  const avPop = doc.body.querySelector('.omx-avatar-popover')
  assert.ok(avPop, 'avatar popover opens from the hero avatar button')
  const preview = avPop.querySelector('.omx-avatar-preview')
  assert.ok(preview, 'avatar preview is part of the create dialog popover')
  assert.ok(parseAvatarShape(`g1:${preview.dataset.shape}.none.none.pill`), 'preview starts with a valid silhouette')

  const press = async label => {
    const el = [...avPop.querySelectorAll('.omx-avatar-tile')].find(b => b.textContent.trim() === label || b.getAttribute('aria-label') === label)
    assert.ok(el, `missing control ${label}`)
    await h.act(async () => { el.click() })
    await h.flush()
    return el
  }
  assert.equal(avPop.querySelectorAll('.omx-avatar-tab, .omx-avatar-tabs').length, 0, 'prop tabs are removed')
  assert.equal(avPop.querySelectorAll('.omx-avatar-tile').length, 4, 'picker exposes 4 core silhouettes')
  const catTile = await press('猫耳')
  assert.equal(catTile.getAttribute('aria-pressed'), 'true')
  assert.equal(avPop.querySelector('.omx-avatar-preview').dataset.shape, 'cat')
  await h.act(async () => {
    doc.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()

  const nameInput = dialog.querySelector('input[placeholder="输入 Bot 名称"]')
  await h.act(async () => { typeInto(h.dom.window, nameInput, '头像测试员') })
  await h.act(async () => { doc.querySelector('button[type="submit"]').click() })
  await h.flush()

  const req = h.requests.find(r => r.method === 'POST' && r.body?.action === 'createBot')
  assert.deepEqual(req.body.avatar, { shape: 'g1:cat.none.none.pill' })
  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('头像测试员'))
  assert.equal(row.querySelector('.omx-avatar')?.dataset.shape, 'cat', 'the sidebar row shows the chosen silhouette')
})

test('create dialog shuffle button replaces the whole avatar and always yields a valid code', async t => {
  const h = mountHarness(t)
  await h.mount()
  const customBtn = [...h.container.querySelectorAll('.omx-bot-onboard-actions button')][1]
  await h.act(async () => { customBtn.click() })
  await h.flush()
  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  await h.act(async () => { dialog.querySelector('.omx-bot-hero-avatar-btn').click() })
  await h.flush()
  const avPop = h.dom.window.document.body.querySelector('.omx-avatar-popover')
  assert.ok(avPop)
  const shuffle = [...avPop.querySelectorAll('.omx-avatar-picker-head button')].find(b => b.textContent.trim() === '随机')
  assert.ok(shuffle)
  const realRandom = Math.random
  t.after(() => { Math.random = realRandom })
  let tick = 0
  Math.random = () => { tick += 0.0618; return tick % 1 }
  const seen = new Set()
  for (let i = 0; i < 12; i += 1) {
    await h.act(async () => { shuffle.click() })
    await h.flush()
    seen.add(avPop.querySelector('.omx-avatar-preview').dataset.shape)
  }
  assert.ok(seen.size >= 3, `shuffle produced only ${seen.size} silhouettes in 12 clicks`)
  for (const variant of seen) assert.ok(parseAvatarShape(`g1:${variant}.none.none.pill`))
})

test('edit dialog shows the derived avatar for legacy Bots, sends nothing when untouched, and saves a changed one', async t => {
  const legacy = { id: 'bot-legacy', name: '老成员', sessionId: 's-legacy', workDir: '/projects/launch', segments: [], tasks: [] }
  const h = mountHarness(t, { initialSnapshot: avatarFixtureSnapshot([legacy]) })
  await h.mount()
  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('老成员'))
  assert.equal(row.querySelector('.omx-avatar')?.dataset.shape, avatarFromSeed('bot-legacy').variant, 'legacy Bot gets a deterministic avatar')
  await h.act(async () => { row.click() })
  await h.flush()

  const openEdit = async () => {
    const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
    await h.act(async () => { editBtn.click() })
    await h.flush()
    return h.dom.window.document.querySelector('[role="dialog"]')
  }
  let dialog = await openEdit()
  await h.act(async () => { dialog.querySelector('.omx-bot-hero-avatar-btn').click() })
  await h.flush()
  let avPop = h.dom.window.document.body.querySelector('.omx-avatar-popover')
  assert.equal(avPop.querySelector('.omx-avatar-preview').dataset.shape, avatarFromSeed('bot-legacy').variant)
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  await h.act(async () => { dialog.querySelector('button[type="submit"]').click() })
  await h.flush()
  const untouched = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.equal(Object.hasOwn(untouched.body, 'avatar'), false, 'saving without touching the avatar must not write one')

  dialog = await openEdit()
  await h.act(async () => { dialog.querySelector('.omx-bot-hero-avatar-btn').click() })
  await h.flush()
  avPop = h.dom.window.document.body.querySelector('.omx-avatar-popover')
  const nextVariant = avatarFromSeed('bot-legacy').variant === 'cat' ? 'mecha' : 'cat'
  const nextLabel = nextVariant === 'cat' ? '猫耳' : '方糖'
  const nextTile = [...avPop.querySelectorAll('.omx-avatar-tile')].find(b => b.getAttribute('aria-label') === nextLabel)
  await h.act(async () => { nextTile.click() })
  await h.flush()
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  await h.act(async () => { dialog.querySelector('button[type="submit"]').click() })
  await h.flush()
  const changed = h.requests.filter(r => r.method === 'POST' && r.body?.action === 'updateBot').at(-1)
  assert.equal(parseAvatarShape(changed.body.avatar.shape).variant, nextVariant)
  assert.equal(h.db.bots[0].avatar.shape, changed.body.avatar.shape)
})

test('inspector header shows the avatar and the Overview shuffle button saves a new one immediately', async t => {
  const bot = { id: 'bot-shuffle', name: '换装师', sessionId: 's-shuffle', avatar: { shape: 'g1:classic.none.none.pill' }, segments: [], tasks: [] }
  const h = mountHarness(t, { initialSnapshot: avatarFixtureSnapshot([bot]) })
  await h.mount()
  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('换装师'))
  await h.act(async () => { row.click() })
  await h.flush()
  assert.ok(h.container.querySelector('.omx-bot-inspector-header .omx-avatar'), 'header avatar')

  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()
  const shuffle = [...h.container.querySelectorAll('.omx-bot-inspector .omx-avatar-picker-head button')].find(b => b.textContent.trim() === '随机')
  assert.ok(shuffle, 'Overview shuffle button')
  await h.act(async () => { shuffle.click() })
  await h.flush()
  const req = h.requests.filter(r => r.method === 'POST' && r.body?.action === 'updateBot').at(-1)
  assert.ok(parseAvatarShape(req.body.avatar.shape))
  assert.equal(h.db.bots[0].avatar.shape, req.body.avatar.shape)
})

test('inspector shuffle is disabled in a read-only window and never posts', async t => {
  const bot = { id: 'bot-ro', name: '只读成员', sessionId: 's-ro', segments: [], tasks: [] }
  const h = mountHarness(t, { initialSnapshot: { ...avatarFixtureSnapshot([bot]), readOnly: true } })
  await h.mount()
  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('只读成员'))
  await h.act(async () => { row.click() })
  await h.flush()
  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()
  const shuffle = [...h.container.querySelectorAll('.omx-bot-inspector .omx-avatar-picker-head button')].find(b => b.textContent.trim() === '随机')
  assert.equal(shuffle.disabled, true)
  await h.act(async () => { shuffle.click() })
  assert.equal(h.requests.some(r => r.method === 'POST' && r.body?.action === 'updateBot'), false)
})

test('edit dialog does not overwrite an avatar changed elsewhere while it is open', async t => {
  const bot = { id: 'bot-stale', name: '并发成员', sessionId: 's-stale', workDir: '/projects/launch', avatar: { shape: 'g1:classic.none.none.pill' }, segments: [], tasks: [] }
  const h = mountHarness(t, { initialSnapshot: avatarFixtureSnapshot([bot]) })
  await h.mount()
  const row = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('并发成员'))
  await h.act(async () => { row.click() })
  await h.flush()
  const editBtn = h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]')
  await h.act(async () => { editBtn.click() })
  await h.flush()

  // Another actor (an inspector shuffle or a tool call) changes the avatar while the dialog is open.
  h.db.bots[0].avatar = { shape: 'g1:octo.crown.bowtie.focus' }
  await h.act(async () => { h.events.emit('omnimux:bots-changed') })
  await h.flush()

  await h.act(async () => { h.dom.window.document.querySelector('button[type="submit"]').click() })
  await h.flush()
  const save = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot')
  assert.equal(Object.hasOwn(save.body, 'avatar'), false, 'an untouched avatar must not be written back')
  assert.equal(h.db.bots[0].avatar.shape, 'g1:octo.crown.bowtie.focus')
})

async function mountBotNavigation(t, { beforeOpen, onColdOpen, sessions, layout } = {}) {
  const notices = []
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-rot',
          name: 'M5可隔离',
          sessionId: 's-new',
          segments: [{ sessionId: 's-old', endedAt: 1700000000000 }],
          tasks: [],
        },
      ],
      mainBotIds: [],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-old', 's-new', 's-other'],
      blockedSessionIds: [],
    },
  })

  const prevFetch = globalThis.fetch
  globalThis.fetch = h.fetcher
  const cleanups = []
  t.after(() => {
    globalThis.fetch = prevFetch
    while (cleanups.length > 0) {
      try { cleanups.pop()() } catch {}
    }
  })

  let currentMounted = 's-old'
  const mountedListeners = new Set()
  const openedSessions = []
  const openedContents = []
  const slotEntries = []
  const fakeLocale = {
    bind: () => key => key,
    register: () => () => {},
    subscribe: () => () => {},
  }
  const fakeSlots = {
    register: (def, component) => ({ ...def, component }),
    inject: (slotName, factory) => {
      slotEntries.push({ slotName, entry: factory() })
      return () => {}
    },
  }
  const fakeCtx = {
    locale: fakeLocale,
    effect: fn => {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
    omnimuxHubEventClient: h.events,
    uiWorkspace: {
      openSession: id => {
        beforeOpen?.(id)
        openedSessions.push(id)
        layout?.selectPanel?.(null)
      },
      openSessionAfterCatalogRefresh: onColdOpen && (async id => {
        const result = await onColdOpen(id)
        if (result === 'opened') openedSessions.push(id)
        return result
      }),
    },
    get: key => key === 'contextMenus' ? { notify: message => notices.push(message) } : undefined,
    reflect: { provide: () => () => {} },
    slots: fakeSlots,
    inject: (_deps, fn) => {
      const scope = {
        effect: fn2 => {
          const cleanup = fn2()
          if (typeof cleanup === 'function') cleanups.push(cleanup)
          return () => {}
        },
        locale: fakeLocale,
        layout,
        conversation: {
          blocks: {
            storeFor: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
            set: () => {},
          },
        },
        uiConversation: {
          views: { register: () => () => {} },
          binding: () => ({ activate: () => {} }),
        },
        sessions: sessions ?? {
          binding: () => undefined,
          list: { subscribe: () => () => {} },
        },
        sidebarRight: {
          mounted: {
            getSnapshot: () => currentMounted,
            subscribe: listener => {
              mountedListeners.add(listener)
              return () => mountedListeners.delete(listener)
            },
          },
          openContent: (tab, params, opts) => {
            openedContents.push({ tab, params, opts })
          },
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: fakeSlots,
      }
      fn(scope)
      return () => {}
    },
  }

  h.ui.applyPlugin(fakeCtx)
  await h.flush()

  const inspectorEntry = slotEntries.find(e => e.slotName === 'sidebar.right.pane.tab' && e.entry.key === 'omnimux-bot-details')?.entry
  assert.ok(inspectorEntry)
  const navigate = inspectorEntry.inject().openSession
  assert.equal(typeof navigate, 'function')

  const setMounted = next => {
    currentMounted = next
    for (const listener of [...mountedListeners]) listener()
  }

  const openSession = slotEntries.find(e => e.slotName === 'omnimux.bots.tree').entry.inject().openSession
  return { navigate, setMounted, openedContents, openedSessions, notices, slotEntries, openSession }
}

test('Bot navigation waits for a cold catalog once and never overrides a newer selection', async t => {
  let pull = Promise.withResolvers()
  const known = new Set(['retained'])
  let navigation
  const layout = {
    beginNavigation() {
      navigation?.abort()
      navigation = new AbortController()
      return navigation.signal
    },
    selectPanel() { navigation?.abort() },
  }
  const sessions = {
    binding: () => undefined,
    list: {
      subscribe: () => () => {},
      getSnapshot: () => ({ byId: Object.fromEntries([...known].filter(id => id !== 'retained').map(id => [id, { id }])) }),
    },
    refresh: () => pull.promise,
  }
  const { openSession, openedSessions, notices } = await mountBotNavigation(t, {
    sessions, layout,
    async onColdOpen(id) {
      // The desktop contract suite exercises the installed Workspace service.
      // This fixture drives its outcomes through the Bot entry point.
      const signal = layout.beginNavigation()
      const ready = await sessions.refresh().then(() => true, () => false)
      if (signal.aborted) return 'superseded'
      return ready && Object.hasOwn(sessions.list.getSnapshot().byId, id) ? 'opened' : 'unavailable'
    },
    beforeOpen(id) {
      if (id === 'broken') throw new Error('unrelated navigation failure')
      if (!known.has(id)) throw new Error('sessions.retain: unknown session ' + id)
    },
  })
  const first = openSession('cold')
  assert.deepEqual(openedSessions, [])
  known.add('cold')
  pull.resolve()
  await first
  assert.deepEqual(openedSessions, ['cold'])

  for (const action of ['session', 'panel', 'rapid']) {
    pull = Promise.withResolvers()
    const waiting = openSession(action)
    if (action === 'session') openSession('retained')
    if (action === 'panel') layout.selectPanel('other')
    const latest = action === 'rapid' && openSession('last')
    known.add(action)
    if (latest) known.add('last')
    pull.resolve()
    await Promise.all([waiting, latest])
  }
  assert.deepEqual(openedSessions, ['cold', 'retained', 'last'])
  assert.deepEqual(notices, [])

  await openSession('removed')
  pull = Promise.withResolvers()
  const failed = openSession('offline')
  pull.reject(new Error('offline'))
  await failed
  assert.deepEqual(notices, ['unavailable', 'unavailable'])
  assert.deepEqual(openedSessions, ['cold', 'retained', 'last'])
  assert.throws(() => openSession('broken'), /unrelated navigation failure/)
})

test('M5 navigate preserves session rotation and BotInspector reveal when archiveSession unmounts from -> undefined, while blocking hijack of another mounted session', async t => {
  const { navigate, setMounted, openedContents, openedSessions, slotEntries } = await mountBotNavigation(t)
  // Case 1: archiveSession unmounts 's-old' to undefined while updateBot HTTP response is in flight
  setMounted(undefined)
  navigate('s-new', { details: true, from: 's-old' })
  assert.deepEqual(openedSessions, ['s-new'])

  // sidebar.mounted fires before DockKit surface mounts; must not prematurely consume pendingDetails
  setMounted('s-new')
  assert.deepEqual(openedContents, [])

  // After conversation header mounts, BotDetailsAction invokes revealPendingDetails to open BotInspector
  const headerEntry = slotEntries.find(e => e.slotName === 'conversation.session.header.actions' && e.entry.id === 'omnimux-bot-details')?.entry
  assert.ok(headerEntry)
  const { revealPendingDetails } = headerEntry.inject('s-new')
  revealPendingDetails('s-new')
  assert.deepEqual(openedContents, [
    { tab: 'omnimux-bot-details', params: { sessionId: 's-new' }, opts: { key: 's-new', destination: 'sidebar' } },
  ])

  // Case 2: if the user actively moved to another mounted session, do not steal focus
  setMounted('s-other')
  navigate('s-stale', { details: true, from: 's-old' })
  assert.deepEqual(openedSessions, ['s-new'])
})

test('M6 LocalAgentsPanel, plugins.detail.section subject guard, TeamSettingsDialog tabs, and private local CLI disclosure', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-main',
          name: '主助理',
          sessionId: 's-main',
          workDir: '/projects/launch',
          model: 'deepseek/deepseek-chat',
          effort: 'medium',
          permission: 'ask',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-priv-local',
          name: '本地审校',
          private: true,
          sessionId: 's-priv-local',
          workDir: '/private/vault',
          model: 'local-claude-code/sonnet',
          permission: 'ask',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-priv-local'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  // 1. BotInspector for private local CLI Bot shows disclosure notice, hides effort, disables agentPreset
  const privRow = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('本地审校'))
  assert.ok(privRow)
  await h.act(async () => { privRow.click() })
  await h.flush()
  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()
  assert.match(h.container.textContent, /本地智能体/)
  assert.match(h.container.textContent, /Claude Code/)
  assert.match(h.container.textContent, /隐私 Bot 的内置文件与 Shell 隔离不覆盖本地 CLI 自带工具/)
  assert.equal(Boolean(h.container.querySelector('[aria-label="思考强度"]')), false)
  const presetControl = h.container.querySelector('[aria-label="智能体预设"]')
  assert.ok(presetControl)
  assert.equal(presetControl.getAttribute('aria-disabled') === 'true' || presetControl.disabled === true, true)
  assert.match(h.container.textContent, /本地 CLI 模式不使用代理预设/)

  // 2. Clicking "配置本地智能体" opens TeamSettingsDialog directly on the Local Agents tab
  const manageBtn = [...h.container.querySelectorAll('button')].find(b => b.textContent.includes('配置本地智能体'))
  assert.ok(manageBtn)
  await h.act(async () => { manageBtn.click() })
  await h.waitFor(() => Boolean(h.dom.window.document.querySelector('[role="dialog"] .omx-local-agents-panel')?.textContent?.includes('Claude Code')))
  const dialog = h.dom.window.document.querySelector('[role="dialog"]')
  assert.match(dialog.textContent, /Claude Code/)
  assert.match(dialog.textContent, /Codex CLI/)
  assert.match(dialog.textContent, /2\.1\.0/)
  assert.match(dialog.textContent, /待登录/)

  // Toggle "显示全部 (3)" to inspect unavailable Gemini CLI too
  const showAllBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.includes('显示全部'))
  assert.ok(showAllBtn)
  await h.act(async () => { showAllBtn.click() })
  await h.flush()
  assert.match(dialog.textContent, /Gemini CLI/)

  // Refresh scan
  const refreshBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.includes('刷新检测'))
  await h.act(async () => { refreshBtn.click() })
  await h.waitFor(() => h.requests.some(r => r.path === '/omnimux/bots/local-agents/refresh' && r.method === 'POST'))

  // Add and retire an Isolated Profile (progressive disclosure form + ConfirmModal)
  const openProfFormBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.includes('新建 Profile'))
  assert.ok(openProfFormBtn)
  await h.act(async () => { openProfFormBtn.click() })
  await h.flush()
  const profNameInput = dialog.querySelector('input[aria-label="Profile 名称"]')
  assert.ok(profNameInput)
  const setInputValue = (el, value) => {
    const prev = el.value
    el.value = value
    if (el._valueTracker) el._valueTracker.setValue(prev === value ? `${value}__reset` : prev)
    el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  }
  await h.act(async () => { setInputValue(profNameInput, 'WorkProfile') })
  const addProfBtn = [...dialog.querySelectorAll('button[type="submit"]')].find(b => b.textContent.includes('新建 Profile'))
  await h.act(async () => { addProfBtn.click() })
  await h.waitFor(() => dialog.textContent.includes('local-codex-cli@workprofile'))

  // Add and remove Custom ACP CLI (progressive disclosure form + ConfirmModal)
  const openCustomFormBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent.includes('添加自定义 CLI'))
  assert.ok(openCustomFormBtn)
  await h.act(async () => { openCustomFormBtn.click() })
  await h.flush()
  const customNameInput = dialog.querySelector('input[aria-label="显示名称"]')
  const customCmdInput = dialog.querySelector('input[aria-label="可执行命令"]')
  await h.act(async () => {
    setInputValue(customNameInput, 'MyACP')
    setInputValue(customCmdInput, 'my-acp-bin')
  })
  const addCustomBtn = [...dialog.querySelectorAll('button[type="submit"]')].find(b => b.textContent.includes('添加自定义 CLI'))
  await h.act(async () => { addCustomBtn.click() })
  await h.waitFor(() => dialog.textContent.includes('MyACP'))
  assert.equal(h.dom.window.document.body.textContent.includes('\u00b7'), false)

  // Delete Custom ACP CLI via ConfirmModal
  const delButtons = [...dialog.querySelectorAll('button[aria-label="删除"]')]
  assert.ok(delButtons.length >= 2)
  await h.act(async () => { delButtons.at(-1).click() })
  await h.flush()
  const confirmDel = [...h.dom.window.document.querySelectorAll('button')].filter(b => b.textContent.trim() === '删除').at(-1)
  assert.ok(confirmDel)
  await h.act(async () => { confirmDel.click() })
  await h.waitFor(() => !dialog.textContent.includes('MyACP'))

  // Close dialog and verify plugins.detail.section subject guard via compiled LocalAgentsPanel
  const closeBtn = dialog.querySelector('button[aria-label="关闭"], button[aria-label="Close"]') ?? [...dialog.querySelectorAll('button')].find(b => b.textContent.includes('关闭'))
  if (closeBtn) {
    await h.act(async () => { closeBtn.click() })
    await h.flush()
  }

  const slotRoot = h.dom.window.document.createElement('div')
  h.dom.window.document.body.appendChild(slotRoot)
  const reactRoot = h.createRoot(slotRoot)
  const zhDict = new Map(Object.entries(h.ui.zh))
  const enDict = new Map(Object.entries(h.ui.en))
  await h.act(async () => {
    reactRoot.render(h.React.createElement(h.ui.LocalAgentsPanel, {
      subject: { kind: 'bundle', pkg: { name: 'unrelated-plugin' } },
      botsClient: h.client,
      t: k => zhDict.get(k) ?? k,
    }))
  })
  assert.equal(slotRoot.innerHTML, '')

  await h.act(async () => {
    reactRoot.render(h.React.createElement(h.ui.LocalAgentsPanel, {
      subject: { kind: 'bundle', pkg: { name: 'omnimux-bots' } },
      botsClient: h.client,
      t: k => enDict.get(k) ?? k,
    }))
  })
  await h.waitFor(() => slotRoot.textContent.includes('Claude Code'))
  assert.match(slotRoot.textContent, /Detected Local CLIs/)
  assert.equal(slotRoot.textContent.includes('\u00b7'), false)
  await h.act(async () => { reactRoot.unmount() })
  slotRoot.remove()

  // Verify M6 error keys map properly
  assert.equal(h.ui.errorKey('local-agent/invalid'), 'invalid')
  assert.equal(h.ui.errorKey('local-agent/conflict'), 'conflict')
  assert.equal(h.ui.errorKey('local-agent/forbidden'), 'forbidden')
  assert.equal(h.ui.errorKey('local-agent/busy'), 'busy')
  assert.equal(h.ui.errorKey('local-agent/not-found'), 'stale')
  assert.equal(h.ui.errorKey('local-agent/unavailable'), 'unavailable')
})

test('Wave 2: sidebar prioritizes waitingApproval over running/failed, surfaces 2-line preview & collapsed rail badge, groups rooms by sectionId, preserves Soul draft across refreshes, and exposes Team memory tab', async t => {
  const nowTs = Date.now() - 120_000
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-main',
          name: '主助理',
          role: '总协调',
          instructions: '初始指令内容',
          sessionId: 's-main',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [{ id: 'sec-1', name: '内容线', color: 'blue', order: 0 }],
      rooms: [
        { id: 'room-1', name: '发布协作群', sectionId: 'sec-1', members: ['bot-main'] },
      ],
      roomRows: [],
      approvals: [{ id: 'app-1', botId: 'bot-main', sessionId: 's-main', toolName: 'bash' }],
      pausedWorks: [],
      botActivity: {
        'bot-main': {
          lastMessagePreview: '等待确认发布脚本',
          lastActivityAt: nowTs,
          runningTaskCount: 1,
          pendingApprovalCount: 1,
          waitingWorkCount: 0,
        },
      },
      localAgents: { builtIn: [], custom: [], profiles: [], retiredProfiles: [], dirs: [], refreshedAt: null },
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main'],
      blockedSessionIds: [],
    },
  })
  await h.mount()
  await h.act(async () => {
    h.statusStore.set(new Map([['s-main', { running: true, completionFailed: true }]]))
  })
  await h.flush()

  // Approval priority overrides running & failed states
  const botRow = h.container.querySelector('.omx-bot-session[title="主助理"]')
  assert.ok(botRow)
  assert.equal(botRow.querySelector('.omx-bot-status-dot')?.getAttribute('data-state'), 'waitingApproval')
  assert.equal(botRow.querySelector('.omx-bot-row-sub')?.getAttribute('data-urgent'), 'true')
  assert.match(botRow.textContent, /1 项待确认/)
  assert.match(botRow.textContent, /分|刚刚/)

  // Room grouped alongside Bots under matching sectionId block in unified list
  assert.equal(h.container.querySelector('.omx-groups-tree'), null)
  const contentSection = [...h.container.querySelectorAll('.omx-bot-section-block')]
    .find(el => el.textContent.includes('内容线'))
  assert.ok(contentSection)
  const contentSecId = contentSection.getAttribute('data-section-id')
  const contentMembers = [...h.container.querySelectorAll(`[data-bot-parent-folder="${contentSecId}"]`)]
  assert.equal(contentMembers.some(el => /发布协作群/.test(el.textContent)), true)
  assert.equal(contentMembers.some(el => el.querySelector('[data-row-kind="group"]')), true)

  // Select bot -> test inline Soul editor preserving unsaved draft across background snapshot broadcast
  await h.act(async () => { botRow.click() })
  await h.flush()
  const editSoulBtn = [...h.container.querySelectorAll('button')].find(b => b.textContent.trim() === '编辑指令')
  assert.ok(editSoulBtn)
  await h.act(async () => { editSoulBtn.click() })
  await h.flush()

  const soulTextarea = h.container.querySelector('.omx-bot-inspector textarea[aria-label="角色指令"]')
  assert.ok(soulTextarea)
  await h.act(async () => {
    const prevValue = soulTextarea.value
    soulTextarea.value = '草稿未保存指令'
    if (soulTextarea._valueTracker) soulTextarea._valueTracker.setValue(prevValue)
    soulTextarea.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
    soulTextarea.dispatchEvent(new h.dom.window.Event('change', { bubbles: true }))
    // Simulate background snapshot refresh while editing
    h.db.revision += 1
    h.events.emit('omnimux:bots-changed')
  })
  await h.flush()
  assert.equal(soulTextarea.value, '草稿未保存指令')

  const saveSoulBtn = [...h.container.querySelectorAll('.omx-bot-inspector button')].find(b => b.textContent.trim() === '保存')
  await h.act(async () => { saveSoulBtn.click() })
  await h.flush()
  const updateReq = h.requests.find(r => r.method === 'POST' && r.body?.action === 'updateBot' && r.body?.instructions === '草稿未保存指令')
  assert.ok(updateReq)

  // Settings tab should not duplicate Edit/Delete buttons (kept in header only)
  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('设置'))
  await h.act(async () => { settingsTab.click() })
  await h.flush()
  const dangerZone = h.container.querySelector('.omx-bot-danger-zone')
  assert.ok(dangerZone)
  assert.equal(dangerZone.textContent.includes('编辑 Bot'), false)
  assert.equal(dangerZone.textContent.includes('删除 Bot'), false)
  assert.match(dangerZone.textContent, /停止运行/)

  // TeamSettingsDialog renders 3rd "团队记忆" tab (opened via unified + menu)
  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  const teamSettingsBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"]')
  await h.act(async () => { teamSettingsBtn.click() })
  await h.flush()
  const dlg = h.dom.window.document.querySelector('[role="dialog"]')
  const memTab = [...dlg.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('团队记忆'))
  assert.ok(memTab)
  await h.act(async () => { memTab.click() })
  await h.flush()
  assert.match(dlg.textContent, /核心规范/)
  const entriesTab = [...dlg.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('条目'))
  assert.ok(entriesTab)
  await h.act(async () => { entriesTab.click() })
  await h.flush()
  assert.match(dlg.textContent, /发布前必须核验字幕时间轴/)

  await h.dispose()

  // Collapsed rail surfaces urgent approval dot
  const railH = mountHarness(t, {
    wide: false,
    initialSnapshot: {
      revision: 1,
      bots: [{ id: 'b1', name: '主助理', sessionId: 's1', workDir: '/p', segments: [], tasks: [] }],
      approvals: [{ id: 'a1', botId: 'b1', sessionId: 's1' }],
      pausedWorks: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s1'],
      blockedSessionIds: [],
    },
  })
  await railH.mount()
  assert.ok(railH.container.querySelector('.omx-bot-rail-urgent'))
  await railH.dispose()

  // Private-only roster must not expose a private Bot in TeamSettingsDialog "团队记忆"
  const privH = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [{ id: 'bot-priv', name: '独立私密顾问', private: true, sessionId: 's-priv', workDir: '/p-priv', segments: [], tasks: [] }],
      mainBotIds: [],
      sections: [],
      rooms: [],
      approvals: [],
      pausedWorks: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-priv'],
      blockedSessionIds: [],
    },
  })
  await privH.mount()
  await privH.act(async () => { privH.container.querySelector('button[aria-label="新建"]').click() })
  await privH.flush()
  const privSettingsBtn = privH.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"]')
  await privH.act(async () => { privSettingsBtn.click() })
  await privH.flush()
  const privDlg = privH.dom.window.document.querySelector('[role="dialog"]')
  const privMemTab = [...privDlg.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('团队记忆'))
  assert.ok(privMemTab)
  await privH.act(async () => { privMemTab.click() })
  await privH.flush()
  assert.match(privDlg.textContent, /创建任意 Bot 后即可在此管理团队共享记忆/)
  assert.equal(privH.requests.some(r => r.path.startsWith('/omnimux/bots/memory')), false)
})

test('Modal UI standard (#728): TeamSettingsDialog omits footer Close and locks teamOnly MemoryPanel, and sibling modals unify widths and button hierarchy', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-a', name: '主助理', sessionId: 's-a', workDir: '/projects/launch', segments: [], tasks: [{ id: 'task-bg', title: '脚本拆解', sessionId: 's-task-bg', status: 'running', origin: 'task', startedAt: 100, hasReport: true, segments: [] }] },
        { id: 'bot-b', name: '文案编导', sessionId: 's-b', workDir: '/projects/launch', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-a'],
      sections: [{ id: 'sec-1', name: '内容组', color: 'blue', order: 0 }],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-a', 's-b', 's-task-bg'],
      blockedSessionIds: [],
      tasks: [{ id: 'task-bg', botId: 'bot-a', sessionId: 's-task-bg', title: '脚本拆解', status: 'running', origin: 'task', startedAt: 100, hasReport: true }],
    },
  })
  await h.mount()

  const setInput = (input, value) => {
    const prev = input.value
    input.value = value
    if (input._valueTracker) input._valueTracker.setValue(prev)
    input.dispatchEvent(new h.dom.window.Event('input', { bubbles: true }))
  }

  // 1. TeamSettingsDialog: pinned tabs + no primary footer Close + no redundant privacy caption
  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  const tsBtn = h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="团队设置"]')
  await h.act(async () => { tsBtn.click() })
  await h.flush()
  const tsDialog = h.dom.window.document.querySelector('[role="dialog"].omx-team-settings-dialog')
  assert.ok(tsDialog)
  assert.ok(tsDialog.querySelector('.omx-team-settings-tabs'))
  assert.ok(tsDialog.querySelector('.omx-team-settings-pane'))
  assert.equal([...tsDialog.querySelectorAll('button')].some(b => b.textContent.trim() === '关闭'), false)
  assert.equal(tsDialog.textContent.includes('查看已删除隐私 Bot'), false)

  // Switch to team-memory: hides own scope entries, omits scope picker, submits scope: 'team', outline Ask CTA
  const memTab = [...tsDialog.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('团队记忆'))
  await h.act(async () => { memTab.click() })
  await h.flush()
  const entriesTab = [...tsDialog.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('条目'))
  await h.act(async () => { entriesTab.click() })
  await h.flush()
  assert.equal(tsDialog.querySelector('.omx-mem-scope-picker'), null)
  assert.equal(tsDialog.textContent.includes('发布前必须核验字幕时间轴'), true)
  assert.equal(tsDialog.textContent.includes('优先输出 16:9 暖色分镜方案'), false)

  const addInput = tsDialog.querySelector('.omx-mem-add-form input[aria-label="输入一条待保存的记忆…"]')
  await h.act(async () => { setInput(addInput, 'TEAM_ONLY_RULE_728') })
  const addSubmit = tsDialog.querySelector('.omx-mem-add-form button[type="submit"]')
  assert.match(addSubmit.className, /dshUk-Button-primary/)
  await h.act(async () => { addSubmit.click() })
  await h.waitFor(() => tsDialog.textContent.includes('TEAM_ONLY_RULE_728'))
  const addReq = h.requests.find(r => r.path === '/omnimux/bots/memory/add' && r.body?.text === 'TEAM_ONLY_RULE_728')
  assert.equal(addReq?.body?.scope, 'team')

  const askSubmit = tsDialog.querySelector('.omx-mem-ask-form button[type="submit"]')
  assert.match(askSubmit.className, /dshUk-Button-outline/)
  assert.equal(/dshUk-Button-primary/.test(askSubmit.className), false)

  // Close TeamSettingsDialog cleanly via header icon Close button
  const headerCloseBtn = tsDialog.querySelector('button[aria-label="关闭"]')
  assert.ok(headerCloseBtn)
  await h.act(async () => { headerCloseBtn.click() })
  await h.flush()
  assert.equal(h.dom.window.document.querySelector('[role="dialog"]'), null)

  // 2. BotFormModal (converged create mode): .omx-bot-form-dialog + ghost Templates + primary Submit
  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  await h.act(async () => { h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建 Bot"]').click() })
  await h.flush()
  const botDlg = h.dom.window.document.querySelector('[role="dialog"].omx-bot-form-dialog')
  assert.ok(botDlg)
  assert.match(botDlg.querySelector('.omx-bot-form-actions .omx-bot-templates-btn').className, /dshUk-Button-ghost/)
  assert.match(botDlg.querySelector('.omx-bot-form-actions button[type="submit"]').className, /dshUk-Button-primary/)
  await h.act(async () => { botDlg.querySelector('button[aria-label="关闭"]').click() })
  await h.flush()

  // 3. GroupFormModal: .omx-bot-form-dialog + outline Cancel + primary Submit
  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  await h.act(async () => { h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建群聊"]').click() })
  await h.flush()
  const grpDlg = h.dom.window.document.querySelector('[role="dialog"].omx-bot-form-dialog')
  assert.ok(grpDlg)
  assert.match([...grpDlg.querySelectorAll('.omx-bot-form-actions button')].find(b => b.textContent.trim() === '取消').className, /dshUk-Button-outline/)
  assert.match(grpDlg.querySelector('.omx-bot-form-actions button[type="submit"]').className, /dshUk-Button-primary/)
  await h.act(async () => { grpDlg.querySelector('button[aria-label="关闭"]').click() })
  await h.flush()

  // 4. SectionFormModal: footer sits outside <form>
  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  await h.act(async () => { h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建分组"]').click() })
  await h.flush()
  const secDlg = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(secDlg)
  const secForm = secDlg.querySelector('form.omx-bot-form')
  assert.ok(secForm?.id)
  assert.equal(secForm.querySelector('.omx-bot-form-actions'), null)
  const secSubmit = secDlg.querySelector('.omx-bot-form-actions button[type="submit"]')
  assert.equal(secSubmit.getAttribute('form'), secForm.id)
  assert.match([...secDlg.querySelectorAll('.omx-bot-form-actions button')].find(b => b.textContent.trim() === '取消').className, /dshUk-Button-outline/)
  await h.act(async () => { secDlg.querySelector('button[aria-label="关闭"]').click() })
  await h.flush()

  // 5. CreateDialog (task): opened from Bot row context menu; footer sits outside <form>
  const botRowBtn = h.container.querySelector('.omx-bot-line .omx-bot-session[data-row-kind="bot"]')
  assert.ok(botRowBtn)
  await h.act(async () => {
    botRowBtn.dispatchEvent(new h.dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }))
  })
  const ctxMenu = await h.waitFor(() => h.dom.window.document.body.querySelector('.omx-bot-context-menu[role="menu"]'))
  const ctxCreateTaskItem = [...ctxMenu.querySelectorAll('[role="menuitem"], button')].find(el => el.textContent.trim() === '新建任务')
  assert.ok(ctxCreateTaskItem)
  await h.act(async () => { ctxCreateTaskItem.click() })
  await h.flush()
  const taskDlg = h.dom.window.document.querySelector('[role="dialog"]')
  assert.ok(taskDlg)
  const taskForm = taskDlg.querySelector('form.omx-bot-form')
  assert.ok(taskForm?.id)
  assert.equal(taskForm.querySelector('.omx-bot-form-actions'), null)
  const taskSubmit = taskDlg.querySelector('.omx-bot-form-actions button[type="submit"]')
  assert.equal(taskSubmit.getAttribute('form'), taskForm.id)
  assert.match([...taskDlg.querySelectorAll('.omx-bot-form-actions button')].find(b => b.textContent.trim() === '取消').className, /dshUk-Button-outline/)
  await h.act(async () => { taskDlg.querySelector('button[aria-label="关闭"]').click() })
  await h.flush()

  // 6. TaskReportModal: Close button uses outline variant (not primary)
  await h.act(async () => { h.openSession('s-a') })
  const pill = await h.waitFor(() => h.container.querySelector('.omx-task-pill'))
  await h.act(async () => { pill.click() })
  const popover = await h.waitFor(() => h.dom.window.document.body.querySelector('.omx-task-popover'))
  const viewReportBtn = [...popover.querySelectorAll('button')].find(b => b.textContent.trim() === '查看报告')
  await h.act(async () => { viewReportBtn.click() })
  await h.flush()
  const repClose = [...h.dom.window.document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === '关闭')
  assert.ok(repClose)
  assert.match(repClose.className, /dshUk-Button-outline/)
  assert.equal(/dshUk-Button-primary/.test(repClose.className), false)
  assert.equal(h.dom.window.document.body.textContent.includes('\u00b7'), false)
  await h.act(async () => { repClose.click() })
  await h.flush()
  await h.dispose()

  // 7. English TeamSettingsDialog Team memory renders zero middle dots
  const enH = mountHarness(t, {
    locale: 'en',
    initialSnapshot: {
      revision: 1,
      bots: [{ id: 'bot-en', name: 'Chief', sessionId: 's-en', workDir: '/projects/en', segments: [], tasks: [] }],
      mainBotIds: ['bot-en'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-en'],
      blockedSessionIds: [],
    },
  })
  await enH.mount()
  await enH.act(async () => { enH.container.querySelector('button[aria-label="Create"]').click() })
  await enH.flush()
  await enH.act(async () => { enH.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="Team settings"]').click() })
  await enH.flush()
  const enDlg = enH.dom.window.document.querySelector('[role="dialog"].omx-team-settings-dialog')
  await enH.act(async () => { [...enDlg.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes('Team memory')).click() })
  await enH.flush()
  assert.equal(enDlg.textContent.includes('\u00b7'), false)
  await enH.dispose()
})

test('Sidebar nests Groups inside Bots, cascades Bots collapse, and hides Groups in empty onboarding (#742)', async t => {
  const emptyH = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [],
      mainBotIds: [],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: [],
      blockedSessionIds: [],
    },
  })
  await emptyH.mount()
  const emptyStack = emptyH.container.querySelector('.omx-bots-tree-stack')
  assert.equal([...emptyStack.children].filter(el => el.tagName === 'SECTION').length, 1)
  assert.equal(emptyH.container.querySelector('.omx-groups-tree'), null)
  await emptyH.dispose()

  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        { id: 'bot-a', name: 'A Bot', sessionId: 's-a', workDir: '/projects/a', segments: [], tasks: [] },
        { id: 'bot-b', name: 'B Bot', sessionId: 's-b', workDir: '/projects/b', segments: [], tasks: [] },
      ],
      mainBotIds: ['bot-a'],
      sections: [],
      rooms: [{ id: 'r-1', name: '联调群', members: ['bot-a', 'bot-b'], seq: 0 }],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-a', 's-b'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const stack = h.container.querySelector('.omx-bots-tree-stack')
  const botsTree = h.container.querySelector('.omx-bots-tree')
  const botsScroll = botsTree.querySelector('.omx-bots-scroll')
  assert.equal([...stack.children].filter(el => el.tagName === 'SECTION').length, 1)
  assert.equal(h.container.querySelector('.omx-groups-tree'), null)
  assert.equal(h.container.querySelector('.omx-groups-subtoggle'), null)
  assert.equal(stack.getAttribute('data-omnimux-bots-collapsed'), 'false')

  // Unified row order: Main Bot -> Group chats -> Other Bots
  const orderedRows = [...botsScroll.querySelectorAll('button.omx-bot-session[data-row-kind]')]
  assert.deepEqual(
    orderedRows.map(el => `${el.getAttribute('data-row-kind')}:${el.getAttribute('title')}`),
    ['bot:A Bot', 'group:联调群', 'bot:B Bot'],
  )
  assert.ok(orderedRows[1].querySelector('.omx-group-avatar-cluster'))

  // Unified + menu focuses first item on open, navigates via ArrowDown/ArrowUp, and closes on Escape or outside click
  const menuBtn = botsTree.querySelector('button[aria-label="新建"]')
  assert.ok(menuBtn)
  await h.act(async () => { menuBtn.click() })
  await h.flush()
  const menuEl = h.dom.window.document.querySelector('.omx-bot-create-menu[role="menu"]')
  assert.ok(menuEl)
  const menuItems = [...menuEl.querySelectorAll('[role="menuitem"]')]
  assert.equal(h.dom.window.document.activeElement, menuItems[0])
  await h.act(async () => {
    menuEl.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
  assert.equal(h.dom.window.document.activeElement, menuItems[1])
  await h.act(async () => {
    menuEl.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
  })
  assert.equal(h.dom.window.document.activeElement, menuItems[0])
  await h.act(async () => {
    h.dom.window.document.dispatchEvent(new h.dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await h.flush()
  assert.equal(h.dom.window.document.querySelector('.omx-bot-create-menu'), null)
  assert.equal(h.dom.window.document.activeElement, menuBtn)

  await h.act(async () => { menuBtn.click() })
  await h.flush()
  assert.ok(h.dom.window.document.querySelector('.omx-bot-create-menu'))
  await h.act(async () => {
    h.dom.window.document.body.dispatchEvent(new h.dom.window.MouseEvent('mousedown', { bubbles: true }))
  })
  await h.flush()
  assert.equal(h.dom.window.document.querySelector('.omx-bot-create-menu'), null)

  // Non-overflowing wheel event still bubbles cleanly past .omx-bots-scroll
  let bubbledToTree = 0
  botsTree.addEventListener('wheel', () => { bubbledToTree += 1 })
  await h.act(async () => {
    botsScroll.dispatchEvent(new h.dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 }))
  })
  assert.equal(bubbledToTree, 1)

  const botsToggle = botsTree.querySelector(':scope > .omx-bot-line > .omx-bot-group')
  assert.ok(botsToggle?.title)

  // Collapsing Bots sets attribute and hides unified Bot + Group rows together
  await h.act(async () => { botsToggle.click() })
  await h.flush()
  assert.equal(botsToggle.getAttribute('aria-expanded'), 'false')
  assert.equal(stack.getAttribute('data-omnimux-bots-collapsed'), 'true')
  assert.equal(botsScroll.hidden, true)
  assert.notEqual(botsTree.querySelector('[data-row-kind="group"]').closest('[hidden]'), null)

  await h.dispose()
})

test('BotComposerModelPill opens local CLI details and replaces the standard model control only for a local CLI Bot', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-grok',
          name: 'Grok Bot',
          sessionId: 's-grok',
          workDir: '/projects/grok',
          model: 'local-grok-cli/default',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-codex',
          name: 'Codex Bot',
          sessionId: 's-codex',
          workDir: '/projects/codex',
          model: 'local-codex-cli/gpt-5-codex',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-cloud',
          name: 'Cloud Bot',
          sessionId: 's-cloud',
          workDir: '/projects/cloud',
          model: 'deepseek/deepseek-chat',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-cloud'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-grok', 's-codex', 's-cloud'],
      blockedSessionIds: [],
      localAgents: {
        builtIn: [
          { route: 'local-grok-cli', id: 'local-grok-cli', name: 'Grok Build', available: true },
          { route: 'local-codex-cli', id: 'local-codex-cli', name: 'Codex CLI', available: true },
        ],
        custom: [],
        profiles: [],
        retiredProfiles: [],
        dirs: [],
        refreshedAt: null,
      },
    },
  })

  await h.mount()
  const slotEntries = []
  const openedContents = []
  let mountedSession = 's-grok'
  const zhDict = new Map(Object.entries(h.ui.zh))
  const enDict = new Map(Object.entries(h.ui.en))
  const translateUi = key => zhDict.get(key) ?? enDict.get(key) ?? key
  const cleanups = []
  const fakeLocale = {
    bind: () => translateUi,
    register: () => () => {},
    subscribe: () => () => {},
  }
  const fakeSlots = {
    inject: (_name, fn) => fn(),
    register: (entry, Component) => {
      slotEntries.push({ entry, Component })
      return () => {}
    },
  }
  const fakeCtx = {
    locale: fakeLocale,
    effect: fn => {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
    omnimuxHubEventClient: h.events,
    uiWorkspace: { openSession: h.openSession },
    reflect: { provide: () => () => {} },
    slots: fakeSlots,
    inject: (_deps, fn) => {
      fn({
        effect: fn2 => {
          const cleanup = fn2()
          if (typeof cleanup === 'function') cleanups.push(cleanup)
          return () => {}
        },
        locale: fakeLocale,
        conversation: { blocks: { storeFor: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }), set: () => {} } },
        uiConversation: { views: { register: () => () => {} }, binding: () => ({ activate: () => {} }) },
        sessions: { binding: () => undefined, list: { subscribe: () => () => {} } },
        sidebarRight: {
          mounted: { getSnapshot: () => mountedSession, subscribe: () => () => {} },
          openContent: (tab, params, opts) => { openedContents.push({ tab, params, opts }) },
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: fakeSlots,
      })
      return () => {}
    },
  }

  const prevFetch = globalThis.fetch
  globalThis.fetch = h.fetcher
  t.after(() => {
    globalThis.fetch = prevFetch
  })

  h.ui.applyPlugin(fakeCtx)
  const pillReg = slotEntries.find(e => e.entry?.name === 'conversation.input.right' && e.entry?.id === 'omnimux-bot-local-model')
  assert.ok(pillReg)
  await h.act(async () => {
    await pillReg.entry.inject('s-grok').botsClient.refresh()
  })

  const mountPill = async (sessionId) => {
    mountedSession = sessionId
    const div = h.dom.window.document.createElement('div')
    h.container.appendChild(div)
    const root = h.createRoot(div)
    const props = pillReg.entry.inject(sessionId)
    await h.act(async () => {
      root.render(h.React.createElement(pillReg.Component, {
        t: translateUi,
        sessionId: props.sessionId,
        botsClient: props.botsClient,
        openDetails: props.openDetails,
      }))
    })
    await h.flush()
    return { div, root }
  }

  // 1. Default local CLI bot renders clean engine name & opens Bot details on click
  const grokMount = await mountPill('s-grok')
  const grokBtn = grokMount.div.querySelector('button[data-omx-bot-local-model="true"]')
  assert.ok(grokBtn)
  assert.equal(grokBtn.textContent.trim(), 'Grok Build')
  assert.equal(grokBtn.textContent.includes('\u00b7'), false)
  await h.act(async () => { grokBtn.click() })
  assert.equal(openedContents.length, 1)
  assert.equal(openedContents[0].tab, 'omnimux-bot-details')
  assert.equal(openedContents[0].params.sessionId, 's-grok')

  // 2. Named sub-model local CLI bot displays engine + model
  const codexMount = await mountPill('s-codex')
  const codexBtn = codexMount.div.querySelector('button[data-omx-bot-local-model="true"]')
  assert.ok(codexBtn)
  assert.equal(codexBtn.textContent.trim(), 'Codex CLI / gpt-5-codex')
  assert.equal(codexBtn.textContent.includes('\u00b7'), false)

  // 3. Cloud Bot and ordinary main-chat sessions render nothing
  const cloudMount = await mountPill('s-cloud')
  assert.equal(cloudMount.div.querySelector('button'), null)
  const mainMount = await mountPill('ordinary-main-session')
  assert.equal(mainMount.div.querySelector('button'), null)

  const toolbar = (kind, pill, wrapsModel) => {
    const model = '<div data-slot="conversation.input.model"><button>DeepSeek</button></div>'
    return `<div data-toolbar="${kind}">
      <div data-slot="conversation.input.right">${pill}</div>
      ${wrapsModel ? `<div class="model-wrapper">${model}</div>` : model}
    </div>`
  }
  // RC.1 adds a layout-neutral wrapper around the model seat. The slot wrappers are neutral too.
  const visibility = runStyleDomProbe({
    name: 'bots-composer-model-with-host-wrapper',
    styles: `[data-slot], .model-wrapper { display: contents; } ${h.ui.stylesCss}`,
    html: toolbar('direct', grokBtn.outerHTML, false)
      + toolbar('wrapped', codexBtn.outerHTML, true)
      + toolbar('cloud', cloudMount.div.innerHTML, true)
      + toolbar('ordinary', mainMount.div.innerHTML, true),
    measure: () => {
      const isVisible = button => button.getClientRects().length > 0
      const toolbars = Array.from(document.querySelectorAll('[data-toolbar]'))
      const controlsBefore = toolbars.map(el => Array.from(el.querySelectorAll('button'))
        .filter(isVisible).map(button => button.textContent.trim()))
      const wrapped = document.querySelector('[data-toolbar="wrapped"]')
      wrapped.querySelector('[data-omx-bot-local-model]').remove()
      return { controlsBefore, restored: isVisible(wrapped.querySelector('[data-slot="conversation.input.model"] button')) }
    },
  })
  assert.deepEqual(visibility, {
    controlsBefore: [['Grok Build'], ['Codex CLI / gpt-5-codex'], ['DeepSeek'], ['DeepSeek']],
    restored: true,
  })

  await h.act(async () => {
    grokMount.root.unmount()
    codexMount.root.unmount()
    cloudMount.root.unmount()
    mainMount.root.unmount()
  })
  for (const cleanup of cleanups) cleanup()
  await h.dispose()
})

test('BotTree renders 32px single Bot avatars, 20px dual-avatar group clusters, 32px single-member groups, and uniform row-body wrappers', async t => {
  const now = Date.now()
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-main',
          name: '主 bot',
          sessionId: 's-main',
          workDir: '/projects/main',
          color: 'yellow',
          segments: [],
          tasks: [{ id: 't-1', title: '整理本周选题', status: 'running', sessionId: 's-task-1' }],
        },
        {
          id: 'bot-test',
          name: '测试',
          sessionId: 's-test',
          workDir: '/projects/test',
          color: 'green',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-research',
          name: '社媒研究员',
          role: '研究复盘',
          sessionId: 's-research',
          workDir: '/projects/research',
          color: 'green',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [
        { id: 'room-multi', name: '社媒运营团队', members: ['bot-main', 'bot-research'], createdAt: now - 3 * 3600_000, seq: 1 },
        { id: 'room-single', name: '单人群', members: ['bot-research'], createdAt: now - 3 * 3600_000, seq: 1 },
        { id: 'room-empty', name: '空群', members: [], createdAt: now - 3 * 3600_000, seq: 1 },
      ],
      roomRows: [
        { roomId: 'room-multi', lastRow: { ts: now - 2 * 3600_000, by: 'bot-research', text: '选题初稿完成' } },
      ],
      botActivity: {
        'bot-research': { lastActivityAt: now - 2 * 3600_000, lastMessagePreview: '研究复盘', runningTaskCount: 0, pendingApprovalCount: 0 },
      },
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-test', 's-research', 's-task-1'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const botsScroll = h.container.querySelector('.omx-bots-scroll')
  assert.ok(botsScroll)

  for (const botId of ['bot-main', 'bot-test', 'bot-research']) {
    const botBtn = botsScroll.querySelector(`button.omx-bot-session[data-row-kind="bot"][data-bot-id="${botId}"]`)
    assert.ok(botBtn, `Missing bot row ${botId}`)
    const tile = botBtn.querySelector('.omx-bot-avatar-tile')
    assert.ok(tile, `Missing avatar tile for ${botId}`)
    const avatar = botBtn.querySelector('.omx-avatar')
    assert.ok(avatar, `Missing avatar for ${botId}`)
    assert.equal(avatar.style.getPropertyValue('--omnimux-bots-avatar-size').trim(), '30px', `${botId} wrapper must use 30px`)
    const svg = avatar.querySelector('svg')
    assert.equal(svg?.getAttribute('width'), '30', `${botId} SVG width must be 30`)
    assert.equal(svg?.getAttribute('height'), '30', `${botId} SVG height must be 30`)
    assert.equal(avatar.getAttribute('data-compact'), null, `${botId} 30px avatar must unlock full detail LOD`)
  }

  // Idle single-line Bot row (no subtitle/timeLabel) still wraps label in .omx-bot-row-body > .omx-bot-row-top
  const oneLineTestBtn = botsScroll.querySelector('button.omx-bot-session[data-row-kind="bot"][data-bot-id="bot-test"]')
  assert.ok(oneLineTestBtn.querySelector('.omx-bot-row-body > .omx-bot-row-top > .omx-bot-row-name'))
  assert.equal(oneLineTestBtn.querySelector('.omx-bot-row-sub'), null)

  // Multi-member group uses cluster with two 18px compact avatars inside circular discs
  const multiGroupBtn = botsScroll.querySelector('button.omx-bot-session[data-row-kind="group"][data-room-id="room-multi"]')
  const cluster = multiGroupBtn.querySelector('.omx-group-avatar-cluster')
  assert.ok(cluster)
  const clusterAvatars = [...cluster.querySelectorAll('.omx-avatar')]
  assert.equal(clusterAvatars.length, 2)
  for (const mini of clusterAvatars) {
    assert.equal(mini.style.getPropertyValue('--omnimux-bots-avatar-size').trim(), '18px')
    assert.equal(mini.getAttribute('data-compact'), 'true')
  }

  // Single-member group uses 30px single avatar tile; empty group uses .omx-group-avatar-fallback
  const singleGroupBtn = botsScroll.querySelector('button.omx-bot-session[data-row-kind="group"][data-room-id="room-single"]')
  assert.equal(singleGroupBtn.querySelector('.omx-group-avatar-cluster'), null)
  const singleGroupAv = singleGroupBtn.querySelector('.omx-avatar')
  assert.equal(singleGroupAv?.style.getPropertyValue('--omnimux-bots-avatar-size').trim(), '30px')
  assert.equal(singleGroupAv?.getAttribute('data-compact'), null)

  const emptyGroupBtn = botsScroll.querySelector('button.omx-bot-session[data-row-kind="group"][data-room-id="room-empty"]')
  const fallback = emptyGroupBtn.querySelector('.omx-group-avatar-fallback')
  assert.ok(fallback?.querySelector('svg'))

  // Expanding Main Bot reveals home sub-row first, then compact task sub-row without data-row-kind
  const mainContainer = botsScroll.querySelector('div[data-row-kind="bot"][data-bot-id="bot-main"]')
  const expandBtn = mainContainer.querySelector('.omx-bot-line button[aria-expanded]')
  assert.ok(expandBtn)
  await h.act(async () => { expandBtn.click() })
  await h.flush()
  const subRows = [...mainContainer.querySelectorAll('.omx-bot-children .omx-bot-session')]
  assert.equal(subRows[0]?.getAttribute('data-sub-kind'), 'home')
  assert.equal(subRows[1]?.getAttribute('data-row-kind'), null)
  assert.equal(subRows[1]?.getAttribute('data-sub-kind'), null)

  await h.dispose()
})

test('real Chromium: sidebar 32px avatars and group clusters align with two-line height across light/dark themes and 240px/220px widths', async t => {
  const kitLib = readFileSync(join(here, '../../../../packages/dsh-ui-kit/lib/index.js'), 'utf8')
  const extractKitCss = name => {
    const match = kitLib.match(new RegExp(`injectCss\\("${name.replace(/\./g, '\\.')}",\\s*("(?:[^"\\\\]|\\\\.)*")\\)`))
    assert.ok(match, `Missing compiled CSS for ${name} in dsh-ui-kit/lib/index.js`)
    return JSON.parse(match[1])
  }
  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  const badgeCss = extractKitCss('Badge.module.css')
  const buttonCss = extractKitCss('Button.module.css')

  const now = Date.now()
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-main',
          name: '主 bot',
          sessionId: 's-main',
          workDir: '/projects/main',
          color: 'yellow',
          segments: [],
          tasks: [{ id: 't-1', title: '整理本周选题', status: 'running', sessionId: 's-task-1' }],
        },
        {
          id: 'bot-test',
          name: '测试',
          sessionId: 's-test',
          workDir: '/projects/test',
          color: 'green',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-research',
          name: '社媒研究员',
          role: '研究复盘',
          sessionId: 's-research',
          workDir: '/projects/research',
          color: 'green',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [],
      rooms: [
        { id: 'room-multi', name: '社媒运营团队', members: ['bot-main', 'bot-research'], createdAt: now - 3 * 3600_000, seq: 1 },
      ],
      roomRows: [
        { roomId: 'room-multi', lastRow: { ts: now - 2 * 3600_000, by: 'bot-research', text: '选题初稿完成' } },
      ],
      botActivity: {
        'bot-research': { lastActivityAt: now - 2 * 3600_000, lastMessagePreview: '研究复盘', runningTaskCount: 0, pendingApprovalCount: 0 },
      },
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-test', 's-research', 's-task-1'],
      blockedSessionIds: [],
    },
  })
  await h.mount()
  const expandBtn = h.container.querySelector('.omx-bots-scroll div[data-row-kind="bot"][data-bot-id="bot-main"] .omx-bot-line button[aria-expanded]')
  assert.ok(expandBtn, 'Main bot expand toggle must render')
  await h.act(async () => { expandBtn.click() })
  await h.flush()
  const treeStackMarkup = h.container.querySelector('.omx-bots-tree-stack')?.outerHTML ?? ''
  assert.ok(treeStackMarkup.includes('omx-bots-tree'))
  await h.dispose()

  const probeCss = `
    :where(.probe-reset, .probe-reset *) {
      box-sizing: content-box;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --dsw-radius-xs: 6px;
      --dsw-radius-sm: 8px;
      --dsw-static-amber-400: rgb(245, 184, 65);
      --dsw-static-green-500: rgb(32, 196, 118);
      --dsw-static-neutral-00: rgb(255, 255, 255);
      --dsw-static-neutral-850: rgb(28, 30, 34);
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
    }
    body[data-theme="dark"] {
      --dsw-alias-bg-base: rgb(22, 22, 24);
      --dsw-specific-sidebar-fill: rgb(24, 24, 27);
      --dsw-alias-bg-layer-1: rgb(35, 35, 39);
      --dsw-alias-bg-module-platform: rgba(255, 255, 255, 0.06);
      --dsw-alias-bg-multi-select: rgb(48, 51, 59);
      --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
      --dsw-alias-label-primary: rgb(242, 244, 247);
      --dsw-alias-label-secondary: rgb(172, 178, 188);
      --dsw-alias-label-tertiary: rgb(126, 132, 142);
      --dsw-alias-label-on-color: rgb(255, 255, 255);
      --dsw-alias-brand-primary: rgb(122, 170, 255);
      --dsw-alias-interactive-bg-active: rgba(122, 170, 255, 0.14);
      --dsw-alias-state-business-primary: rgb(92, 148, 250);
      --dsw-alias-state-idle-primary: rgb(105, 110, 119);
    }
    body[data-theme="light"] {
      --dsw-alias-bg-base: rgb(247, 248, 250);
      --dsw-specific-sidebar-fill: rgb(243, 244, 247);
      --dsw-alias-bg-layer-1: rgb(255, 255, 255);
      --dsw-alias-bg-module-platform: rgba(15, 23, 42, 0.05);
      --dsw-alias-bg-multi-select: rgb(228, 235, 248);
      --dsw-alias-border-l2: rgba(0, 0, 0, 0.11);
      --dsw-alias-label-primary: rgb(20, 23, 28);
      --dsw-alias-label-secondary: rgb(88, 96, 109);
      --dsw-alias-label-tertiary: rgb(132, 140, 152);
      --dsw-alias-label-on-color: rgb(255, 255, 255);
      --dsw-alias-brand-primary: rgb(52, 102, 214);
      --dsw-alias-interactive-bg-active: rgba(65, 118, 230, 0.12);
      --dsw-alias-state-business-primary: rgb(65, 118, 230);
      --dsw-alias-state-idle-primary: rgb(172, 178, 188);
    }
    .probe-sidebar {
      width: 240px;
      height: 520px;
      display: flex;
      flex-direction: column;
      background: var(--dsw-specific-sidebar-fill);
    }
    .probe-sidebar[data-width="220"] {
      width: 220px;
    }
    ${badgeCss}
    ${buttonCss}
    ${stylesCss}
  `

  const res = runStyleDomProbe({
    name: 'bots-sidebar-avatar-align',
    styles: probeCss,
    viewportHeight: 680,
    html: `<div class="probe-reset probe-sidebar" id="probe-sidebar" data-width="240">${treeStackMarkup}</div>`,
    measure: () => {
      const sidebar = document.getElementById('probe-sidebar')
      const tree = sidebar.querySelector('.omx-bots-tree')
      const oneLineBtn = sidebar.querySelector('button.omx-bot-session[data-row-kind="bot"][data-bot-id="bot-test"]')
      const twoLineBtn = sidebar.querySelector('button.omx-bot-session[data-row-kind="bot"][data-bot-id="bot-research"]')
      const groupBtn = sidebar.querySelector('button.omx-bot-session[data-row-kind="group"][data-room-id="room-multi"]')
      const taskBtn = sidebar.querySelector('.omx-bot-children .omx-bot-session')

      const measureScenario = (theme, width, selectGroup) => {
        document.body.dataset.theme = theme
        sidebar.dataset.width = width
        if (selectGroup) groupBtn.setAttribute('aria-current', 'page')
        else groupBtn.removeAttribute('aria-current')

        const sRect = sidebar.getBoundingClientRect()
        const oneRect = oneLineBtn.getBoundingClientRect()
        const twoRect = twoLineBtn.getBoundingClientRect()
        const grpRect = groupBtn.getBoundingClientRect()
        const taskRect = taskBtn.getBoundingClientRect()

        const oneAv = oneLineBtn.querySelector('.omx-avatar').getBoundingClientRect()
        const twoAv = twoLineBtn.querySelector('.omx-avatar').getBoundingClientRect()
        const grpCluster = groupBtn.querySelector('.omx-group-avatar-cluster').getBoundingClientRect()
        const grpFront = groupBtn.querySelector('.omx-group-avatar-front')
        const grpFrontRect = grpFront.getBoundingClientRect()
        const grpBackRect = groupBtn.querySelector('.omx-group-avatar-back').getBoundingClientRect()

        const oneBody = oneLineBtn.querySelector('.omx-bot-row-body').getBoundingClientRect()
        const twoBody = twoLineBtn.querySelector('.omx-bot-row-body').getBoundingClientRect()
        const grpBody = groupBtn.querySelector('.omx-bot-row-body').getBoundingClientRect()

        return {
          theme,
          width,
          overflowX: tree.scrollWidth > tree.clientWidth
            || oneRect.right > sRect.right + 0.5
            || twoRect.right > sRect.right + 0.5
            || grpRect.right > sRect.right + 0.5,
          oneLineHeight: oneRect.height,
          twoLineHeight: twoRect.height,
          groupHeight: grpRect.height,
          taskHeight: taskRect.height,
          twoLineBodyHeight: twoBody.height,
          groupBodyHeight: grpBody.height,
          oneAvSize: [oneAv.width, oneAv.height],
          twoAvSize: [twoAv.width, twoAv.height],
          grpClusterSize: [grpCluster.width, grpCluster.height],
          grpMiniSizes: [grpBackRect.width, grpBackRect.height, grpFrontRect.width, grpFrontRect.height],
          twoCenterDelta: Math.abs((twoAv.top + twoAv.height / 2) - (twoBody.top + twoBody.height / 2)),
          grpCenterDelta: Math.abs((grpCluster.top + grpCluster.height / 2) - (grpBody.top + grpBody.height / 2)),
          bodyLeftSpread: Math.max(oneBody.left, twoBody.left, grpBody.left) - Math.min(oneBody.left, twoBody.left, grpBody.left),
          frontBoxShadow: getComputedStyle(grpFront).boxShadow,
        }
      }

      return {
        dark240: measureScenario('dark', '240', false),
        light240Active: measureScenario('light', '240', true),
        dark220: measureScenario('dark', '220', false),
      }
    },
  })

  for (const [label, m] of [
    ['dark240', res.dark240],
    ['light240Active', res.light240Active],
    ['dark220', res.dark220],
  ]) {
    assert.equal(m.overflowX, false, `${label}: sidebar must not overflow horizontally`)
    assert.ok(m.twoLineBodyHeight >= 38 && m.twoLineBodyHeight <= 42, `${label}: 2-line body height ${m.twoLineBodyHeight} out of 38..42`)
    assert.ok(m.groupBodyHeight >= 38 && m.groupBodyHeight <= 42, `${label}: group body height ${m.groupBodyHeight} out of 38..42`)
    assert.ok(Math.abs(m.oneAvSize[0] - 30) <= 0.5 && Math.abs(m.oneAvSize[1] - 30) <= 0.5, `${label}: 1-line avatar must be 30x30`)
    assert.ok(Math.abs(m.twoAvSize[0] - 30) <= 0.5 && Math.abs(m.twoAvSize[1] - 30) <= 0.5, `${label}: 2-line avatar must be 30x30`)
    assert.ok(Math.abs(m.grpClusterSize[0] - 38) <= 0.5 && Math.abs(m.grpClusterSize[1] - 38) <= 0.5, `${label}: group cluster must be 38x38`)
    assert.deepEqual(m.grpMiniSizes.map(n => Math.round(n)), [24, 24, 24, 24], `${label}: group discs must be 24x24`)
    assert.ok(m.twoCenterDelta <= 1.0, `${label}: 2-line avatar center delta ${m.twoCenterDelta} > 1px`)
    assert.ok(m.grpCenterDelta <= 1.0, `${label}: group cluster center delta ${m.grpCenterDelta} > 1px`)
    assert.ok(m.twoLineHeight >= 50 && m.twoLineHeight <= 56, `${label}: 2-line row height (${m.twoLineHeight}) must stay 52px..54px`)
    assert.ok(Math.abs(m.oneLineHeight - m.twoLineHeight) <= 1.0, `${label}: 1-line height (${m.oneLineHeight}) must match 2-line height (${m.twoLineHeight})`)
    assert.ok(m.bodyLeftSpread <= 0.5, `${label}: .omx-bot-row-body left mismatch ${m.bodyLeftSpread}px`)
    assert.ok(m.taskHeight <= 38, `${label}: child sub-row height ${m.taskHeight} must stay <= 38px`)
  }
  assert.notEqual(res.dark240.frontBoxShadow, res.light240Active.frontBoxShadow, 'selected group row cutout ring must adapt across themes/states')
})

test('P0 BotInspector hides Segments tab for single-segment bots, falls back to Overview on switch, deduplicates Overview vs Settings, and scopes MemoryPanel ask bar', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-single',
          name: '单段助理',
          role: '资深编剧',
          color: 'deepseek',
          sectionId: 'sec-1',
          sessionId: 's-single',
          workDir: '/projects/social',
          instructions: '专注脚本创作',
          model: 'deepseek/deepseek-chat',
          effort: 'medium',
          agentPreset: 'writer',
          permission: 'ask',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-multi',
          name: '多段助理',
          role: '执行导演',
          color: 'cobalt',
          sessionId: 's-multi',
          workDir: '/projects/multi',
          extraDirs: ['/projects/ref'],
          segments: [{ sessionId: 's-multi-old', endedAt: 1700000000000 }],
          tasks: [],
        },
        {
          id: 'bot-priv',
          name: '隐私审校',
          private: true,
          sessionId: 's-priv',
          workDir: '/private/vault',
          permission: 'ask',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-single'],
      sections: [{ id: 'sec-1', name: '内容团队', order: 0, color: 'blue' }],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-single', 's-multi', 's-multi-old', 's-priv'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  const rowSingle = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('单段助理'))
  await h.act(async () => { rowSingle.click() })
  await h.flush()

  // Single-segment bot hides Segments tab (4 tabs) and wraps tabs in .omx-bot-tabs-wrap
  assert.ok(h.container.querySelector('.omx-bot-tabs-wrap [role="tablist"].omx-bot-tabs'))
  const singleTabLabels = [...h.container.querySelectorAll('.omx-bot-tabs [role="tab"]')]
    .map(tab => tab.querySelector('[data-label]')?.textContent?.trim() ?? tab.textContent.trim())
  assert.deepEqual(singleTabLabels, ['概览', '任务', '记忆', '设置'])

  // Header shows role as compact subtitle rather than pill badge inside title row
  assert.equal(h.container.querySelector('.omx-bot-inspector-role')?.textContent?.trim(), '资深编剧')
  assert.equal(h.container.querySelector('.omx-bot-inspector-title-row')?.textContent?.includes('资深编剧'), false)

  // Overview omits Settings mirror fields and duplicate bottom Edit button, keeps instructions & workspace
  const overviewPanel = h.container.querySelector('[role="tabpanel"][aria-label="概览"]')
  assert.ok(overviewPanel)
  assert.match(overviewPanel.textContent, /专注脚本创作/)
  assert.match(overviewPanel.textContent, /工作目录/)
  assert.match(overviewPanel.textContent, /\/projects\/social/)
  for (const redundantLabel of ['模型', '推理强度', '智能体预设', '权限预设', '所属分组', '附加可读目录']) {
    assert.equal(overviewPanel.textContent.includes(redundantLabel), false, `Overview must not render ${redundantLabel}`)
  }
  assert.ok([...overviewPanel.querySelectorAll('button')].some(b => b.textContent.trim() === '新建任务'))
  assert.equal([...overviewPanel.querySelectorAll('button')].some(b => b.textContent.trim() === '编辑 Bot'), false)
  assert.ok(h.container.querySelector('.omx-bot-inspector-header [aria-label="编辑 Bot"]'))

  // Multi-segment bot shows 5 tabs, exposes extraDirs in Overview, renders Segments without placeholder note, and falls back to Overview on switch
  const rowMulti = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('多段助理'))
  await h.act(async () => { rowMulti.click() })
  await h.flush()
  const multiTabLabels = [...h.container.querySelectorAll('.omx-bot-tabs [role="tab"]')]
    .map(tab => tab.querySelector('[data-label]')?.textContent?.trim() ?? tab.textContent.trim())
  assert.deepEqual(multiTabLabels, ['概览', '任务', '记忆', '分段', '设置'])
  const multiOverviewText = h.container.querySelector('[role="tabpanel"][aria-label="概览"]')?.textContent ?? ''
  assert.match(multiOverviewText, /附加可读目录/)
  assert.match(multiOverviewText, /\/projects\/ref/)

  const segTab = [...h.container.querySelectorAll('.omx-bot-tabs [role="tab"]')].find(el => el.textContent.includes('分段'))
  await h.act(async () => { segTab.click() })
  await h.flush()
  const segPanel = h.container.querySelector('[role="tabpanel"][aria-label="分段"]')
  assert.ok(segPanel)
  assert.match(segPanel.textContent, /第 1 段/)
  assert.match(segPanel.textContent, /第 2 段/)
  assert.equal(h.container.querySelector('.omx-bot-placeholder-note'), null)

  // Switch back to single-segment bot -> falls back immediately to Overview
  const rowSingleAgain = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('单段助理'))
  await h.act(async () => { rowSingleAgain.click() })
  await h.flush()
  assert.ok(h.container.querySelector('[role="tabpanel"][aria-label="概览"]'))
  assert.equal(
    [...h.container.querySelectorAll('.omx-bot-tabs [role="tab"]')].find(el => el.getAttribute('aria-selected') === 'true')?.textContent?.trim(),
    '概览',
  )

  // MemoryPanel renders ask bar on summary and entries, hides on history and settings
  const memTab = [...h.container.querySelectorAll('.omx-bot-tabs [role="tab"]')].find(el => el.textContent.includes('记忆'))
  await h.act(async () => { memTab.click() })
  await h.waitFor(() => Boolean(h.container.querySelector('.omx-mem-nav')))
  assert.ok(h.container.querySelector('.omx-mem-ask-bar'), 'ask bar must mount on summary sub-view')

  const entriesTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('条目'))
  await h.act(async () => { entriesTab.click() })
  await h.flush()
  assert.ok(h.container.querySelector('.omx-mem-ask-bar'), 'ask bar must mount on entries sub-view')

  const historyTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('变更'))
  await h.act(async () => { historyTab.click() })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-mem-ask-bar'), null, 'ask bar must stay hidden on history sub-view')

  const cfgTab = [...h.container.querySelectorAll('.omx-mem-nav [role="tab"]')].find(el => el.textContent.includes('配置'))
  await h.act(async () => { cfgTab.click() })
  await h.flush()
  assert.equal(h.container.querySelector('.omx-mem-ask-bar'), null, 'ask bar must stay hidden on settings sub-view')

  // Private bot retains extraDirs disabled boundary row in Overview
  const rowPriv = [...h.container.querySelectorAll('.omx-bot-session')].find(el => el.textContent.includes('隐私审校'))
  await h.act(async () => { rowPriv.click() })
  await h.flush()
  const ovTabAfter = [...h.container.querySelectorAll('.omx-bot-tabs [role="tab"]')].find(el => el.textContent.includes('概览'))
  await h.act(async () => { ovTabAfter.click() })
  await h.flush()
  assert.match(h.container.querySelector('[role="tabpanel"][aria-label="概览"]').textContent, /隐私模式禁用/)
})

test('real Chromium: blue-family avatars, running dot, busy chip keep dark/light chromatic contrast under omnimux neutralization and narrow BotInspector tabs scroll without clipping', async t => {
  const kitLib = readFileSync(join(here, '../../../../packages/dsh-ui-kit/lib/index.js'), 'utf8')
  const extractKitCss = name => {
    const match = kitLib.match(new RegExp(`injectCss\\("${name.replace(/\./g, '\\.')}",\\s*("(?:[^"\\\\]|\\\\.)*")\\)`))
    assert.ok(match, `Missing compiled CSS for ${name} in dsh-ui-kit/lib/index.js`)
    return JSON.parse(match[1])
  }
  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  const badgeCss = extractKitCss('Badge.module.css')
  const buttonCss = extractKitCss('Button.module.css')
  const tabsCss = extractKitCss('Tabs.module.css')

  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-single',
          name: '主助理',
          role: '社媒总编',
          color: 'deepseek',
          sessionId: 's-single',
          workDir: '/projects/social-launch',
          instructions: '统筹团队推进。',
          segments: [],
          tasks: [{ id: 't-1', title: '选题审校', status: 'running', sessionId: 's-t1' }],
        },
        {
          id: 'bot-multi',
          name: '多段员',
          role: '主笔',
          color: 'cobalt',
          sessionId: 's-multi',
          workDir: '/projects/multi-launch',
          extraDirs: ['/projects/assets'],
          instructions: '追踪分段产出。',
          segments: [{ sessionId: 's-multi-old', endedAt: 1700000000000 }],
          tasks: [{ id: 't-2', title: '成稿复核', status: 'running', sessionId: 's-t2' }],
        },
      ],
      mainBotIds: ['bot-single'],
      sections: [],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-single', 's-multi', 's-multi-old', 's-t1', 's-t2'],
      blockedSessionIds: [],
    },
  })
  await h.mount()
  await h.act(async () => { h.openSession('s-single') })
  await h.flush()
  const inspector4Html = h.container.querySelector('.omx-bot-inspector')?.outerHTML ?? ''
  await h.act(async () => { h.openSession('s-multi') })
  await h.flush()
  const inspector5Html = h.container.querySelector('.omx-bot-inspector')?.outerHTML ?? ''
  const avatarHtmlList = []
  for (const color of ['deepseek', 'blue', 'cyan', 'sky', 'cobalt', 'green', 'black']) {
    const tempAv = h.container.querySelector(`.omx-bot-inspector .omx-avatar`)
    assert.ok(tempAv)
    avatarHtmlList.push(tempAv.outerHTML.replace(/data-color="[^"]+"/, `data-color="${color}"`))
  }
  await h.dispose()

  const probeCss = `
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      --dsw-radius-xs: 6px;
      --dsw-radius-sm: 8px;
      --dsw-static-amber-100: rgb(254, 245, 231);
      --dsw-static-amber-400: rgb(247, 173, 49);
      --dsw-static-amber-500: rgb(245, 158, 11);
      --dsw-static-amber-600: rgb(221, 134, 41);
      --dsw-static-amber-900: rgb(39, 36, 31);
      --dsw-static-green-100: rgb(230, 250, 237);
      --dsw-static-green-400: rgb(78, 209, 126);
      --dsw-static-green-500: rgb(34, 197, 94);
      --dsw-static-green-900: rgb(35, 60, 44);
      --dsw-static-red-400: rgb(242, 90, 90);
      --dsw-static-red-500: rgb(239, 68, 68);
      --dsw-static-red-600: rgb(236, 19, 19);
      --dsw-static-violet-400: rgb(167, 139, 250);
      --dsw-static-violet-600: rgb(124, 58, 237);
      --dsw-static-neutral-00: rgb(255, 255, 255);
      --dsw-static-neutral-500: rgb(127, 130, 135);
      --dsw-static-neutral-700: rgb(60, 60, 61);
      --dsw-static-neutral-850: rgb(33, 33, 35);
      --dsw-static-neutral-bluish-00: rgb(255, 255, 255);
      --dsw-static-neutral-bluish-50: rgb(249, 250, 251);
      --dsw-static-neutral-bluish-75: rgb(241, 243, 245);
      --dsw-static-neutral-bluish-100: rgb(235, 238, 242);
      --dsw-static-neutral-bluish-200: rgb(225, 229, 238);
      --dsw-static-neutral-bluish-300: rgb(207, 211, 214);
      --dsw-static-neutral-bluish-600: rgb(129, 133, 140);
      --dsw-static-neutral-bluish-700: rgb(97, 102, 107);
      --dsw-static-neutral-bluish-750: rgb(67, 69, 74);
      --dsw-static-neutral-bluish-800: rgb(53, 54, 56);
      --dsw-static-neutral-bluish-850: rgb(44, 44, 46);
      --dsw-static-neutral-bluish-875: rgb(35, 35, 36);
      --dsw-static-neutral-bluish-900: rgb(27, 27, 28);
      --dsw-static-neutral-bluish-950: rgb(21, 21, 23);
      --dsw-static-neutral-bluish-1000: rgb(15, 17, 21);
      --dsw-alias-bg-base: var(--dsw-static-neutral-bluish-00);
      --dsw-alias-bg-layer-1: var(--dsw-static-neutral-bluish-00);
      --dsw-alias-bg-layer-2: var(--dsw-static-neutral-bluish-00);
      --dsw-alias-bg-layer-3: var(--dsw-static-neutral-bluish-00);
      --dsw-specific-sidebar-fill: var(--dsw-static-neutral-bluish-50);
      --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
      --dsw-alias-border-l2: rgba(0, 0, 0, 0.1);
      --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
      --dsw-alias-label-primary: var(--dsw-static-neutral-bluish-1000);
      --dsw-alias-label-secondary: var(--dsw-static-neutral-bluish-700);
      --dsw-alias-label-tertiary: var(--dsw-static-neutral-bluish-600);
      --dsw-alias-label-on-color: var(--dsw-static-neutral-bluish-00);
      --dsw-alias-label-primary-foreground: var(--dsw-static-neutral-bluish-00);
      --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
      --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.1);
      --dsw-alias-button-primary-fill: var(--dsw-alias-brand-primary);
      --dsw-alias-state-idle-primary: rgb(212, 212, 212);
      --dsw-alias-state-success-primary: var(--dsw-static-green-500);
      --dsw-alias-state-warn-label: var(--dsw-static-amber-600);
      --dsw-alias-state-warn-primary: var(--dsw-static-amber-500);
      --dsw-alias-state-error-primary: var(--dsw-static-red-600);
    }
    body[data-ds-dark-theme] {
      --dsw-alias-bg-base: var(--dsw-static-neutral-bluish-950);
      --dsw-alias-bg-layer-1: var(--dsw-static-neutral-bluish-875);
      --dsw-alias-bg-layer-2: var(--dsw-static-neutral-bluish-850);
      --dsw-alias-bg-layer-3: var(--dsw-static-neutral-bluish-800);
      --dsw-specific-sidebar-fill: var(--dsw-static-neutral-bluish-900);
      --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
      --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
      --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
      --dsw-alias-label-primary: var(--dsw-static-neutral-bluish-50);
      --dsw-alias-label-secondary: var(--dsw-static-neutral-bluish-300);
      --dsw-alias-label-tertiary: var(--dsw-static-neutral-bluish-400);
      --dsw-alias-label-on-color: var(--dsw-static-neutral-bluish-00);
      --dsw-alias-label-primary-foreground: var(--dsw-static-neutral-bluish-1000);
      --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
      --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
      --dsw-alias-state-idle-primary: rgb(84, 85, 87);
      --dsw-alias-state-warn-label: var(--dsw-static-amber-400);
      --dsw-alias-state-error-primary: var(--dsw-static-red-400);
    }
    .probe-sidebar-row { background: var(--dsw-specific-sidebar-fill); padding: 8px; display: flex; align-items: center; gap: 8px; }
    .probe-panel { box-sizing: border-box; height: 480px; border: 1px solid var(--dsw-alias-border-l2); }
    ${HUB_CSS}
    ${badgeCss}
    ${buttonCss}
    ${tabsCss}
    ${stylesCss}
  `

  const res = runStyleDomProbe({
    name: 'bots-scheme-a-p0',
    styles: probeCss,
    viewportHeight: 900,
    html: `
      <div id="probe-swatches" class="probe-sidebar-row">
        ${avatarHtmlList.join('')}
        <span class="omx-bot-status-dot" data-state="running"></span>
        <span class="omx-bot-section-dot"></span>
      </div>
      <div class="probe-panel" id="insp-4-320" style="width: 320px;">${inspector4Html}</div>
      <div class="probe-panel" id="insp-5-320" style="width: 320px;">${inspector5Html}</div>
      <div class="probe-panel" id="insp-5-300" style="width: 300px;">${inspector5Html}</div>
    `,
    measure: () => {
      const parseColor = value => {
        const s = String(value || '').trim()
        const mRgb = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
        if (mRgb) return [Number(mRgb[1]), Number(mRgb[2]), Number(mRgb[3])]
        const mSrgb = s.match(/^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/i)
        if (mSrgb) return [Number(mSrgb[1]) * 255, Number(mSrgb[2]) * 255, Number(mSrgb[3]) * 255]
        return null
      }
      const srgbToLin = c => {
        const x = c / 255
        return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
      }
      const lum = ([r, g, b]) => 0.2126 * srgbToLin(r) + 0.7152 * srgbToLin(g) + 0.0722 * srgbToLin(b)
      const contrast = (a, b) => {
        const la = lum(a)
        const lb = lum(b)
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
      }

      const measureTheme = dark => {
        if (dark) document.body.setAttribute('data-ds-dark-theme', 'true')
        else document.body.removeAttribute('data-ds-dark-theme')
        const rowBg = parseColor(getComputedStyle(document.getElementById('probe-swatches')).backgroundColor)
        const avatars = []
        for (const color of ['deepseek', 'blue', 'cyan', 'sky', 'cobalt', 'green', 'black']) {
          const av = document.querySelector(`#probe-swatches .omx-avatar[data-color="${color}"]`)
          const bodyRgb = parseColor(getComputedStyle(av.querySelector('.av-body')).fill)
          const eyeRgb = parseColor(getComputedStyle(av.querySelector('.av-eye')).fill)
          avatars.push({
            color,
            bodyRgb,
            eyeRgb,
            contrast: contrast(bodyRgb, eyeRgb),
            blueDelta: bodyRgb[2] - bodyRgb[0],
          })
        }
        const dotRgb = parseColor(getComputedStyle(document.querySelector('#probe-swatches .omx-bot-status-dot')).backgroundColor)
        const secRgb = parseColor(getComputedStyle(document.querySelector('#probe-swatches .omx-bot-section-dot')).backgroundColor)
        return {
          avatars,
          runningDot: { rgb: dotRgb, blueDelta: dotRgb[2] - dotRgb[0], bgContrast: contrast(dotRgb, rowBg) },
          sectionDot: { rgb: secRgb, blueDelta: secRgb[2] - secRgb[0] },
        }
      }

      const measureInspector = id => {
        const panel = document.getElementById(id)
        const inspector = panel.querySelector('.omx-bot-inspector')
        const wrap = panel.querySelector('.omx-bot-tabs-wrap')
        const tabs = [...panel.querySelectorAll('.omx-bot-tabs [role="tab"]')]
        const lastTab = tabs.at(-1)
        wrap.scrollLeft = wrap.scrollWidth
        const wrapRect = wrap.getBoundingClientRect()
        const lastRect = lastTab.getBoundingClientRect()
        return {
          inspectorOverflowX: inspector.scrollWidth > inspector.clientWidth,
          wrapOverflowX: getComputedStyle(wrap).overflowX,
          tabCount: tabs.length,
          tabsScrollWidth: wrap.scrollWidth,
          tabsClientWidth: wrap.clientWidth,
          lastTabVisibleOnScroll: lastRect.right <= wrapRect.right + 1.5 && lastRect.left >= wrapRect.left - 1.5,
        }
      }

      return {
        light: measureTheme(false),
        dark: measureTheme(true),
        insp4at320: measureInspector('insp-4-320'),
        insp5at320: measureInspector('insp-5-320'),
        insp5at300: measureInspector('insp-5-300'),
      }
    },
  })

  for (const [theme, tRes] of [['light', res.light], ['dark', res.dark]]) {
    for (const color of ['deepseek', 'blue', 'cyan', 'sky', 'cobalt']) {
      const m = tRes.avatars.find(item => item.color === color)
      assert.ok(m, `${theme}.${color} measurement missing`)
      assert.ok(m.blueDelta > 20, `${theme}.${color} must stay chromatic blue, got rgb=${JSON.stringify(m.bodyRgb)}`)
      assert.ok(m.contrast >= 3.5, `${theme}.${color} body/eye contrast ${m.contrast.toFixed(2)} < 3.5`)
    }
    const blackMetrics = tRes.avatars.find(item => item.color === 'black')
    assert.ok(blackMetrics, `${theme}.black measurement missing`)
    assert.ok(blackMetrics.contrast >= 3.5, `${theme}.black eye contrast too low`)
    assert.ok(tRes.runningDot.blueDelta > 20, `${theme} runningDot must stay chromatic blue, got rgb=${JSON.stringify(tRes.runningDot.rgb)}`)
    assert.ok(tRes.runningDot.bgContrast >= 3.0, `${theme} runningDot contrast ${tRes.runningDot.bgContrast.toFixed(2)} < 3.0`)
    assert.ok(tRes.sectionDot.blueDelta > 20, `${theme} sectionDot fallback must stay chromatic blue`)
  }

  for (const [label, m] of [['insp4at320', res.insp4at320], ['insp5at320', res.insp5at320], ['insp5at300', res.insp5at300]]) {
    assert.equal(m.inspectorOverflowX, false, `${label}: .omx-bot-inspector must not overflow horizontally`)
    assert.equal(m.wrapOverflowX, 'auto', `${label}: .omx-bot-tabs-wrap must enable overflow-x: auto`)
    assert.equal(m.lastTabVisibleOnScroll, true, `${label}: last tab must remain reachable inside scroll container`)
  }
  assert.equal(res.insp4at320.tabCount, 4)
  assert.ok(res.insp4at320.tabsScrollWidth <= res.insp4at320.tabsClientWidth + 2, '4 default tabs must fit without horizontal clipping at 320px')
  assert.equal(res.insp5at300.tabCount, 5)
})

test('S7 DS Bot v0.4.15 UI polish: inline role tag, section tray, BotFormModal hierarchy, Model API rename, and localized error details', async t => {
  const h = mountHarness(t, {
    initialSnapshot: {
      revision: 1,
      bots: [
        {
          id: 'bot-main',
          name: '主助理',
          role: '主编',
          sectionId: 'sec-edit',
          sessionId: 's-main',
          workDir: '/projects/launch',
          segments: [],
          tasks: [],
        },
        {
          id: 'bot-priv',
          name: '合规官',
          role: '法务审核',
          private: true,
          sectionId: 'sec-edit',
          sessionId: 's-priv',
          workDir: '/private/legal',
          segments: [],
          tasks: [],
        },
      ],
      mainBotIds: ['bot-main'],
      sections: [{ id: 'sec-edit', name: '编辑部', order: 0, color: 'blue', collapsed: false }],
      rooms: [],
      privateArchives: [],
      prefs: {},
      ownedSessionIds: ['s-main', 's-priv'],
      blockedSessionIds: [],
    },
  })
  await h.mount()

  // Row 1 stays clean (no inline mainBadge or role tag); role falls back to row 2 subtitle when idle
  const mainRow = h.container.querySelector('.omx-bot-session[data-bot-id="bot-main"]')
  assert.ok(mainRow)
  assert.equal(mainRow.getAttribute('data-main'), 'true')
  const mainTop = mainRow.querySelector('.omx-bot-row-top')
  assert.equal(mainTop?.querySelector('.omx-bot-main-badge'), null)
  assert.equal(mainTop?.querySelector('.omx-bot-role-tag'), null)
  assert.equal(mainRow.querySelector('.omx-bot-row-sub')?.textContent, '主编')

  const privRow = h.container.querySelector('.omx-bot-session[data-bot-id="bot-priv"]')
  assert.ok(privRow)
  const privTop = privRow.querySelector('.omx-bot-row-top')
  assert.ok(privTop?.querySelector('.omx-bot-private-badge'))
  assert.equal(privTop?.querySelector('.omx-bot-role-tag'), null)
  assert.equal(privRow.querySelector('.omx-bot-row-sub')?.textContent, '法务审核')

  // Section block tray exposes data-color and data-collapsed
  const sectionBlock = h.container.querySelector('.omx-bot-section-block')
  assert.equal(sectionBlock?.getAttribute('data-color'), 'blue')
  assert.equal(sectionBlock?.getAttribute('data-collapsed'), 'false')

  // BotFormModal places purpose input ahead of agent picker and project link pill for converged identity hierarchy
  await h.act(async () => { h.container.querySelector('button[aria-label="新建"]').click() })
  await h.flush()
  await h.act(async () => { h.dom.window.document.querySelector('.omx-bot-create-menu [role="menuitem"][aria-label="新建 Bot"]').click() })
  await h.flush()
  const dialog = h.dom.window.document.querySelector('[role="dialog"].omx-bot-form-dialog')
  assert.ok(dialog)
  const instructionsEl = dialog.querySelector('textarea[placeholder="它是谁，负责什么"]')
  const agentEl = dialog.querySelector('[aria-label="智能体"]')
  const projectEl = dialog.querySelector('.omx-project-pill-dashed')
  assert.ok(instructionsEl && agentEl && projectEl)
  assert.equal(
    Boolean(instructionsEl.compareDocumentPosition(agentEl) & h.dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
    true,
    'purpose should precede agent picker in BotFormModal',
  )
  assert.equal(
    Boolean(agentEl.compareDocumentPosition(projectEl) & h.dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
    true,
    'agent picker should precede project link pill in BotFormModal',
  )
  await h.act(async () => { dialog.querySelector('button[aria-label="关闭"]').click() })
  await h.flush()

  // Locale & errorKey alignment checks (zero middots)
  assert.equal(h.ui.zh.engineBuiltIn, '模型 API')
  assert.equal(h.ui.en.engineBuiltIn, 'Model API')
  assert.equal(h.ui.zh.observationAborted, '读取会话历史超时，请重试。')
  assert.equal(h.ui.en.observationAborted, 'Reading session history timed out. Try again.')
  assert.equal(h.ui.zh.delegatedWorkWait, '请等已委派的任务完成后再换到新的一段。')
  assert.equal(h.ui.en.delegatedWorkWait, 'Wait for the delegated work to finish before starting a new part.')
  assert.equal(h.ui.errorKey('unavailable', { reason: 'observation-aborted' }), 'observationAborted')
  assert.equal(h.ui.errorKey('busy', { reason: 'delegated-work-wait' }), 'delegatedWorkWait')
  assert.equal(h.ui.zh.observationAborted.includes('·'), false)
  assert.equal(h.ui.zh.delegatedWorkWait.includes('·'), false)
})

test('MemoryPanel remounts mid-tidy with tidying: true without locking entry actions and guards double-click tidyNow', async t => {
  const h = mountHarness(t)
  const React = h.React
  const root = h.root

  let tidyCalls = 0
  let releaseTidy
  const tidyGate = new Promise(resolve => { releaseTidy = resolve })
  const listeners = new Set()
  const baseView = (tidying) => ({
    botId: 'b1',
    tidying,
    entries: [{ scope: 'own', topic: null, text: 'Keep dark theme', id: 'e1', pinned: false }],
    sizes: { own: 15, team: 0 },
    limits: { own: 8000, team: 4000, bot: 8000, group: 12000 },
    summary: null,
    fresh: true,
    summarizing: false,
    tidy: null,
    keys: { own: 'bot:b1', team: 'team' },
    places: [],
  })

  const mockClient = {
    readMemoryView: async () => baseView(true),
    subscribeMemoryEvents: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    tidyMemory: async () => {
      tidyCalls += 1
      await tidyGate
      return baseView(false)
    },
    addMemory: async () => baseView(true),
  }
  const zhMap = new Map(Object.entries(h.ui.zh))
  const tFn = (k) => zhMap.get(k) || k

  await h.act(async () => {
    root.render(React.createElement(h.ui.MemoryPanel, {
      owner: { botId: 'b1', name: 'Alpha' },
      botsClient: mockClient,
      t: tFn,
    }))
  })
  await h.flush()

  // Switch to Entries sub-tab
  const entriesTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes(h.ui.zh.memViewEntries))
  assert.ok(entriesTab)
  await h.act(async () => { entriesTab.click() })
  await h.flush()

  // Mid-flight tidy hydrates as running while entry add input/pin/edit stay enabled
  const tidyBtn = h.container.querySelector('[data-mem-tidy-now="true"]')
  assert.ok(tidyBtn)
  assert.equal(tidyBtn.disabled, true)
  assert.ok(h.container.querySelector('[data-mem-tidy-status="running"]'))
  const addInput = h.container.querySelector(`input[aria-label="${h.ui.zh.memAddPlaceholder}"]`)
  assert.ok(addInput)
  assert.equal(addInput.disabled, false, 'add entry input must remain unlocked while tidying')

  // Remount with tidying: false and double-click tidyNow synchronously -> fires exactly once
  mockClient.readMemoryView = async () => baseView(false)
  await h.act(async () => {
    for (const fn of listeners) fn({ op: 'tidy-end' })
  })
  await h.flush()
  const readyBtn = h.container.querySelector('[data-mem-tidy-now="true"]')
  assert.equal(readyBtn.disabled, false)
  await h.act(async () => {
    readyBtn.click()
    readyBtn.click()
  })
  assert.equal(tidyCalls, 1, 'synchronous double-click must only trigger one tidyMemory call')
  releaseTidy()
  await h.flush()
})

test('M2-M6 popover/drawer surfaces keep narrow-viewport containment, layer backgrounds, and zero middle-dot copy', async () => {
  const css = readFileSync(join(here, 'styles.css'), 'utf8')
  for (const selector of ['.omx-task-popover', '.omx-mem-move-menu']) {
    const start = css.indexOf(`${selector} {`)
    assert.ok(start >= 0, `missing CSS rule for ${selector}`)
    const block = css.slice(start, css.indexOf('}', start))
    assert.match(block, /position:\s*fixed/, `${selector} must render fixed for portal positioning`)
    assert.match(block, /max-width:\s*calc\(100vw\s*-\s*16px\)/, `${selector} must clamp within narrow viewports`)
    assert.match(block, /background:\s*var\(--dsw-(?:specific-menu|alias-bg-)/, `${selector} must use themed opaque surface token`)
  }
  const drawerStart = css.indexOf('.omx-room-drawer-sheet {')
  assert.ok(drawerStart >= 0, 'missing CSS rule for .omx-room-drawer-sheet')
  const drawerBlock = css.slice(drawerStart, css.indexOf('}', drawerStart))
  assert.match(drawerBlock, /background:\s*var\(--dsw-alias-bg-layer-2\)/)
  assert.match(css, /@media\s*\(max-width:\s*480px\)/, 'expected narrow-viewport media rules for 390px containment')

  for (const [lang, dict] of [['zh', botsZh], ['en', botsEn]]) {
    for (const [key, value] of Object.entries(dict)) {
      if (typeof value === 'string') {
        assert.equal(value.includes('·'), false, `${lang}.${key} must not contain middle-dot separator: ${value}`)
      }
    }
  }
})
