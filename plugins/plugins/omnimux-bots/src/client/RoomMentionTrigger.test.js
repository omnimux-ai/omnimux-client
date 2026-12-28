import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileTriggerModule() {
  const result = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `
        export * from './RoomMentionTrigger.jsx'
        export { bindComposerBlocks, createBotClient, roomForComposerSession } from './store.js'
      `,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/dsh-client-ui-primitives', 'dsh-ui-kit', 'dsh-ui-kit/button'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  return result.outputFiles[0].text
}

const BUNDLE_CODE = await compileTriggerModule()

function setupDom(t) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' })
  const prevGlobals = new Map()
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const roots = []
  const setGlobal = (k, v) => {
    prevGlobals.set(k, Object.getOwnPropertyDescriptor(globalThis, k))
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true })
  }
  setGlobal('window', dom.window)
  setGlobal('document', dom.window.document)
  setGlobal('HTMLElement', dom.window.HTMLElement)

  const React = require('react')
  const ReactDOMClient = require('react-dom/client')
  t.after(() => {
    for (const root of roots) {
      React.act(() => root.unmount())
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
    for (const [k, desc] of prevGlobals) {
      if (desc) Object.defineProperty(globalThis, k, desc)
      else delete globalThis[k]
    }
    dom.window.close()
  })
  const primitivesStub = new Proxy({}, {
    get: (_t, prop) => function StubIcon(props) {
      return React.createElement('svg', { 'data-icon': String(prop), width: props?.size ?? 14, height: props?.size ?? 14 })
    },
  })
  const uiKitStub = {
    Button({ children, leadingIcon, loading, onClick, onMouseDown, ...rest }) {
      return React.createElement('button', {
        type: 'button',
        'data-loading': loading ? 'true' : undefined,
        onClick,
        onMouseDown,
        ...rest,
      }, leadingIcon, children)
    },
  }
  const mod = { exports: {} }
  const fn = new Function('exports', 'require', 'module', BUNDLE_CODE)
  fn(mod.exports, (id) => {
    if (id === 'react') return React
    if (id === 'react/jsx-runtime') return require('react/jsx-runtime')
    if (id === 'react-dom') return require('react-dom')
    if (id === 'react-dom/client') return ReactDOMClient
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
    if (id === 'dsh-ui-kit' || id === 'dsh-ui-kit/button') return uiKitStub
    return require(id)
  }, mod)

  return {
    dom,
    React,
    createManagedRoot(el) {
      const r = ReactDOMClient.createRoot(el)
      roots.push(r)
      return r
    },
    mod: mod.exports,
  }
}

const dict = {
  mentionButton: '@ 成员',
  mentionAllName: '所有人',
  mentionAllRole: '全员',
  mentionPickerLabel: '选择提及成员',
  stopAll: '全部停止',
}
const tr = (k) => dict[k] ?? k

function createMockClient(initialSnap) {
  let snap = initialSnap
  const listeners = new Set()
  const stopCalls = []
  return {
    stopCalls,
    getSnapshot: () => snap,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    setSnapshot(next) {
      snap = next
      for (const fn of listeners) fn()
    },
    async stopGroup(roomId, body) {
      stopCalls.push({ roomId, body })
    },
  }
}

test('createRoomMemberTriggerSource scopes @ members, caches icons, handles spacing, and updates lexicon cleanly', async (t) => {
  const { mod } = setupDom(t)
  const client = createMockClient({
    readOnly: false,
    bots: [
      { id: 'b1', name: 'Alpha', role: 'Dev', color: 'green' },
      { id: 'b2', name: 'Beta Writer', role: 'Copy', color: 'amber' },
    ],
    rooms: [
      { id: 'room-1', name: 'Editorial', sessionId: 'bot-room-relay-1', members: ['b1', 'b2'] },
    ],
  })

  const src = mod.createRoomMemberTriggerSource({ client, t: tr })
  assert.equal(src.trigger, '@')
  assert.equal(src.name, mod.ROOM_MEMBER_TRIGGER_NAME)
  assert.equal(src.showGroupTitle, false)

  // Non-room session yields empty candidates and undefined lexicon
  assert.deepEqual(await src.candidates({ sessionId: 'normal-bot-session' }, { query: '' }), [])
  assert.equal(src.lexicon({ sessionId: 'normal-bot-session' }), undefined)

  // Room session returns @所有人 + matching members; icons cached stably across calls
  const c1 = await src.candidates({ sessionId: 'bot-room-relay-1' }, { query: '' })
  const c2 = await src.candidates({ sessionId: 'bot-room-relay-1' }, { query: '' })
  assert.deepEqual(c1.map(i => i.name), ['所有人', 'Alpha', 'Beta Writer'])
  assert.equal(c1[1].icon, c2[1].icon, 'Member icon components should be cached across candidate fetches')

  const roleFiltered = await src.candidates({ sessionId: 'bot-room-relay-1' }, { query: 'copy' })
  assert.deepEqual(roleFiltered.map(i => i.name), ['Beta Writer'])

  // onPick adds leading space when button opened mid-word, omits it when span replaces @
  mod.markRoomMentionLeadingSpace('bot-room-relay-1', true)
  assert.deepEqual(
    src.onPick({ candidate: c1[1], session: { sessionId: 'bot-room-relay-1' }, span: { start: 5, end: 5, draftRev: 1 } }),
    { text: ' @Alpha ' },
  )
  mod.markRoomMentionLeadingSpace('bot-room-relay-1', true)
  assert.deepEqual(
    src.onPick({ candidate: c1[1], session: { sessionId: 'bot-room-relay-1' }, span: { start: 4, end: 5, draftRev: 1 } }),
    { text: '@Alpha ' },
  )

  // lexicon includes single-token names + everyone/all and excludes names with whitespace
  const lex = src.lexicon({ sessionId: 'bot-room-relay-1' })
  assert.ok(lex.includes('Alpha'))
  assert.ok(lex.includes('所有人'))
  assert.ok(!lex.includes('Beta Writer'))

  // subscribeLexicon ignores speaker noise and fires when members change
  let lexTicks = 0
  const unsub = src.subscribeLexicon({ sessionId: 'bot-room-relay-1' }, () => { lexTicks += 1 })
  client.setSnapshot({ ...client.getSnapshot(), roomSpeakers: { 'room-1': [{ botId: 'b1' }] } })
  assert.equal(lexTicks, 0)
  client.setSnapshot({
    ...client.getSnapshot(),
    bots: [...client.getSnapshot().bots, { id: 'b3', name: 'Gamma', role: 'QA', color: 'blue' }],
    rooms: [{ id: 'room-1', name: 'Editorial', sessionId: 'bot-room-relay-1', members: ['b1', 'b2', 'b3'] }],
  })
  assert.equal(lexTicks, 1)
  unsub()
})

test('GroupMentionButton and GroupStopButton only render in matching room sessions and wire actions', async (t) => {
  const { dom, React, createManagedRoot, mod } = setupDom(t)
  const client = createMockClient({
    readOnly: false,
    bots: [{ id: 'b1', name: 'Alpha', role: 'Dev', color: 'green' }],
    rooms: [{ id: 'room-1', name: 'Editorial', sessionId: 'bot-room-relay-1', members: ['b1'] }],
    roomRows: [{ id: 'room-1', activeSpeakers: [{ botId: 'b1' }] }],
  })
  const toggleCalls = []
  const container = dom.window.document.getElementById('root')
  const root = createManagedRoot(container)

  // Non-room session -> renders null
  await React.act(async () => {
    root.render(React.createElement(React.Fragment, null,
      React.createElement(mod.GroupMentionButton, {
        t: tr,
        sessionId: 'direct-bot-1',
        botsClient: client,
        useInput: sel => sel({ draft: 'hello', draftRev: 2 }),
        toggleRoomMemberMenu: (sid, hit) => toggleCalls.push({ sid, hit }),
      }),
      React.createElement(mod.GroupStopButton, { t: tr, sessionId: 'direct-bot-1', botsClient: client }),
    ))
  })
  assert.equal(container.querySelector('[data-omx-room-mention]'), null)
  assert.equal(container.querySelector('[data-omx-room-stop]'), null)

  // Room session -> renders both buttons and handles click
  await React.act(async () => {
    root.render(React.createElement(React.Fragment, null,
      React.createElement(mod.GroupMentionButton, {
        t: tr,
        sessionId: 'bot-room-relay-1',
        botsClient: client,
        useInput: sel => sel({ draft: 'hello', draftRev: 2 }),
        toggleRoomMemberMenu: (sid, hit) => toggleCalls.push({ sid, hit }),
      }),
      React.createElement(mod.GroupStopButton, { t: tr, sessionId: 'bot-room-relay-1', botsClient: client }),
    ))
  })
  const mentionBtn = container.querySelector('[data-omx-room-mention]')
  const stopBtn = container.querySelector('[data-omx-room-stop]')
  assert.ok(mentionBtn)
  assert.ok(stopBtn)

  await React.act(async () => {
    mentionBtn.click()
    stopBtn.click()
    await Promise.resolve()
    await Promise.resolve()
  })
  assert.deepEqual(toggleCalls, [{ sid: 'bot-room-relay-1', hit: { start: 5, end: 5, draftRev: 2, position: 'inline' } }])
  assert.deepEqual(client.stopCalls, [{ roomId: 'room-1', body: {} }])

  // Check bindComposerBlocks readOnly blocking for room.sessionId
  const blockedMap = new Map()
  const blockStores = new Map()
  const blocks = {
    storeFor(id) {
      if (!blockStores.has(id)) {
        const ls = new Set()
        blockStores.set(id, {
          getSnapshot: () => blockedMap.get(id),
          subscribe(fn) { ls.add(fn); return () => ls.delete(fn) },
          _notify() { for (const fn of ls) fn() },
        })
      }
      return blockStores.get(id)
    },
    set(id, val) {
      if (val === undefined) blockedMap.delete(id)
      else blockedMap.set(id, val)
      this.storeFor(id)._notify()
    },
  }
  const stopBind = mod.bindComposerBlocks(
    client,
    blocks,
    { subscribe: () => () => {} },
    () => 'finished',
    () => 'readonly-window',
  )
  t.after(stopBind)
  assert.equal(blockedMap.get('bot-room-relay-1'), undefined)
  await React.act(async () => {
    client.setSnapshot({ ...client.getSnapshot(), readOnly: true })
  })
  assert.deepEqual(blockedMap.get('bot-room-relay-1'), { reason: 'readonly-window' })
  await React.act(async () => {
    client.setSnapshot({ ...client.getSnapshot(), readOnly: false })
  })
  assert.equal(blockedMap.get('bot-room-relay-1'), undefined)
})

test('GroupMentionButton captures detectText offsets, detects DOM @/whitespace around inline chips, and focuses editor', async (t) => {
  const { dom, React, createManagedRoot, mod } = setupDom(t)
  const doc = dom.window.document
  const client = createMockClient({
    readOnly: false,
    bots: [{ id: 'b1', name: 'Alpha', role: 'Dev', color: 'green' }],
    rooms: [{ id: 'room-1', name: 'Editorial', sessionId: 'bot-room-relay-1', members: ['b1'] }],
  })
  const toggleCalls = []
  const container = doc.getElementById('root')
  const root = createManagedRoot(container)
  const captureResult = { start: 8, end: 8, draftRev: 9 }

  function ComposerHarness() {
    return React.createElement(
      'div',
      { 'data-composer-card': 'true' },
      React.createElement(
        'div',
        { contentEditable: 'true', suppressContentEditableWarning: true },
        React.createElement('p', null,
          React.createElement('span', { contentEditable: 'false', 'data-lexical-decorator': 'true' }, '@file.txt'),
          ' hello@',
        ),
      ),
      React.createElement(mod.GroupMentionButton, {
        t: tr,
        sessionId: 'bot-room-relay-1',
        botsClient: client,
        // Deliberately longer clipboardText draft (with expanded chip text) to prove detectText coordinates are used
        useInput: sel => sel({ draft: '@very-long-clipboard-reference hello@ tail', draftRev: 5 }),
        inputActions: { captureInsertion: () => captureResult },
        toggleRoomMemberMenu: (sid, hit) => toggleCalls.push({ sid, hit }),
      }),
    )
  }

  await React.act(async () => {
    root.render(React.createElement(ComposerHarness))
  })
  const editable = container.querySelector('[contenteditable="true"]')
  const mentionBtn = container.querySelector('[data-omx-room-mention]')
  let focusedCount = 0
  const spyFocus = function (opts) {
    focusedCount += 1
    delete editable.focus
    try {
      return this.focus(opts)
    } finally {
      editable.focus = spyFocus
    }
  }
  editable.focus = spyFocus

  // Case 1: Caret right after `@` with unfocused editor -> focuses editable, preserves detectText span replacing `@`
  const textNode = editable.querySelector('p').lastChild
  const sel = dom.window.getSelection()
  const range1 = doc.createRange()
  range1.setStart(textNode, textNode.textContent.length)
  range1.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range1)

  await React.act(async () => {
    mentionBtn.click()
  })
  assert.equal(focusedCount, 1)
  assert.deepEqual(toggleCalls[0], {
    sid: 'bot-room-relay-1',
    hit: { start: 7, end: 8, draftRev: 9, position: 'inline' },
  })
  const src = mod.createRoomMemberTriggerSource({ client, t: tr })
  const members = await src.candidates({ sessionId: 'bot-room-relay-1' }, { query: '' })
  assert.deepEqual(
    src.onPick({ candidate: members[1], session: { sessionId: 'bot-room-relay-1' }, span: toggleCalls[0].hit }),
    { text: '@Alpha ' },
  )

  // Case 2: Caret in mid-word (no `@`, non-whitespace before caret) -> keeps span and prepends leading space
  const range2 = doc.createRange()
  range2.setStart(textNode, textNode.textContent.length - 1)
  range2.collapse(true)
  sel.removeAllRanges()
  sel.addRange(range2)
  await React.act(async () => {
    mentionBtn.click()
  })
  assert.deepEqual(toggleCalls[1], {
    sid: 'bot-room-relay-1',
    hit: { start: 8, end: 8, draftRev: 9, position: 'inline' },
  })
  assert.deepEqual(
    src.onPick({ candidate: members[1], session: { sessionId: 'bot-room-relay-1' }, span: toggleCalls[1].hit }),
    { text: ' @Alpha ' },
  )
})
