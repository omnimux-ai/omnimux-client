/**
 * 回归：顶层 apply 不得读未声明的 ctx.sidebarRight / ctx.sidebarRightTabs / ctx.slots。
 * 可选依赖只能经 ctx.inject(['sidebarRight', 'sidebarRightTabs', 'slots'], …) 获取。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { pathToFileURL, fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { bindNativeSidebar, getNativeSidebarRight } from './projects/projectCanvas.js'

const here = dirname(fileURLToPath(import.meta.url))
const applySource = readFileSync(join(here, 'index.js'), 'utf8')

function createCordisCtx(services, injected) {
  const allowed = new Set(injected)
  return new Proxy(services, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop, receiver)
      if (Object.prototype.hasOwnProperty.call(target, prop)) {
        return target[prop]
      }
      if (!allowed.has(prop)) {
        throw new Error(`cannot get property "${prop}" without inject`)
      }
      return target[prop]
    },
  })
}

function stubDom() {
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
  }
  let nextTimer = 1
  const timers = new Set()
  globalThis.setInterval = () => {
    const id = nextTimer++
    timers.add(id)
    return id
  }
  globalThis.clearInterval = (id) => { timers.delete(id) }
  const listeners = []
  const fakeWindow = {
    addEventListener(type, fn) { listeners.push([type, fn]) },
    removeEventListener() {},
    __omnimuxStage: {
      claim() {},
      release() {},
      PRODUCT_STAGE_EVENT: 'dsh-product-stage',
      readBox: () => ({ top: 0, left: 0, width: 0, height: 0 }),
    },
  }
  const fakeDocument = {
    head: { appendChild() {} },
    getElementById() { return null },
    querySelector() { return null },
    createElement() {
      return {
        type: '',
        dataset: {},
        className: '',
        innerHTML: '',
        style: {},
        textContent: '',
        addEventListener() {},
        setAttribute() {},
        querySelector() { return { textContent: '' } },
      }
    },
  }
  globalThis.window = fakeWindow
  globalThis.document = fakeDocument
  return () => {
    globalThis.window = previous.window
    globalThis.document = previous.document
    globalThis.setInterval = previous.setInterval
    globalThis.clearInterval = previous.clearInterval
  }
}

async function loadApply() {
  const result = await esbuild.build({
    absWorkingDir: join(here, '..', '..'),
    entryPoints: ['src/client/index.js'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    nodePaths: [
      join(here, '..', '..', 'node_modules'),
      join(here, '..', '..', '..', '..', 'node_modules'),
    ],
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    external: [
      'react',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'react-dom',
      '@deepseek-ai/dsh-client-ui-primitives',
    ],
  })
  const code = result.outputFiles[0]?.text
  if (!code) throw new Error('esbuild produced no apply bundle')
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-workflow-apply-'))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
  writeFileSync(join(dir, 'react.js'), `
    export function createElement() { return null }
    export function useState(init) { return [typeof init === 'function' ? init() : init, () => {}] }
    export function useEffect() {}
    export function useLayoutEffect() {}
    export function useCallback(fn) { return fn }
    export function useRef(init) { return { current: init } }
    export function useMemo(fn) { return fn() }
    export function useId() { return 'id' }
    export function useImperativeHandle() {}
    export function useSyncExternalStore(_sub, getSnapshot) { return getSnapshot() }
    export function forwardRef(fn) { return fn }
    export function createContext() { return { Provider: () => null, Consumer: () => null } }
    export function useContext() { return {} }
    export const Fragment = 'Fragment'
    export default {
      createElement, useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo,
      useId, useImperativeHandle, useSyncExternalStore, forwardRef, createContext, useContext, Fragment,
    }
  `)
  writeFileSync(join(dir, 'jsx-runtime.js'), `
    export const jsx = (type, props) => ({ type, props })
    export const jsxs = (type, props) => ({ type, props })
    export const Fragment = 'Fragment'
    export const jsxDEV = (type, props) => ({ type, props })
  `)
  writeFileSync(join(dir, 'react-dom.js'), `
    export function createPortal(children) { return children }
    export default { createPortal }
  `)
  writeFileSync(join(dir, 'primitives.js'), `
    export function IconEditOutline16() { return null }
    export function IconTrashOutline16() { return null }
    export function IconEllipsisOutline16() { return null }
    export function IconCloseOutline16() { return null }
    export function IconRefreshOutline16() { return null }
    export function IconPlusOutline16() { return null }
    export function IconLoadingOutline16() { return null }
    export function IconSearchOutline16() { return null }
    export function IconCloseFill14() { return null }
    export function IconChevronDownOutline14() { return null }
    export function IconChevronUpOutline14() { return null }
    export function IconCheckOutline16() { return null }
    export function IconCopyOutline16() { return null }
    export function IconArchiveOutlineRegular() { return null }
    export function IconFolderCloseRegular() { return null }
    export function IconInfoOutlineRegular() { return null }
    export function Toast() { return null }
    export function Tooltip({ children }) { return children }
    export function Modal({ children }) { return children }
    export function Menu({ children }) { return children }
  `)
  const rewritten = code
    .replaceAll("from \"react/jsx-runtime\"", "from \"./jsx-runtime.js\"")
    .replaceAll("from 'react/jsx-runtime'", "from './jsx-runtime.js'")
    .replaceAll("from \"react/jsx-dev-runtime\"", "from \"./jsx-runtime.js\"")
    .replaceAll("from 'react/jsx-dev-runtime'", "from './jsx-runtime.js'")
    .replaceAll("from \"react\"", "from \"./react.js\"")
    .replaceAll("from 'react'", "from './react.js'")
    .replaceAll("from \"@deepseek-ai/dsh-client-ui-primitives\"", "from \"./primitives.js\"")
    .replaceAll("from '@deepseek-ai/dsh-client-ui-primitives'", "from './primitives.js'")
    .replaceAll('from "react-dom"', 'from "./react-dom.js"')
    .replaceAll("from 'react-dom'", "from './react-dom.js'")
  const file = join(dir, 'apply.mjs')
  writeFileSync(file, rewritten)
  return import(pathToFileURL(file).href)
}

function applyBodyWithoutComments(source) {
  const start = source.indexOf('export function apply(ctx)')
  const body = start >= 0 ? source.slice(start) : source
  return body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

function createApplyServices({ callInject = false, sidebarRight = null, sidebarRightTabs = null, slots = null } = {}) {
  const injectCalls = []
  const effects = []
  const injectionEffects = []
  const disposeInjection = () => {
    for (const dispose of injectionEffects.splice(0).reverse()) dispose()
  }
  const services = {
    locale: {
      register() { return () => {} },
      bind() { return (key) => key },
      subscribe() { return () => {} },
    },
    sessions: { create: async () => 'sess', open() {}, list: { getSnapshot: () => [] } },
    workspaces: { list: { getSnapshot: () => [] } },
    layout: { openDetails() {}, closeDetails() {} },
    effect(fn) {
      const dispose = fn()
      effects.push(typeof dispose === 'function' ? dispose : () => {})
      return dispose
    },
    inject(deps, cb) {
      injectCalls.push(deps)
      if (callInject) {
        cb(createCordisCtx({
          sidebarRight,
          sidebarRightTabs,
          slots,
          effect(fn) {
            const dispose = fn()
            if (typeof dispose === 'function') injectionEffects.push(dispose)
            return dispose
          },
        }, ['sidebarRight', 'sidebarRightTabs', 'slots']))
      }
    },
  }
  return { services, injectCalls, effects, injectionEffects, disposeInjection }
}

describe('omnimux-workflow native sidebarRight inject', () => {
  it('源码：顶层 inject 列表不含 betterSidebar / sidebarRight / sidebarRightTabs / slots', () => {
    const match = applySource.match(/export const inject = \[([^\]]*)\]/)
    assert.ok(match, 'missing export const inject')
    assert.equal(match[1].includes('betterSidebar'), false)
    assert.equal(match[1].includes('sidebarRight'), false)
    assert.equal(match[1].includes('slots'), false)
  })

  it('源码：apply 仅经 ctx.inject 获取 sidebarRight/sidebarRightTabs/slots，无 betterSidebar', () => {
    const body = applyBodyWithoutComments(applySource)
    assert.doesNotMatch(body, /betterSidebar/)
    assert.match(body, /ctx\.inject\(\['sidebarRight', 'sidebarRightTabs', 'slots'\]/)
    assert.doesNotMatch(body, /ctx\.sidebarRight\b/)
    assert.doesNotMatch(body, /ctx\.sidebarRightTabs\b/)
    assert.doesNotMatch(body, /ctx\.slots\b/)
  })

  it('getNativeSidebarRight：未 inject 的 Proxy 不抛，回落到 bind', () => {
    bindNativeSidebar(null)
    const ctx = createCordisCtx({}, [])
    assert.equal(getNativeSidebarRight(ctx), null)
    const service = { openTab() {} }
    bindNativeSidebar({ sidebarRight: service })
    assert.equal(getNativeSidebarRight(ctx), service)
    const plain = { sidebarRight: { openTab() {}, id: 'plain' } }
    assert.equal(getNativeSidebarRight(plain).id, 'plain')
    bindNativeSidebar(null)
  })
})

describe('apply(ctx) 未 inject native sidebarRight', () => {
  let restore
  let mod

  before(async () => {
    restore = stubDom()
    mod = await loadApply()
  })

  after(() => {
    restore?.()
    bindNativeSidebar(null)
  })

  it('未就绪时 apply 不抛，也不读未注入服务', () => {
    const { services, injectCalls, effects } = createApplyServices({ callInject: false })
    const ctx = createCordisCtx(services, ['locale', 'sessions', 'workspaces', 'layout', 'effect', 'inject'])
    assert.doesNotThrow(() => { mod.apply(ctx) })
    assert.deepEqual(injectCalls, [['sidebarRight', 'sidebarRightTabs', 'slots']])
    assert.equal(mod.inject.includes('betterSidebar'), false)
    assert.equal(mod.inject.includes('slots'), false)
    for (const dispose of effects) dispose()
  })

  it('inject 回调注册的标签与全局绑定随注入生命周期释放，而不是等根插件卸载', () => {
    const registered = []
    const disposed = []
    const opened = []
    const slotRegs = []
    const sidebarRight = {
      mounted: { getSnapshot: () => 'sess-1', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => [], subscribe: () => () => {} },
      openTab(kind, opts) { opened.push({ kind, opts }) },
      active: () => undefined,
      isExpanded: () => true,
    }
    const sidebarRightTabs = {
      register(def) {
        registered.push(def)
        return () => { disposed.push(def.kind) }
      },
    }
    const slots = {
      inject(_name, cb) { return cb() },
      register(opts, comp) {
        slotRegs.push({ opts, comp })
        return () => {}
      },
    }
    const entries = []
    window.__omnimuxSidebar = {
      register(row) {
        entries.push(row.id)
        return () => {}
      },
    }
    const { services, effects, injectionEffects, disposeInjection } = createApplyServices({
      callInject: true,
      sidebarRight,
      sidebarRightTabs,
      slots,
    })
    const ctx = createCordisCtx(services, ['locale', 'sessions', 'workspaces', 'layout', 'effect', 'inject'])
    try {
      assert.doesNotThrow(() => { mod.apply(ctx) })
      assert.equal(registered.length, 3)
      assert.ok(registered.some((t) => t.kind === 'omnimux-workflow:canvas'))
      assert.ok(registered.some((t) => t.kind === 'omnimux-workflow:library'))
      assert.ok(registered.some((t) => t.kind === 'omnimux-workflow:app' && t.multiple === false))
      assert.equal(slotRegs.length, 6)
      const manifest = JSON.parse(readFileSync(new URL('../../dsh.manifest.json', import.meta.url), 'utf8'))
      assert.deepEqual(entries, ['omnimux-workflow-entry'])
      const entryIds = manifest.capabilities.slots.filter(({ target }) => target === '__omnimuxSidebar.register')
        .map(({ id }) => id)
      assert.deepEqual(entryIds, entries)
      const tabIds = manifest.capabilities.slots.filter(({ target }) => target === 'sidebarRightTabs.register')
        .map(({ id }) => id)
      assert.deepEqual(tabIds.sort(), registered.map(({ kind }) => kind).sort())
      assert.ok(manifest.capabilities.slots.every(({ target }) => target !== 'shell.overlay'))
      assert.equal(injectionEffects.length, 5, 'binding, session-page event bridge, and three tab registrations belong to inner lifetime')
      assert.equal(Object.hasOwn(window, '__omnimuxBetterSidebar'), false)
      const openApp = window.__omnimuxOpenAppTab
      assert.equal(typeof openApp, 'function')
      assert.equal(openApp({ appId: 'injected-app' }), true)
      assert.equal(opened.length, 1)

      // Only dispose the provider injection; root effects remain alive.
      disposeInjection()
      assert.deepEqual(disposed.slice().sort(), registered.map((tab) => tab.kind).sort())
      assert.equal(Object.hasOwn(window, '__omnimuxOpenAppTab'), false)
      assert.equal(openApp({ appId: 'after-dispose' }), false, 'retained callers cannot use a disposed service')
      assert.equal(opened.length, 1)
      disposeInjection()
      assert.equal(disposed.length, 3, 'lifetime cleanup is idempotent')
    } finally {
      delete window.__omnimuxSidebar
      disposeInjection()
      for (const dispose of effects) dispose()
    }
  })
})
