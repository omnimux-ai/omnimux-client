import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { JSDOM } from 'jsdom'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { en, zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

async function loadBotToolViews() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    if (globalThis[key] === undefined) {
      Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true })
    }
  }
  const katexCssStub = {
    name: 'katex-css-stub',
    setup(build) {
      build.onResolve({ filter: /katex.*\.css$/ }, args => ({ path: args.path, namespace: 'katex-stub' }))
      build.onLoad({ filter: /.*/, namespace: 'katex-stub' }, () => ({ contents: '', loader: 'js' }))
    },
  }
  const result = await esbuild.build({
    absWorkingDir: here,
    entryPoints: [join(here, 'BotToolViews.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    plugins: [dshPrimitivesForTest(), katexCssStub],
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/server', 'react-dom/client'],
    nodePaths: [join(here, '../../../../..', 'node_modules'), join(here, '../../../..', 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

const { BOT_TOOLVIEW_KEYS, BotToolView, parseBotToolBlock, registerBotToolViews } = await loadBotToolViews()

const makeT = dict => (key, vars) => {
  let str = dict[key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) str = str.replaceAll(`{${k}}`, String(v))
  }
  return str
}

function makeClient(snapshot) {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
  }
}

test('parseBotToolBlock handles streaming partial JSON args, structured JSON results, and error states without throwing', () => {
  const partial = parseBotToolBlock({
    toolName: 'omnimux_bot_create',
    phase: 'preparing',
    block: { argsRaw: '{"name":"Half' },
  })
  assert.equal(partial.phase, 'running')
  assert.deepEqual(partial.args, {})

  const errored = parseBotToolBlock({
    toolName: 'omnimux_bot_delegate',
    phase: 'result',
    block: {
      isError: true,
      call: { argsRaw: '{"bot":"bot-a","brief":"Check logs"}' },
      content: [{ type: 'text', text: 'Failed to wake' }],
    },
  })
  assert.equal(errored.phase, 'error')
  assert.equal(errored.args.bot, 'bot-a')
  assert.equal(errored.resultText, 'Failed to wake')
})

test('BotToolView renders compact silhouette/action cards for all 8 registered tool keys with real Host contracts and zero middle dots', () => {
  const snap = {
    bots: [
      { id: 'bot-a', name: '策划编辑', sessionId: 'sess-a', color: 'blue' },
      { id: 'bot-b', name: '发布审核', sessionId: 'sess-b', color: 'tangerine' },
    ],
    rooms: [
      { id: 'room-1', name: '上线同步群', members: ['bot-a', 'bot-b'] },
    ],
    tasks: [
      { id: 'task-1', title: '巡检报错日志', sessionId: 'sess-task-1' },
    ],
  }
  const client = makeClient(snap)
  const sampleBlocks = new Map([
    ['omnimux_bot_create', { call: { argsRaw: '{"name":"发布审核","role":"检查合规与上线清单"}' }, content: 'Created 发布审核 (bot-b) working in /projects/launch.' }],
    ['omnimux_bot_delegate', { call: { argsRaw: '{"to":"bot-a","goal":"梳理今日选题"}' }, content: 'Delegated #W1 to 策划编辑.' }],
    ['omnimux_bot_start_task', { call: { argsRaw: '{"title":"巡检报错日志","brief":"核对 24h 内错误"}' }, content: 'Started background task "巡检报错日志" (task-1) in a fresh session with recent summary. Its result will return automatically when finished.' }],
    ['omnimux_bot_remember', { call: { argsRaw: '{"scope":"team","topic":"style","text":"禁用中点"}' }, content: 'Saved to team/style.md.' }],
    ['omnimux_bot_forget', { call: { argsRaw: '{"scope":"own","entry":"legacy rule"}' }, content: 'Removed 1 entry.' }],
    ['omnimux_bot_recall', { call: { argsRaw: '{"query":"style"}' }, content: '1 match in team/style.md.' }],
    ['omnimux_bot_group_create', { call: { argsRaw: '{"name":"上线同步群","members":["bot-a","bot-b"]}' }, content: JSON.stringify({ ok: true, id: 'room-1', name: '上线同步群', members: ['bot-a', 'bot-b'], mode: 'everyone' }) }],
    ['omnimux_bot_group_post', { call: { argsRaw: '{"group":"room-1","text":"准备发布验收","intent":"request"}' }, content: JSON.stringify({ ok: true, roomId: 'room-1', row: { seq: 1 } }) }],
  ])

  assert.equal(BOT_TOOLVIEW_KEYS.length, 8)
  for (const key of BOT_TOOLVIEW_KEYS) {
    for (const dict of [zh, en]) {
      const html = renderToStaticMarkup(React.createElement(BotToolView, {
        toolName: key,
        phase: 'result',
        block: sampleBlocks.get(key),
        botsClient: client,
        openSession: () => {},
        openRoom: () => {},
        t: makeT(dict),
      }))
      assert.match(html, new RegExp(`data-toolview="${key}"`))
      assert.equal(html.includes('·'), false, `${key} card must not contain middle dot`)
    }
  }

  const createHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_create',
    phase: 'result',
    block: sampleBlocks.get('omnimux_bot_create'),
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.match(createHtml, /data-color="tangerine"/)
  assert.match(createHtml, /发布审核/)
  assert.match(createHtml, /打开/)

  const multilineCreateHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_create',
    phase: 'result',
    block: {
      // Omit a matching Bot name so resolution can only succeed via line-1 receipt ID parsing.
      call: { argsRaw: '{"name":"旧名称","role":"检查合规与上线清单"}' },
      content: '\nCreated 发布审核 (bot-b) working in /projects/launch.\nRole: 检查合规与上线清单\nSection: "上线组" [sec-1]\nInstructions: 42 chars',
    },
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.match(multilineCreateHtml, /data-color="tangerine"/)
  assert.match(multilineCreateHtml, /打开/)

  const delegateStreamingHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_delegate',
    phase: 'preparing',
    block: { call: { argsRaw: '{"to":"bot-a","goal":"梳理今日选题"}' } },
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.match(delegateStreamingHtml, /梳理今日选题/)
  assert.match(delegateStreamingHtml, /策划编辑/)

  const startTaskHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_start_task',
    phase: 'result',
    block: sampleBlocks.get('omnimux_bot_start_task'),
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.match(startTaskHtml, /巡检报错日志/)
  assert.match(startTaskHtml, /打开任务/)

  const forgetHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_forget',
    phase: 'result',
    block: sampleBlocks.get('omnimux_bot_forget'),
    botsClient: client,
    t: makeT(zh),
  }))
  assert.match(forgetHtml, /legacy rule/)
})

test('registerBotToolViews injects keyed tool.call.toolview entries with explicit name, key, and id', () => {
  const registered = []
  const disposers = registerBotToolViews({
    slots: {
      inject(slotName, factory) {
        assert.equal(slotName, 'tool.call.toolview')
        const entry = factory()
        registered.push(entry)
        return () => {}
      },
      register(entry, component) {
        assert.equal(typeof component, 'function')
        return entry
      },
    },
  }, { client: makeClient({ bots: [], rooms: [], tasks: [] }), openSession: () => {}, openRoom: () => {} })

  assert.equal(disposers.length, 8)
  assert.equal(registered.length, 8)
  for (const key of BOT_TOOLVIEW_KEYS) {
    const hit = registered.find(item => item.key === key)
    assert.ok(hit)
    assert.equal(hit.name, 'tool.call.toolview')
    assert.equal(hit.id, key)
  }
})

test('BotToolView surfaces real error messages, avoids mislinking duplicate names, and shows recall results', () => {
  const snap = {
    bots: [{ id: 'bot-a', name: '策划编辑', sessionId: 'sess-a', color: 'blue' }],
    rooms: [{ id: 'room-1', name: '上线同步群', members: ['bot-a'] }],
    tasks: [{ id: 'task-1', title: '巡检报错日志', sessionId: 'sess-task-1' }],
  }
  const client = makeClient(snap)

  const dupCreateHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_create',
    phase: 'result',
    block: {
      isError: true,
      call: { argsRaw: '{"name":"策划编辑","role":"重复测试"}' },
      content: 'Bot name already exists',
    },
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.match(dupCreateHtml, /Bot name already exists/)
  assert.equal(dupCreateHtml.includes('打开'), false, 'failed duplicate create must not link existing bot')

  const dupGroupHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_group_create',
    phase: 'result',
    block: {
      isError: true,
      call: { argsRaw: '{"name":"上线同步群","members":["bot-a"]}' },
      content: 'Group name already exists',
    },
    botsClient: client,
    openRoom: () => {},
    t: makeT(zh),
  }))
  assert.match(dupGroupHtml, /Group name already exists/)
  assert.equal(dupGroupHtml.includes('打开群'), false, 'failed duplicate group create must not link existing room')

  const delegateErrHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_delegate',
    phase: 'result',
    block: {
      isError: true,
      call: { argsRaw: '{"to":"bot-a","goal":"核对日志"}' },
      content: 'Target session busy',
    },
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.match(delegateErrHtml, /Target session busy/)
  assert.equal(delegateErrHtml.includes('核对日志'), false)

  const recallHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_recall',
    phase: 'result',
    block: {
      call: { argsRaw: '{"query":"style"}' },
      content: '2 matches in team/style.md',
    },
    botsClient: client,
    t: makeT(zh),
  }))
  assert.match(recallHtml, /2 matches in team\/style\.md/)
  assert.match(recallHtml, /style/)

  const runningDupHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_create',
    phase: 'preparing',
    block: { call: { argsRaw: '{"name":"策划编辑","role":"准备创建"}' } },
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.equal(runningDupHtml.includes('打开'), false, 'running create must not link pre-existing bot')

  const objErrHtml = renderToStaticMarkup(React.createElement(BotToolView, {
    toolName: 'omnimux_bot_delegate',
    phase: 'error',
    block: { call: { argsRaw: '{"to":"bot-a","goal":"核对"}' }, error: { message: 'Host timeout' } },
    botsClient: client,
    openSession: () => {},
    t: makeT(zh),
  }))
  assert.match(objErrHtml, /Host timeout/)
})
