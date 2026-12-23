import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createStageStore } from './stage-store.js'
import { createEditorSession } from './live/editor-session.js'

// Offline component tests: real React/portal lifecycle, mocked media and Host I/O.
// These do not establish browser layout or native Electron hit-test acceptance.
const require = createRequire(import.meta.url)
const hubRequire = createRequire(new URL('../../../omnimux/package.json', import.meta.url))
const { JSDOM } = hubRequire('jsdom')
const dom = new JSDOM('<!doctype html><div id="root"></div><div data-omnimux-canvas-tab data-canvas-workspace-id="ws_test"></div>', { url: 'http://localhost/' })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, HTMLStyleElement: dom.window.HTMLStyleElement, CustomEvent: dom.window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true })
const host = document.querySelector('[data-omnimux-canvas-tab]')
host.getBoundingClientRect = () => ({ width: 900, height: 600 })
const fixture = { project: null, hasOpenProject: false, mounts: 0, unmounts: 0, close: [] }
globalThis.__clipQa = fixture
const mocks = {
  'App.tsx': `import React, {useEffect,useState,useSyncExternalStore} from 'react';
export default function App(){
  const [edit,setEdit]=useState('original');
  useEffect(()=>{globalThis.__clipQa.mounts++;return()=>{globalThis.__clipQa.unmounts++}},[]);
  const langStore = globalThis.__clipQa.lang;
  const stage = globalThis.__clipQa.stage;
  const langSnap = useSyncExternalStore(
    cb => langStore ? langStore.subscribe(cb) : () => {},
    () => langStore ? langStore.getSnapshot() : { active: 'zh' }
  );
  const stageSnap = useSyncExternalStore(
    cb => stage ? stage.subscribe(cb) : () => {},
    () => stage ? stage.getSnapshot() : false
  );
  const session = stage?.getSessionSnapshot();
  const isCanvasMode = session?.source === 'canvas';
  const label = langSnap?.active === 'en' ? 'Exit editor' : '退出编辑';
  const handleClose = () => {
    if (session?.nodeId) globalThis.__clipQa.close.push({ nodeId: session.nodeId });
    stage?.set(false);
  };
  return React.createElement('div', null,
    isCanvasMode ? React.createElement('button', {
      className: 'omnimux-clip-stage-close-btn',
      'aria-label': label,
      onClick: handleClose,
    }, label) : null,
    React.createElement('input', {id:'editor-state',value:edit,onChange:e=>setEdit(e.target.value)})
  );
}`,
  'project-store.ts': `export const useProjectStore = select => select(globalThis.__clipQa);`,
  'engine-store.ts': `export const useEngineStore = {getState:()=>({})};`,
  'theme-store.ts': `export const applyOpenReelTheme = ()=>{};`,
  'use-router.ts': `export const resetOpenReelRouter = ()=>{};`,
  'projectApi.js': `export const CLIP_API_PREFIX='/omnimux-clip/api';`,
  'dsh-ui-kit': `import React from 'react';
    export const Button = ({variant, ...props}) => React.createElement('button', props);
    export const DropdownSelect = ({options, value, onChange, ...props}) => React.createElement('select', { ...props, value, onChange: e=>onChange(e.target.value) }, options.map(({ value, label }) => React.createElement('option', { value, key: value }, label)));`,
  'useCanvasIngestion.ts': `export const useCanvasIngestion = ()=>{};`,
  'CanvasBridge.js': `export const notifyCanvasSave = ()=>{}; export const notifyCanvasClose = p=>globalThis.__clipQa.close.push(p);`,
}
async function load(name) {
  const result = await build({ entryPoints: [new URL(name, import.meta.url).pathname], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', plugins: [{ name: 'qa-io', setup(b) {
    b.onResolve({ filter: /^react(?:\/.*)?$|^react-dom(?:\/.*)?$/ }, args => ({ path: require.resolve(args.path), external: true }))
    b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'mock' }))
    b.onResolve({ filter: /\.(css|tsx?|js)$/ }, args => {
      const base = args.path.split('/').pop()
      if (args.path.endsWith('.css')) return { path: args.path, namespace: 'empty' }
      if (mocks[base]) return { path: base, namespace: 'mock' }
    })
    b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: '' }))
    b.onLoad({ filter: /.*/, namespace: 'mock' }, args => ({ contents: mocks[args.path], loader: 'js' }))
  } }] })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}
const { OpenReelStudioTab } = await load('./OpenReelStudioTab.jsx')
const { ClipStage } = await load('./ClipStage.jsx')
const entry = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
const dictionaries = new Function(`${entry.slice(entry.indexOf('const zh ='), entry.indexOf('function renderClipIcon'))}; return {zh,en}`)()
function locale(active) {
  return { snapshot: {active,revision:0}, listeners: new Set(), getSnapshot(){return this.snapshot}, subscribe(fn){this.listeners.add(fn);return()=>this.listeners.delete(fn)}, set(active){this.snapshot={active,revision:this.snapshot.revision+1};this.listeners.forEach(fn=>fn())} }
}
async function render(Component, initial, extra = {}) {
  const lang = locale(initial)
  globalThis.__clipQa.lang = lang
  globalThis.__clipQa.stage = extra.stage
  const t = key => dictionaries[lang.snapshot.active][key] || key
  const root = createRoot(document.getElementById('root'))
  const initialProject = fixture.hasOpenProject ? fixture.project : null
  let onChange
  const session = Component === OpenReelStudioTab ? createEditorSession({
    document: { visibilityState: 'visible' },
    workbench: () => ({ getActiveSurface: () => ({ tabId: 'omnimux-clip:studio', instanceId: 'tab:1', sessionId: 's1', panelOpen: true }) }),
    storage: {
      readHost: async () => initialProject && ({ project: initialProject, revision: 1 }),
      readLocal: async () => null,
      writeLocal: async () => {},
      writeHost: async record => ({ ...await fixture.save?.(), revision: record.revision }),
    },
    native: {
      projectId: () => fixture.project?.id,
      capture: () => ({ project: fixture.project, fingerprint: JSON.stringify(fixture.project), media: {} }),
      load: async record => { fixture.project = record.project },
      welcome() {}, suspend() {},
      subscribe: callback => { onChange = callback; return () => {} },
    },
  }) : null
  const tab = { id: 'tab:1', meta: initialProject ? { clip: { mode: 'standalone', projectId: initialProject.id } } : undefined }
  await act(async()=>root.render(React.createElement(Component,{locale:lang,t,tab,runtime:session ? { session } : undefined,...extra})))
  await act(async () => session?.getWaiting())
  return {lang,root, edit: () => { fixture.project = { ...fixture.project, changed: true }; onChange() }, async cleanup(){
    await act(async()=>root.unmount())
    session?.dispose()
    await session?.getWaiting()
  } }
}

test('QA: non-slot Studio follows initial host, live switch, revision and remount', async () => {
  fixture.project=null; fixture.hasOpenProject=false
  let ui = await render(OpenReelStudioTab,'en')
  try {
    assert.equal(document.querySelector('#omnimux-clip-project-name').placeholder,'My video')
    await act(async()=>ui.lang.set('zh'))
    assert.equal(document.querySelector('#omnimux-clip-project-name').placeholder,'我的短视频')
    await act(async()=>ui.lang.set('zh'))
  } finally {await ui.cleanup()}
  assert.equal(ui.lang.listeners.size,0)
  ui = await render(OpenReelStudioTab,'en')
  try {assert.equal(document.querySelector('#omnimux-clip-project-name').placeholder,'My video')} finally {await ui.cleanup()}
})

test('QA: English Studio preset options contain no untranslated Chinese directions', async () => {
  fixture.project=null; fixture.hasOpenProject=false
  const ui = await render(OpenReelStudioTab,'en')
  try {assert.doesNotMatch(document.querySelector('#omnimux-clip-preset').textContent, /横屏|竖屏|方形/)} finally {await ui.cleanup()}
})

test('QA: saved hostbar status changes language without saving again', async () => {
  fixture.project={id:'qa',name:'QA'}; fixture.hasOpenProject=true
  const ui = await render(OpenReelStudioTab,'zh')
  try {
    await act(async()=>{
      ui.edit()
      document.querySelector('.omnimux-clip-stage-save-btn').click()
    })
    assert.equal(document.querySelector('.openreel-studio-hostbar-status').textContent,'已保存')
    await act(async()=>ui.lang.set('en'))
    assert.equal(document.querySelector('.openreel-studio-hostbar-status').textContent,'Saved')
  } finally {await ui.cleanup()}
})

test('QA: return clears active session but preserves portal editor and translated reopen', async () => {
  fixture.mounts=0; fixture.unmounts=0; fixture.close=[]
  const stage=createStageStore(()=>({}))
  stage.openFromCanvas({workspaceId:'ws_test',nodeId:'A',projectId:'clip_node_a'})
  const ui=await render(ClipStage,'zh',{stage})
  try {
    const editor=document.querySelector('#editor-state')
    assert.ok(editor)
    await act(async()=>document.querySelector('.omnimux-clip-stage-close-btn').click())
    assert.equal(stage.getSessionSnapshot(),null)
    assert.equal(stage.getSnapshot(),false)
    assert.equal(document.querySelector('#editor-state'),editor)
    assert.equal(document.querySelector('.omnimux-clip-stage').style.display,'none')
    assert.deepEqual(fixture.close,[{nodeId:'A'}])
    await act(async()=>ui.lang.set('en'))
    await act(async()=>stage.openFromCanvas({workspaceId:'ws_test',nodeId:'A',projectId:'clip_node_a'}))
    assert.equal(document.querySelector('#editor-state'),editor)
    assert.equal(document.querySelector('.omnimux-clip-stage-close-btn').textContent,'Exit editor')
    assert.equal(fixture.mounts,1)
    assert.equal(fixture.unmounts,0)
  } finally {await ui.cleanup();stage.dispose()}
})

// Final regression additions retain all first-round assertions above.
test('QA round 2: preset labels switch both ways without changing selected dimensions', async () => {
  fixture.project = null
  fixture.hasOpenProject = false
  const ui = await render(OpenReelStudioTab, 'en')
  try {
    const select = document.querySelector('#omnimux-clip-preset')
    const labels = () => [...select.options].map(option => option.textContent)
    assert.deepEqual(labels(), ['Landscape 1920×1080', 'Portrait 1080×1920', 'Square 1080×1080', 'Landscape 1280×720'])
    await act(async () => {
      select.value = '1080x1920'
      select.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await act(async () => ui.lang.set('zh'))
    assert.deepEqual(labels(), ['横屏 1920×1080', '竖屏 1080×1920', '方形 1080×1080', '横屏 1280×720'])
    await act(async () => ui.lang.set('en'))
    assert.equal(select.value, '1080x1920')
  } finally { await ui.cleanup() }
})

function autosaveClock() {
  const originalSet = globalThis.setTimeout
  const originalClear = globalThis.clearTimeout
  const timers = new Map()
  let scheduled = 0
  globalThis.setTimeout = (fn, delay) => {
    if (delay !== 1500) return originalSet(fn, delay)
    const token = { qaTimer: ++scheduled }
    timers.set(token, fn)
    return token
  }
  globalThis.clearTimeout = token => {
    if (token?.qaTimer) timers.delete(token)
    else originalClear(token)
  }
  return {
    timers,
    get scheduled() { return scheduled },
    restore() {
      globalThis.setTimeout = originalSet
      globalThis.clearTimeout = originalClear
    },
  }
}

test('QA round 2: switching language preserves each pending and settled save', async t => {
  async function verify(mode, outcome) {
    fixture.project = { id: 'qa-counted', name: 'Counted' }
    fixture.hasOpenProject = true
    const clock = autosaveClock()
    const { timers } = clock
    let calls = 0
    let settle
    fixture.save = () => {
      calls++
      return new Promise((resolve, reject) => { settle = outcome === 'saved' ? resolve : reject })
    }
    let ui
    try {
      ui = await render(OpenReelStudioTab, 'zh')
      await act(async () => ui.edit())
      const status = () => document.querySelector('.openreel-studio-hostbar-status').textContent
      assert.equal(status(), '')
      let scheduled = clock.scheduled
      assert.equal(scheduled, 1)
      await act(async () => ui.lang.set('en'))
      assert.equal(calls, 0)
      scheduled = clock.scheduled
      assert.equal(scheduled, 1, 'locale must not restart the autosave deadline')
      await act(async () => {
        if (mode === 'manual') document.querySelector('.omnimux-clip-stage-save-btn').click()
        else {
          const [token, fn] = timers.entries().next().value
          timers.delete(token)
          fn()
        }
      })
      assert.equal(calls, 1)
      assert.equal(status(), 'Saving…')
      await act(async () => ui.lang.set('zh'))
      assert.equal(status(), '保存中…')
      assert.equal(calls, 1)
      await act(async () => settle(outcome === 'saved' ? {} : new Error('QA save failure')))
      assert.equal(status(), outcome === 'saved' ? '已保存' : '保存失败')
      await act(async () => ui.lang.set('en'))
      assert.equal(status(), outcome === 'saved' ? 'Saved' : 'Save failed')
      await act(async () => ui.lang.set('en'))
      assert.equal(calls, 1, 'locale and dictionary revision must not save again')
      scheduled = clock.scheduled
      assert.equal(scheduled, 1, 'no extra debounce timer may be scheduled')
    } finally {
      settle?.(outcome === 'saved' ? {} : new Error('QA save failure'))
      delete fixture.save
      try { if (ui) await ui.cleanup() } finally { clock.restore() }
    }
    assert.equal(timers.size, 0, 'unmount clears any pending autosave')
  }
  await t.test('manual save succeeds', () => verify('manual', 'saved'))
  await t.test('manual save fails', () => verify('manual', 'saveFailed'))
  await t.test('autosave succeeds', () => verify('auto', 'saved'))
  await t.test('autosave fails', () => verify('auto', 'saveFailed'))
})

test('QA round 2: five canvas return/reopen cycles retain the same portal editor', async () => {
  fixture.mounts = 0
  fixture.unmounts = 0
  fixture.close = []
  const stage = createStageStore(() => ({}))
  stage.openFromCanvas({ workspaceId: 'ws_test', nodeId: 'repeat', projectId: 'clip_node_repeat' })
  const ui = await render(ClipStage, 'zh', { stage })
  try {
    const editor = document.querySelector('#editor-state')
    for (let cycle = 0; cycle < 5; cycle++) {
      await act(async () => document.querySelector('.omnimux-clip-stage-close-btn').click())
      assert.equal(stage.getSessionSnapshot(), null)
      assert.equal(stage.getSnapshot(), false)
      assert.equal(document.querySelector('.omnimux-clip-stage').style.display, 'none')
      await act(async () => ui.lang.set(cycle % 2 ? 'zh' : 'en'))
      await act(async () => stage.openFromCanvas({ workspaceId: 'ws_test', nodeId: 'repeat', projectId: 'clip_node_repeat' }))
      assert.equal(document.querySelector('#editor-state'), editor)
      assert.ok(host.contains(editor))
      const button = document.querySelector('.omnimux-clip-stage-close-btn')
      assert.equal(button.textContent, cycle % 2 ? '退出编辑' : 'Exit editor')
      assert.equal(button.getAttribute('aria-label'), button.textContent)
      assert.equal(fixture.mounts, 1)
      assert.equal(fixture.unmounts, 0)
    }
    assert.deepEqual(fixture.close, Array.from({ length: 5 }, () => ({ nodeId: 'repeat' })))
  } finally { await ui.cleanup(); stage.dispose() }
  assert.equal(fixture.unmounts, 1)
  assert.equal(ui.lang.listeners.size, 0)
})

test('session isolation: switching active conversation hides Session A canvas editor and restores it on return', async () => {
  fixture.mounts = 0
  fixture.unmounts = 0
  const listeners = new Set()
  let currentSid = 'sess-a'
  const prevWb = window.__omnimuxWorkbench
  window.__omnimuxWorkbench = {
    getCurrentSessionId: () => currentSid,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const hostA = document.createElement('div')
  hostA.setAttribute('data-omnimux-canvas-tab', '')
  hostA.setAttribute('data-canvas-workspace-id', 'ws_shared')
  hostA.setAttribute('data-canvas-session-id', 'sess-a')
  hostA.getBoundingClientRect = () => ({ width: 900, height: 600 })
  const hostB = document.createElement('div')
  hostB.setAttribute('data-omnimux-canvas-tab', '')
  hostB.setAttribute('data-canvas-workspace-id', 'ws_shared')
  hostB.setAttribute('data-canvas-session-id', 'sess-b')
  hostB.getBoundingClientRect = () => ({ width: 900, height: 600 })
  document.body.append(hostA, hostB)
  const stage = createStageStore(() => ({}))
  stage.openFromCanvas({ workspaceId: 'ws_shared', nodeId: 'node-a', projectId: 'clip_node_a', sessionId: 'sess-a' })
  const ui = await render(ClipStage, 'zh', { stage })
  try {
    const editor = document.querySelector('#editor-state')
    assert.ok(editor)
    assert.ok(hostA.contains(editor))
    assert.equal(document.querySelector('.omnimux-clip-stage').dataset.visible, 'true')

    await act(async () => {
      currentSid = 'sess-b'
      listeners.forEach((fn) => fn())
    })
    assert.equal(stage.getSnapshot('sess-b'), false)
    assert.equal(stage.getSessionSnapshot('sess-b'), null)
    const stageEl = document.querySelector('.omnimux-clip-stage')
    assert.equal(stageEl.style.display, 'none')
    assert.equal(stageEl.dataset.visible, 'false')
    assert.equal(hostB.contains(editor), false)
    assert.equal(fixture.unmounts, 0)

    // P1 #5: triggering standaloneOpen via stage.set(true) while on Session B must NEVER expose or portal Session A into hostB
    await act(async () => {
      stage.set(true)
    })
    assert.equal(hostB.contains(editor), false)
    assert.equal(document.querySelector('.omnimux-clip-stage').dataset.visible, 'false')
    assert.equal(document.querySelector('.omnimux-clip-stage').style.display, 'none')
    assert.equal(fixture.unmounts, 0)
    await act(async () => {
      stage.set(false)
    })

    await act(async () => {
      currentSid = 'sess-a'
      listeners.forEach((fn) => fn())
    })
    assert.equal(document.querySelector('#editor-state'), editor)
    assert.ok(hostA.contains(editor))
    assert.equal(document.querySelector('.omnimux-clip-stage').dataset.visible, 'true')
    assert.equal(document.querySelector('.omnimux-clip-stage').style.display, '')
    assert.equal(fixture.mounts, 1)
    assert.equal(fixture.unmounts, 0)
  } finally {
    await ui.cleanup()
    stage.dispose()
    hostA.remove()
    hostB.remove()
    if (prevWb === undefined) delete window.__omnimuxWorkbench
    else window.__omnimuxWorkbench = prevWb
  }
})
