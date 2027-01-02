import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../../../../scripts/test-fixtures/style-dom-probe.mjs'

/**
 * Real Chromium regression test for conversation-scoped file drop routing
 * and narrow-column overlay geometry (Issue #1860).
 *
 * Bundles the real `useDragDrop.ts`, `DropOverlay.tsx`, and `modalStyles.ts`
 * inside a three-column layout mirroring `AppFrame.tsx`, `ConversationMainPanel.tsx`,
 * `SidebarRight.tsx`, and detached `[data-dockkit-float]` panes.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const NODE_MODULES = join(HERE, '../../../node_modules')
const WORKSPACE_NODE_MODULES = join(HERE, '../../../../../node_modules')

const RUNTIME_BUNDLE = esbuild.buildSync({
  absWorkingDir: HERE,
  stdin: {
    contents: `
      import React, { useLayoutEffect, useRef, useState } from 'react'
      import { flushSync } from 'react-dom'
      import { createRoot } from 'react-dom/client'
      import { resolveConversationDropRoot, useDragDrop } from './useDragDrop.ts'
      import { DropOverlay } from './DropOverlay.tsx'
      import { MODAL_STYLES } from './modalStyles.ts'

      const styleEl = document.createElement('style')
      styleEl.textContent = MODAL_STYLES
      document.head.appendChild(styleEl)

      function App() {
        const anchorRef = useRef(null)
        const scopeRef = useRef(null)
        const [scopeEl, setScopeEl] = useState(null)
        const [canAcceptDrop, setCanAcceptDrop] = useState(true)
        const [chatFiles, setChatFiles] = useState([])
        const [canvasDrops, setCanvasDrops] = useState(0)

        useLayoutEffect(() => {
          const resolved = resolveConversationDropRoot(anchorRef.current)
          scopeRef.current = resolved
          setScopeEl(resolved)
        }, [])

        const dragActive = useDragDrop({
          canAcceptDrop,
          onAddFiles: (files) => {
            setChatFiles((prev) => prev.concat(Array.from(files).map((f) => f.name)))
          },
          getScopeElement: () => scopeRef.current,
        })

        window.__dropProbe = {
          flush: (fn) => flushSync(fn),
          setCanAcceptDrop: (val) => flushSync(() => setCanAcceptDrop(val)),
          setLayout: (layout) => {
            const frame = document.getElementById('frame')
            frame.setAttribute('data-layout', layout)
            const floatEl = document.getElementById('float-pane')
            floatEl.hidden = layout !== 'floating'
            if (layout === 'fullscreen') frame.setAttribute('data-rightbar-fullscreen', 'true')
            else frame.removeAttribute('data-rightbar-fullscreen')
          },
          setTheme: (theme) => {
            document.documentElement.setAttribute('data-theme', theme)
          },
          getSnapshot: () => {
            const overlay = document.querySelector('[data-omnimux-drop-overlay="true"]')
            const conv = document.getElementById('conv-root')
            const title = document.querySelector('.omx-att-drop-title')
            const wrap = document.querySelector('.omx-att-drop-wrap')
            const floatEl = document.getElementById('float-pane')
            const seat = document.querySelector('[data-composer-seat]')
            return {
              overlayVisible: Boolean(overlay),
              overlayScoped: overlay ? overlay.getAttribute('data-omnimux-drop-scoped') : null,
              overlayDisabled: overlay ? overlay.getAttribute('data-omnimux-drop-disabled') : null,
              descVisible: Boolean(document.querySelector('.omx-att-drop-desc')),
              titleText: title ? title.textContent : null,
              titleFontSize: title ? getComputedStyle(title).fontSize : null,
              overlayZ: overlay ? Number(getComputedStyle(overlay).zIndex) : null,
              composerZ: seat ? Number(getComputedStyle(seat).zIndex) : null,
              floatZ: floatEl ? Number(getComputedStyle(floatEl).zIndex) : null,
              overlayRect: overlay ? overlay.getBoundingClientRect().toJSON() : null,
              convRect: conv ? conv.getBoundingClientRect().toJSON() : null,
              titleRect: title ? title.getBoundingClientRect().toJSON() : null,
              wrapRect: wrap ? wrap.getBoundingClientRect().toJSON() : null,
              chatFileCount: chatFiles.length,
              canvasDropCount: canvasDrops,
            }
          },
        }

        return React.createElement(
          'div',
          { id: 'frame', className: 'frame', 'data-layout': 'split' },
          React.createElement(
            'aside',
            { 'data-sidebar-col': '', className: 'sidebar' },
            React.createElement('div', { id: 'sidebar-item' }, 'Routing-QA-1230'),
          ),
          React.createElement(
            'div',
            { 'data-phase': 'active', id: 'conv-root', className: 'conv-root' },
            React.createElement(
              'div',
              { 'data-conversation-content': '', className: 'conv-content' },
              React.createElement('div', { id: 'conv-body', className: 'conv-body' }, 'message'),
              React.createElement(
                'div',
                { 'data-composer-seat': '', className: 'composer-seat' },
                React.createElement(
                  'div',
                  { 'data-composer-card': '', className: 'composer-card' },
                  React.createElement('span', { ref: anchorRef, hidden: true }),
                  'composer',
                ),
              ),
            ),
            React.createElement(DropOverlay, {
              active: dragActive,
              title: canAcceptDrop ? '将文件或文件夹拖放到此处' : '当前无法添加文件',
              description: '图片最多 20 张，单张不超过 50MB',
              disabled: !canAcceptDrop,
              container: scopeEl,
            }),
          ),
          React.createElement(
            'div',
            { 'data-rightbar-col': '', className: 'rightbar' },
            React.createElement(
              'div',
              { 'data-sidebar-right-session': 's1', className: 'wb' },
              React.createElement(
                'div',
                {
                  id: 'canvas-pane',
                  className: 'canvas-pane',
                  onDrop: (e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    setCanvasDrops((c) => c + 1)
                  },
                },
                'canvas',
              ),
              React.createElement('div', { id: 'clip-bin', className: 'clip-bin' }, 'clip-bin'),
            ),
          ),
          React.createElement(
            'div',
            { id: 'float-pane', 'data-dockkit-float': 'f1', className: 'float-pane', hidden: true },
            React.createElement('div', { id: 'float-drop', className: 'float-drop' }, 'float'),
          ),
        )
      }

      flushSync(() => {
        createRoot(document.getElementById('probe-root')).render(React.createElement(App))
      })
      window.__dropProbeReady = true
    `,
    resolveDir: HERE,
    loader: 'tsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' },
  nodePaths: [NODE_MODULES, WORKSPACE_NODE_MODULES],
  logLevel: 'silent',
}).outputFiles.at(0).text.replaceAll('</script', '<\\/script')

const STYLES = `
  :root, html[data-theme="dark"] {
    --dsw-alias-bg-base: #151517;
    --dsw-alias-bg-sidebar: #1b1b1c;
    --dsw-alias-bg-card: #212123;
    --dsw-alias-bg-layer-1: #232324;
    --dsw-alias-label-primary: #f9fafb;
    --dsw-alias-label-secondary: #cfd3d6;
    --dsw-alias-label-tertiary: #adb2b8;
    --dsw-alias-border-l2: rgba(255,255,255,0.12);
    --dsw-alias-border-l3: rgba(255,255,255,0.18);
    --dsw-alias-bg-mask-drop: rgba(39,39,48,0.74);
    --dsw-alias-bg-mask-1: rgba(0,0,0,0.6);
    --dsw-alias-brand-primary: #b0b2ff;
    --omnimux-accent-solid: #b0b2ff;
    --omnimux-accent-ring: rgba(176,178,255,0.62);
  }
  html[data-theme="light"] {
    --dsw-alias-bg-base: #ffffff;
    --dsw-alias-bg-sidebar: #f9fafb;
    --dsw-alias-bg-card: #fafafa;
    --dsw-alias-bg-layer-1: #ffffff;
    --dsw-alias-label-primary: #0f1115;
    --dsw-alias-label-secondary: #4e545f;
    --dsw-alias-label-tertiary: #606772;
    --dsw-alias-border-l2: rgba(0,0,0,0.10);
    --dsw-alias-border-l3: rgba(0,0,0,0.14);
    --dsw-alias-bg-mask-drop: rgba(255,255,255,0.72);
    --dsw-alias-bg-mask-1: rgba(0,0,0,0.35);
    --dsw-alias-brand-primary: #4f46e5;
    --omnimux-accent-solid: #4f46e5;
    --omnimux-accent-ring: rgba(79,70,229,0.72);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; height: 800px; }
  .frame { position: relative; width: 1280px; height: 800px; display: grid; grid-template-columns: 220px 340px minmax(0, 1fr); }
  .frame[data-layout="chat"] { grid-template-columns: 220px minmax(0, 1fr) 0px; }
  .frame[data-layout="chat"] .rightbar { display: none; }
  .sidebar { background: var(--dsw-alias-bg-sidebar); }
  .conv-root { position: relative; display: flex; flex-direction: column; min-width: 0; }
  .conv-content { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .conv-body { flex: 1; }
  .composer-seat { position: relative; z-index: 9; height: 96px; }
  .rightbar { position: relative; z-index: 10; display: flex; flex-direction: column; }
  .wb { display: flex; flex-direction: column; height: 100%; }
  .canvas-pane, .clip-bin { flex: 1; }
  .float-pane { position: absolute; left: 260px; top: 90px; width: 320px; height: 320px; z-index: 60; }
  .float-drop { height: 100%; }
`

test('drop-zone-routing enforces column scoping, capture reset, and zero cross-zone leak in real Chromium', () => {
  const result = runStyleDomProbe({
    name: 'drop-zone-routing',
    styles: STYLES,
    html: `<div id="probe-root"></div><script>${RUNTIME_BUNDLE}</script>`,
    viewportHeight: 800,
    measure: () => {
      try {
        if (!window.__dropProbeReady || !window.__dropProbe) {
          return { done: false, error: 'probe bundle did not initialize' }
        }
        const fireDrag = (selector, type, fileName = 'sample.png', relatedSelector = null) => {
          let outcome = { defaultPrevented: false, dropEffect: 'none' }
          window.__dropProbe.flush(() => {
            const el = document.querySelector(selector)
            const dt = new DataTransfer()
            dt.items.add(new File(['bytes'], fileName, { type: 'image/png' }))
            const ev = new DragEvent(type, {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
              relatedTarget: relatedSelector ? document.querySelector(relatedSelector) : null,
            })
            const ok = el.dispatchEvent(ev)
            outcome = { defaultPrevented: !ok, dropEffect: dt.dropEffect }
          })
          return outcome
        }

        // 1. Narrow split column (340px) hover shows scoped overlay with 16px title
        fireDrag('#conv-body', 'dragenter')
        fireDrag('#conv-body', 'dragover')
        const narrowHover = window.__dropProbe.getSnapshot()

        // 2. Sweep Conversation -> Canvas hides Chat overlay immediately (paired dragleave + dragenter)
        fireDrag('#conv-body', 'dragleave', 'sample.png', '#canvas-pane')
        fireDrag('#canvas-pane', 'dragenter', 'sample.png', '#conv-body')
        const afterSweep = window.__dropProbe.getSnapshot()

        // 3. Re-enter Conversation, then drop on Canvas with stopPropagation()
        fireDrag('#conv-body', 'dragenter')
        fireDrag('#canvas-pane', 'drop', 'canvas.png')
        const afterCanvasDrop = window.__dropProbe.getSnapshot()

        // 4. Drop inside rightbar WITHOUT stopPropagation() leaks 0 files to Chat
        fireDrag('#clip-bin', 'drop', 'clip.png')
        const afterClipDrop = window.__dropProbe.getSnapshot()

        // 5. Left sidebar drop is silent-guarded with zero overlay and zero chat files
        const sideOver = fireDrag('#sidebar-item', 'dragover')
        const sideDrop = fireDrag('#sidebar-item', 'drop', 'side.png')
        const afterSideDrop = window.__dropProbe.getSnapshot()

        // 6. Floating pane overlapping Conversation clears an ACTIVE Chat overlay
        fireDrag('#conv-body', 'dragenter')
        const beforeFloatHover = window.__dropProbe.getSnapshot()
        window.__dropProbe.setLayout('floating')
        fireDrag('#float-drop', 'dragenter', 'sample.png', '#conv-body')
        const floatHover = window.__dropProbe.getSnapshot()

        // 7. Fullscreen rightbar clears an ACTIVE Chat overlay
        window.__dropProbe.setLayout('split')
        fireDrag('#conv-body', 'dragenter')
        const beforeFullscreenHover = window.__dropProbe.getSnapshot()
        window.__dropProbe.setLayout('fullscreen')
        fireDrag('#conv-body', 'dragenter')
        const fullscreenHover = window.__dropProbe.getSnapshot()

        // 7b. Collapsed fullscreen rightbar panel attribute does NOT suppress Conversation drop
        window.__dropProbe.setLayout('split')
        const rbSession = document.querySelector('[data-sidebar-right-session]')
        rbSession.setAttribute('data-sidebar-right-panel', 'fullscreen')
        fireDrag('#conv-body', 'dragenter')
        const collapsedFullscreenHover = window.__dropProbe.getSnapshot()
        rbSession.removeAttribute('data-sidebar-right-panel')

        // 8. Pure chat wide layout + light theme + disabled state
        window.__dropProbe.setTheme('light')
        window.__dropProbe.setLayout('chat')
        window.__dropProbe.setCanAcceptDrop(false)
        fireDrag('#conv-body', 'dragenter')
        const wideDisabled = window.__dropProbe.getSnapshot()

        return {
          done: true,
          narrowHover,
          afterSweep,
          afterCanvasDrop,
          afterClipDrop,
          sideOver,
          sideDrop,
          afterSideDrop,
          beforeFloatHover,
          floatHover,
          beforeFullscreenHover,
          fullscreenHover,
          collapsedFullscreenHover,
          wideDisabled,
        }
      } catch (error) {
        return { done: false, error: error instanceof Error ? error.stack || error.message : String(error) }
      }
    },
  })

  assert.equal(result.done, true, result.error ?? 'probe failed')

  // Narrow split column containment & container query
  assert.equal(result.narrowHover.overlayVisible, true)
  assert.equal(result.narrowHover.overlayScoped, 'true')
  assert.equal(result.narrowHover.titleFontSize, '16px')
  assert.ok(result.narrowHover.overlayZ > result.narrowHover.composerZ)
  assert.ok(result.narrowHover.floatZ > result.narrowHover.overlayZ)
  assert.ok(result.narrowHover.overlayRect.left >= result.narrowHover.convRect.left - 0.5)
  assert.ok(result.narrowHover.overlayRect.right <= result.narrowHover.convRect.right + 0.5)
  assert.ok(result.narrowHover.titleRect.left >= result.narrowHover.wrapRect.left)
  assert.ok(result.narrowHover.titleRect.right <= result.narrowHover.wrapRect.right)

  // Sweep & stopPropagation() drop clearing
  assert.equal(result.afterSweep.overlayVisible, false)
  assert.equal(result.afterCanvasDrop.overlayVisible, false)
  assert.equal(result.afterCanvasDrop.canvasDropCount, 1)
  assert.equal(result.afterCanvasDrop.chatFileCount, 0)

  // Rightbar drop without stopPropagation() leaks 0 files
  assert.equal(result.afterClipDrop.overlayVisible, false)
  assert.equal(result.afterClipDrop.chatFileCount, 0)

  // Left sidebar silent guard
  assert.equal(result.sideOver.defaultPrevented, true)
  assert.equal(result.sideOver.dropEffect, 'none')
  assert.equal(result.sideDrop.defaultPrevented, true)
  assert.equal(result.afterSideDrop.overlayVisible, false)
  assert.equal(result.afterSideDrop.chatFileCount, 0)

  // Floating pane & fullscreen rightbar clear an already-active overlay; collapsed fullscreen does not suppress
  assert.equal(result.beforeFloatHover.overlayVisible, true)
  assert.equal(result.floatHover.overlayVisible, false)
  assert.equal(result.beforeFullscreenHover.overlayVisible, true)
  assert.equal(result.fullscreenHover.overlayVisible, false)
  assert.equal(result.collapsedFullscreenHover.overlayVisible, true)

  // Wide pure-chat disabled state (still excludes left sidebar)
  assert.equal(result.wideDisabled.overlayVisible, true)
  assert.equal(result.wideDisabled.overlayDisabled, 'true')
  assert.equal(result.wideDisabled.descVisible, false)
  assert.equal(result.wideDisabled.titleText, '当前无法添加文件')
  assert.ok(result.wideDisabled.overlayRect.left >= 219.5)
})
