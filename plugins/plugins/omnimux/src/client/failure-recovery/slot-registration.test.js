import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENTRY_PATH = join(HERE, '..', 'index.js')
const ENTRY_SOURCE = readFileSync(ENTRY_PATH, 'utf8')

function collectImportSpecs(source) {
  const specs = new Map()
  const re = /import\s+(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*(?:\*\s+as\s+([A-Za-z_$][\w$]*))?\s*from\s+['"]([^'"]+)['"]/g
  for (const match of source.matchAll(re)) {
    const [, defaultName, named, namespace, moduleId] = match
    if (!defaultName && !named && !namespace) continue
    let entry = specs.get(moduleId)
    if (!entry) {
      entry = { hasDefault: false, names: new Set() }
      specs.set(moduleId, entry)
    }
    if (defaultName) entry.hasDefault = true
    if (named) {
      for (const part of named.split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0]?.trim()
        if (name) entry.names.add(name)
      }
    }
  }
  return specs
}

function stubModules(source) {
  const modules = new Map()
  for (const [moduleId, entry] of collectImportSpecs(source)) {
    const mod = {}
    for (const name of entry.names) mod[name] = () => undefined
    if (entry.hasDefault) mod.default = function Stub() { return null }
    modules.set(moduleId, mod)
  }
  modules.set('./chrome.js', { installHubChrome: () => (key) => key })
  modules.set('./workbench.js', { installWorkbenchGlobal: () => ({ bind() {} }) })
  modules.set('./api.js', { getStatusCached: () => Promise.resolve({}) })
  modules.set('@omnimux/client-shared/attachments-store', {
    getGlobalAttachmentStore: () => ({
      installGlobalEvents: () => () => {},
      getActiveSessionId: () => null,
      getSnapshot: () => [],
      removeAttachment() {},
    }),
  })
  modules.set('./composer-add/attachment-admission.js', { createAttachmentAdmission: () => ({ dispose() {} }) })
  modules.set('./attachments/clipComposer.js', { createClipComposer: () => undefined })
  modules.set('./events-client.js', {
    createEventsClient: () => ({ connect() {}, disconnect() {} }),
    installHubEventsGlobal: () => () => {},
  })
  modules.set('./creative-question/store.js', {
    OMNIMUX_CREATIVE_BRIEF_KIND: 'omnimux-creative-brief',
    getGlobalCreativeBriefStore: () => ({
      attachUiSession: () => () => {},
      bindEvents: () => () => {},
      syncPending: () => Promise.resolve(),
    }),
  })
  modules.set('./interactive-confirm/store.js', {
    OMNIMUX_APPROVAL_KIND: 'omnimux-approval',
    getGlobalInteractiveConfirmStore: () => ({
      attachUiSession: () => () => {},
      bindEvents: () => () => {},
    }),
  })
  modules.set('../hmr/client.js', { installWebSocketHmr: () => ({ dispose() {} }) })
  return modules
}

test('client entry registers in-place failure recovery slots with expected priority and selector', () => {
  const modules = stubModules(ENTRY_SOURCE)
  const registeredSlots = []
  const injectedServices = []
  const ctx = {
    slots: {
      inject(_name, factory) {
        if (typeof factory === 'function') factory()
        return { dispose() {} }
      },
      register(opts) {
        registeredSlots.push(opts)
        return { dispose() {} }
      },
    },
    locale: { register() {}, bind() { return (key) => key } },
    effect(fn) {
      const cleanup = fn()
      return { dispose() { cleanup?.() } }
    },
    inject(deps) {
      injectedServices.push(...deps)
      return { dispose() {} }
    },
    get() { return undefined },
  }

  const compiled = transformSync(ENTRY_SOURCE, {
    format: 'cjs',
    loader: 'js',
    target: 'node22',
    sourcefile: ENTRY_PATH,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'window', 'document', compiled.code)(
    mod,
    mod.exports,
    (id) => {
      if (!modules.has(id)) throw new Error(`unexpected import: ${id}`)
      return modules.get(id)
    },
    {},
    { getElementById: () => null },
  )

  mod.exports.apply(ctx)

  assert.ok(injectedServices.includes('modelDirectories'))
  assert.ok(injectedServices.includes('remote'))

  const turnError = registeredSlots.find((s) => s.name === 'conversation.chat.node' && s.key === 'turn-error')
  assert.ok(turnError, 'must register conversation.chat.node turn-error override')
  assert.equal(turnError.priority, -10)

  const sendBar = registeredSlots.find((s) => s.name === 'conversation.input.dock' && s.id === 'omnimux-failed-send-bar')
  assert.ok(sendBar, 'must register conversation.input.dock failed send recovery bar')

  const quotaNotice = registeredSlots.find((s) => s.name === 'shell.quota-notice')
  assert.ok(quotaNotice, 'must register shell.quota-notice suppressor')
  assert.equal(quotaNotice.select({ code: 'QUOTA' }), true)
  assert.equal(quotaNotice.select({ code: 'ACCOUNT_QUOTA' }), true)
  assert.equal(quotaNotice.select({ code: 'OTHER' }), null)
})

test('LazyFailedSendRecoveryBar skips loading pickers chunk when promptError is absent or op=stop', () => {
  const modules = stubModules(ENTRY_SOURCE)
  let loadCalls = 0
  modules.set('react', {
    createElement: () => null,
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: (fn) => { fn() },
    useSyncExternalStore: () => null,
  })
  modules.set('./lazy-pickers-loader.js', {
    getCachedPickersChunk: () => null,
    loadPickersChunk: () => { loadCalls += 1; return Promise.resolve({}) },
    makeLazyPickersView: () => () => null,
  })
  let sendBarComp = null
  const ctx = {
    slots: {
      inject(_name, factory) {
        if (typeof factory === 'function') factory()
        return { dispose() {} }
      },
      register(opts, comp) {
        if (opts.id === 'omnimux-failed-send-bar') sendBarComp = comp
        return { dispose() {} }
      },
    },
    locale: { register() {}, bind() { return (key) => key } },
    effect(fn) {
      const cleanup = fn()
      return { dispose() { cleanup?.() } }
    },
    inject() { return { dispose() {} } },
    get() { return undefined },
  }

  const compiled = transformSync(ENTRY_SOURCE, {
    format: 'cjs',
    loader: 'js',
    target: 'node22',
    sourcefile: ENTRY_PATH,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'window', 'document', compiled.code)(
    mod,
    mod.exports,
    (id) => {
      if (!modules.has(id)) throw new Error(`unexpected import: ${id}`)
      return modules.get(id)
    },
    {},
    { getElementById: () => null },
  )
  mod.exports.apply(ctx)
  assert.equal(typeof sendBarComp, 'function')

  assert.equal(sendBarComp({ useSession: (sel) => sel({ promptError: null }) }), null)
  assert.equal(sendBarComp({ useSession: (sel) => sel({ promptError: { op: 'stop', error: { code: 'TRANSPORT' } } }) }), null)
  assert.equal(loadCalls, 0)

  sendBarComp({ useSession: (sel) => sel({ promptError: { op: 'send', error: { code: 'TRANSPORT' } } }) })
  assert.equal(loadCalls, 1)
})

test('runCompact prefers hostRemote.commands.execute over binding.session.command to preserve execution errors', async () => {
  const modules = stubModules(ENTRY_SOURCE)
  let turnErrorInject = null
  const execCalls = []
  const sessionCmdCalls = []
  const remoteHandle = {
    commands: {
      execute: async (...args) => {
        execCalls.push(args)
        return { ok: true, value: { result: { kind: 'error', text: 'compact failed' } } }
      },
    },
  }
  const sessionsHandle = {
    binding: () => ({
      session: {
        command: async (line) => {
          sessionCmdCalls.push(line)
          return { ok: true, value: { matched: true } }
        },
      },
    }),
  }
  const ctx = {
    slots: {
      inject(_name, factory) {
        if (typeof factory === 'function') factory()
        return { dispose() {} }
      },
      register(opts) {
        if (opts.name === 'conversation.chat.node' && opts.key === 'turn-error') turnErrorInject = opts.inject
        return { dispose() {} }
      },
    },
    locale: { register() {}, bind() { return (key) => key } },
    effect(fn) {
      const cleanup = fn()
      return { dispose() { cleanup?.() } }
    },
    inject(deps, factory) {
      if (typeof factory !== 'function') return { dispose() {} }
      if (deps.includes('remote')) {
        factory({ remote: remoteHandle, effect(fn) { fn(); return { dispose() {} } } })
      } else if (deps.includes('sessions')) {
        factory({ sessions: sessionsHandle, effect(fn) { fn(); return { dispose() {} } } })
      }
      return { dispose() {} }
    },
    get() { return undefined },
  }

  const compiled = transformSync(ENTRY_SOURCE, {
    format: 'cjs',
    loader: 'js',
    target: 'node22',
    sourcefile: ENTRY_PATH,
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', 'window', 'document', compiled.code)(
    mod,
    mod.exports,
    (id) => {
      if (!modules.has(id)) throw new Error(`unexpected import: ${id}`)
      return modules.get(id)
    },
    {},
    { getElementById: () => null },
  )
  mod.exports.apply(ctx)

  const injected = turnErrorInject()
  const res = await injected.runCompact('sess-1')
  assert.deepEqual(execCalls, [['sess-1', '/compact', []]])
  assert.deepEqual(sessionCmdCalls, [])
  assert.deepEqual(res, { ok: true, value: { result: { kind: 'error', text: 'compact failed' } } })
})
