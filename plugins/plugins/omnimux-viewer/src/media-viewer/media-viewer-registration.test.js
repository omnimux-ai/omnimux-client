import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mountMediaViewerTabWith } from './mount-registration.js'

const source = readFileSync(new URL('./mount.js', import.meta.url), 'utf8')
const start = source.indexOf('mountMediaViewerTabWith(ctx,')
const end = source.indexOf('})', start)
assert.ok(start >= 0 && end > start, 'production media registration must exist')

function mount() {
  let definition = null
  let bodySlot = null
  let titleSlot = null
  let receivedProps = null
  let fileMount, dependencies
  const cleanups = []
  const fileCleanups = []
  const slots = {
    inject(_name, cb) { return cb() },
    register(opts, component) {
      if (opts.name === 'sidebar.right.pane.tab') bodySlot = { opts, component }
      if (opts.name === 'sidebar.right.pane.tab.title') titleSlot = { opts, component }
      return () => {
        if (opts.name === 'sidebar.right.pane.tab') bodySlot = null
        if (opts.name === 'sidebar.right.pane.tab.title') titleSlot = null
      }
    },
  }
  const inner = {
    sidebarRightTabs: {
      register(def) { definition = def; return () => { definition = null } },
    },
    slots,
    sessions: {},
    uiConversation: { imageUrl: (...args) => args },
    inject(keys, callback) { dependencies = keys; fileMount = callback },
    effect(setup) { cleanups.push(setup()) },
    get() { return undefined },
    get remote() { throw new Error('remote without inject') },
  }
  const ctx = {
    inject(keys, callback) {
      assert.deepEqual(keys, ['sidebarRightTabs', 'slots', 'sessions', 'uiConversation'])
      callback(inner)
    },
    effect() { throw new Error('registration belongs to inner lifecycle') },
    locale: { bind: () => (key) => key },
    get() { return undefined },
  }
  mountMediaViewerTabWith(ctx, {
    tabId: 'omnimux:media-viewer',
    MediaViewerComponent: (props) => {
      receivedProps = props
      return null
    },
  })
  if (bodySlot) {
    const useTabInfo = () => ({
      tab: { id: 'tab-mv-1', kind: 'omnimux:media-viewer', visible: true, navigation: { revision: 0 }, signal: new AbortController().signal },
    })
    renderToStaticMarkup(createElement(bodySlot.component, { sessionId: 's', useTabInfo }))
  }
  return {
    definition,
    bodySlot,
    titleSlot,
    props: receivedProps,
    hasTab: () => Boolean(definition && bodySlot && titleSlot),
    ready(readAll) {
      assert.deepEqual(dependencies, ['remote', 'remote.workspaceFiles'])
      let alive = true
      let cleanup
      const fileCtx = {
        get remote() {
          if (!dependencies.includes('remote')) throw new Error('remote without inject')
          return { get workspaceFiles() {
            if (!dependencies.includes('remote.workspaceFiles')) throw new Error('remote.workspaceFiles without inject')
            if (!alive) throw new Error('inactive context')
            return { readAll }
          } }
        },
        effect(setup) { cleanup = setup() },
      }
      fileMount(fileCtx)
      const stop = () => { cleanup(); alive = false }
      fileCleanups.push(stop)
      return stop
    },
    dispose() { fileCleanups.forEach(stop => stop()); cleanups.forEach(stop => stop?.()) },
  }
}

it('registers image tab without file capability and fails file reads explicitly', async () => {
  const scope = mount()
  assert.equal(scope.hasTab(), true)
  assert.equal(scope.definition.kind, 'omnimux:media-viewer')
  assert.equal(scope.definition.id, 'omnimux-tab:omnimux:media-viewer')
  assert.equal(scope.bodySlot.opts.key, 'omnimux-tab:omnimux:media-viewer')
  assert.equal(scope.titleSlot.opts.key, 'omnimux-tab:omnimux:media-viewer')
  assert.deepEqual(scope.props.imageUrl('s', 'attachment'), ['s', 'attachment'])
  await assert.rejects(scope.props.readFile('s', '/sample.mp4'), /File preview unavailable/)
  scope.dispose()
  assert.equal(scope.hasTab(), false)
})

it('forwards session, path, signal and RpcResult only through declared child scope', async () => {
  const scope = mount()
  const result = { ok: true, value: { data: 'eA==', offset: 0, eof: true } }
  const signal = new AbortController().signal
  const calls = []
  const stop = scope.ready((...args) => { calls.push(args); return result })
  assert.equal(await scope.props.readFile('s', '/sample.mp4', signal), result)
  assert.deepEqual(calls, [['s', '/sample.mp4', signal]])
  stop()
  await assert.rejects(scope.props.readFile('s', '/sample.mp4', signal), /File preview unavailable/)
  assert.equal(calls.length, 1)
  scope.dispose()
})

it('old scope cleanup cannot clear a replacement reader; outer disposal clears registration', async () => {
  const scope = mount()
  const oldStop = scope.ready(() => ({ ok: true, value: 'old' }))
  const failure = { ok: false, error: { message: 'not found' } }
  scope.ready(() => failure)
  oldStop()
  assert.equal(await scope.props.readFile('s', '/missing.mp4'), failure)
  scope.dispose()
  assert.equal(scope.hasTab(), false)
  await assert.rejects(scope.props.readFile('s', '/sample.mp4'), /File preview unavailable/)
})
