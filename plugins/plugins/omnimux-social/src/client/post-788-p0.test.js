import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh, en } from './locales.js'
import { STYLES } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../../../../..')
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
]) {
  if (dom.window[key]) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ children }) => children,
  Input: (props) => h('input', props),
  Modal: ({ open, title, description, children, footer }) => (open
    ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer)
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => h(
    'div',
    null,
    anchor,
    children,
    open ? h('div', { role: 'menu' }, items.map((item) => h('button', {
      key: item.id,
      type: 'button',
      role: 'menuitem',
      onClick: () => onSelect?.(item.id),
    }, item.label))) : null,
  ),
}
const primitives = new Proxy(basePrimitives, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

function loadClientModule(relPath) {
  const entry = resolve(here, relPath)
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: entry.endsWith('.jsx') ? 'jsx' : 'js' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    loader: { '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(
    mod,
    mod.exports,
    (id) => (id === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : require(id)),
  )
  return mod.exports
}

const { SocialStage } = loadClientModule('./SocialStage.jsx')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

// Upstream design-platform.css palette fallback for shallow CI checkouts without submodules.
const FALLBACK_TOKENS = {
  light: {
    '--dsw-alias-bg-base': [255, 255, 255, 1],
    '--dsw-alias-bg-layer-1': [245, 246, 248, 1],
    '--dsw-alias-bg-layer-2': [240, 241, 245, 1],
    '--dsw-alias-card-fill': [255, 255, 255, 1],
    '--dsw-alias-label-primary': [15, 17, 21, 1],
    '--dsw-alias-label-secondary': [97, 102, 107, 1],
    '--dsw-alias-brand-primary': [15, 17, 21, 1],
    '--dsw-alias-state-error-primary': [236, 19, 19, 1],
    '--dsw-alias-state-success-primary': [34, 197, 94, 1],
    '--dsw-alias-state-success-tertiary': [220, 252, 231, 1],
    '--dsw-alias-state-warn-primary': [245, 158, 11, 1],
    '--dsw-alias-state-warn-tertiary': [254, 243, 199, 1],
  },
  dark: {
    '--dsw-alias-bg-base': [21, 21, 23, 1],
    '--dsw-alias-bg-layer-1': [33, 33, 35, 1],
    '--dsw-alias-bg-layer-2': [44, 44, 46, 1],
    '--dsw-alias-card-fill': [33, 33, 35, 1],
    '--dsw-alias-label-primary': [249, 250, 251, 1],
    '--dsw-alias-label-secondary': [207, 211, 214, 1],
    '--dsw-alias-brand-primary': [249, 250, 251, 1],
    '--dsw-alias-state-error-primary': [242, 90, 90, 1],
    '--dsw-alias-state-success-primary': [34, 197, 94, 1],
    '--dsw-alias-state-success-tertiary': [20, 83, 45, 1],
    '--dsw-alias-state-warn-primary': [245, 158, 11, 1],
    '--dsw-alias-state-warn-tertiary': [120, 53, 15, 1],
  },
}

function parseColorStr(str) {
  if (!str) return null
  const s = str.trim()
  const m = s.match(/rgba?\(([^)]+)\)/i)
  if (m) {
    const parts = m[1].replace('/', ' ').split(/[\s,]+/).filter(Boolean).map((x) => (x.endsWith('%') ? parseFloat(x) / 100 : Number(x)))
    return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1]
  }
  if (s.startsWith('#')) {
    const hHex = s.slice(1)
    if (hHex.length === 6) {
      return [parseInt(hHex.slice(0, 2), 16), parseInt(hHex.slice(2, 4), 16), parseInt(hHex.slice(4, 6), 16), 1]
    }
  }
  return null
}

function loadThemeTokenMaps() {
  const themeCssPath = join(repoRoot, 'app/deepseek-harness/packages/client/ui-theme/src/styles/design-platform.css')
  if (!existsSync(themeCssPath)) return FALLBACK_TOKENS
  const raw = readFileSync(themeCssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rootVars = {}
  const lightVars = {}
  const darkVars = {}
  for (const [, sel, body] of raw.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const s = sel.trim()
    const decls = {}
    for (const [, k, v] of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      decls[k] = v.trim()
    }
    if (s.includes(':root')) Object.assign(rootVars, decls)
    else if (s.includes('data-ds-dark-theme')) Object.assign(darkVars, decls)
    else if (s.includes('body')) Object.assign(lightVars, decls)
  }
  const resolveExpr = (vars, expr, depth = 0) => (!expr || depth > 10)
    ? expr
    : expr.replace(/var\((--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\)/gi, (_, k, fb) => resolveExpr(vars, vars[k] || fb || '', depth + 1))

  const buildMap = (vars) => {
    const out = {}
    for (const k of Object.keys(FALLBACK_TOKENS.light)) {
      out[k] = parseColorStr(resolveExpr(vars, vars[k])) || FALLBACK_TOKENS.light[k]
    }
    return out
  }
  const lVars = { ...rootVars, ...lightVars }
  const dVars = { ...lVars, ...darkVars }
  return { light: buildMap(lVars), dark: buildMap(dVars) }
}

function over(fg, bg) {
  const a = fg[3] ?? 1
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1]
}

function relLum(rgb) {
  const lin = (x) => {
    const s = x / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
}

function contrastRatio(fg, bg) {
  const composited = over(fg, bg)
  const l1 = relLum(composited)
  const l2 = relLum(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function evalCssColor(expr, tokens, underBg) {
  const s = String(expr || '').trim()
  const cm = s.match(/^color-mix\(\s*in\s+srgb\s*,\s*([^,]+)\s+([\d.]+)%\s*,\s*(.+)\)$/i)
  if (cm) {
    const c1 = evalCssColor(cm[1], tokens, underBg)
    const p1 = parseFloat(cm[2]) / 100
    const c2 = evalCssColor(cm[3], tokens, underBg)
    const resolved2 = over(c2, underBg)
    return [
      c1[0] * p1 + resolved2[0] * (1 - p1),
      c1[1] * p1 + resolved2[1] * (1 - p1),
      c1[2] * p1 + resolved2[2] * (1 - p1),
      1,
    ]
  }
  const vm = s.match(/^var\((--[a-z0-9-]+)(?:\s*,\s*([^)]+))?\)$/i)
  if (vm) {
    const c = tokens[vm[1]]
    assert.ok(c, `Unrecognized CSS token in styles.js rule: ${vm[1]}`)
    return over(c, underBg)
  }
  const lit = parseColorStr(s)
  assert.ok(lit, `Unexpected CSS color value: ${s}`)
  return over(lit, underBg)
}

function extractCssDecls(selectorSubstring) {
  const escaped = selectorSubstring.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'm')
  const m = STYLES.match(re)
  assert.ok(m, `Missing CSS rule for ${selectorSubstring}`)
  const decls = {}
  for (const [, k, v] of m[1].matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
    decls[k] = v.trim()
  }
  return decls
}

describe('omnimux-social Issue #789 post-#788 P0 fixes & property regressions', () => {
  it('P0-1: eliminates --dsw-alias-state-*-secondary backgrounds and passes WCAG AA contrast across Light & Dark', () => {
    const forbiddenMatches = STYLES.match(/--dsw-alias-state-(?:error|success|warn)-secondary/g) || []
    assert.equal(
      forbiddenMatches.length,
      0,
      `Found saturated state-*-secondary references in styles.js: ${forbiddenMatches.join(', ')}`,
    )

    const themes = loadThemeTokenMaps()
    const pillTargets = [
      '.omnimux-social-net-pill[data-tone="ok"]',
      '.omnimux-social-net-pill[data-tone="error"]',
      '.omnimux-social-cooldown-pill',
      '.omnimux-social-toast[data-error="true"]',
      '.omnimux-social-notice[data-tone="error"]',
      '.omnimux-social-banner[data-tone="warn"]',
      '.omnimux-social-banner[data-tone="error"]',
    ]

    for (const [modeName, tokens] of Object.entries(themes)) {
      const cardBg = over(tokens['--dsw-alias-card-fill'], tokens['--dsw-alias-bg-base'])
      for (const sel of pillTargets) {
        const decls = extractCssDecls(sel)
        const bgExpr = decls.background || decls['background-color']
        assert.ok(bgExpr, `${sel} must declare an opaque background`)
        const bgColor = evalCssColor(bgExpr, tokens, cardBg)
        const titleColor = evalCssColor(decls.color || 'var(--dsw-alias-label-primary)', tokens, bgColor)
        const ratioTitle = contrastRatio(titleColor, bgColor)
        assert.ok(ratioTitle >= 4.5, `${modeName} ${sel} primary contrast ${ratioTitle.toFixed(2)}:1 < 4.5:1`)

        if (sel.includes('.omnimux-social-banner')) {
          const descColor = over(tokens['--dsw-alias-label-secondary'], bgColor)
          const ratioDesc = contrastRatio(descColor, bgColor)
          assert.ok(ratioDesc >= 4.5, `${modeName} ${sel} description contrast ${ratioDesc.toFixed(2)}:1 < 4.5:1`)

          const errDecls = extractCssDecls('.omnimux-social-banner .omnimux-social-field-error')
          const errColor = evalCssColor(errDecls.color, tokens, bgColor)
          const ratioErr = contrastRatio(errColor, bgColor)
          assert.ok(ratioErr >= 4.5, `${modeName} ${sel} nested field-error contrast ${ratioErr.toFixed(2)}:1 < 4.5:1`)
        }
      }

      // Checked switch thumb vs brand track must be >= 3:1 in both themes
      const thumbDecls = extractCssDecls('.omnimux-social-switch[aria-checked="true"] .omnimux-social-switch-thumb')
      const trackColor = evalCssColor('var(--dsw-alias-brand-primary)', tokens, tokens['--dsw-alias-bg-base'])
      const thumbColor = evalCssColor(thumbDecls.background, tokens, trackColor)
      const ratioSwitch = contrastRatio(thumbColor, trackColor)
      assert.ok(ratioSwitch >= 3.0, `${modeName} checked switch thumb contrast ${ratioSwitch.toFixed(2)}:1 < 3.0:1`)
    }
  })

  it('P0-2: clamps AccountInspectorDrawer and all client <Drawer> widths safely on 390px viewports', () => {
    const clientFiles = readdirSync(here).filter((f) => f.endsWith('.jsx'))
    for (const file of clientFiles) {
      const content = readFileSync(join(here, file), 'utf8')
      const drawerTags = content.match(/<Drawer[\s\S]*?>/g) || []
      for (const tag of drawerTags) {
        const bareNumeric = tag.match(/\bwidth=\{(\d+)\}/)
        assert.equal(bareNumeric, null, `${file} must not pass bare numeric Drawer width={${bareNumeric?.[1]}}`)
        const fixedPx = tag.match(/\bwidth="(\d+px)"/)
        assert.equal(fixedPx, null, `${file} must not pass unclamped Drawer width="${fixedPx?.[1]}"`)
      }
    }
    const inspectorSrc = readFileSync(join(here, 'AccountInspectorDrawer.jsx'), 'utf8')
    assert.ok(inspectorSrc.includes('width="min(440px, 100vw)"'))
  })

  it('P0-3 & P0-4: resolves XHS+YouTube incompatible mode in PublishComposer and exposes sidecar/core diagnostics', async () => {
    const accounts = [
      {
        id: 'acc_xhs',
        platform: 'xhs',
        displayName: '小红书主号',
        handle: '@xhs_main',
        status: 'active',
        loginState: 'logged_in',
        profileId: 'p_xhs',
        agent_usable: true,
        consistency: { level: 'pass', score: 100, checks: [] },
      },
      {
        id: 'acc_yt',
        platform: 'youtube',
        displayName: 'YouTube 频道',
        handle: '@yt_main',
        status: 'active',
        loginState: 'logged_in',
        profileId: 'p_yt',
        agent_usable: true,
        consistency: { level: 'pass', score: 100, checks: [] },
      },
    ]
    const records = [
      {
        id: 'rec_xhs_img',
        platform: 'xhs',
        mode: 'image',
        title: '图文种草',
        caption: '已有图片素材',
        visibility: 'public',
        status: 'draft',
        media: [{ sha256: 'a'.repeat(64), kind: 'image', mimeType: 'image/png', fileName: 'cover.png', bytes: 1200 }],
        tasks: [{ id: 't1', accountId: 'acc_xhs', handle: '@xhs_main', platform: 'xhs', status: 'draft' }],
      },
    ]

    const prevFetch = globalThis.fetch
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            config: { autoStartSidecar: true },
            agent: { installed: true, source: 'managed', path: '/mock/agent' },
            core: { installed: false, source: 'managed', problem: 'Chromium core binary quarantined by OS' },
            widevine: { available: false },
            sidecar: { running: false, state: 'error', lastError: 'fury-agent exited unexpectedly (code=1)' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            paths: { socketPath: '/mock/s.sock', dataDir: '/mock/data' },
            team: { signedIn: false },
          }),
        }
      }
      if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: ['default'], accounts }) }
      if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records }) }
      if (url.includes('/risk/overview')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profiles: [], proxies: [], blocklists: [], extensions: [] }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      // P0-4 on SocialStage banner when sidecar/core report error
      const stageErr = host.querySelector('[data-stage-runtime-error="true"]')
      assert.ok(stageErr && stageErr.textContent.includes('fury-agent exited unexpectedly (code=1)'))

      // P0-4 on RuntimeEnvTab diagnostics notice inside EnvSettingsDrawer
      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()
      const runtimeDiag = document.body.querySelector('[data-runtime-diagnostics="true"]')
      assert.ok(runtimeDiag, 'RuntimeEnvTab must render diagnostics notice when sidecar/core errors exist')
      assert.ok(runtimeDiag.textContent.includes('fury-agent exited unexpectedly (code=1)'))
      assert.ok(runtimeDiag.textContent.includes('Chromium core binary quarantined by OS'))
      const closeEnvBtn = document.body.querySelector('[role="dialog"] button[aria-label="关闭"]')
      if (closeEnvBtn) {
        await act(async () => { closeEnvBtn.click() })
        await flushUi()
      }

      // P0-3 in PublishComposer: switch to 发布记录, edit XHS image draft, add YouTube, inspect YouTube override panel
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()
      const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      if (recordsSubTab) {
        await act(async () => { recordsSubTab.click() })
        await flushUi()
      }
      const editBtn = [...host.querySelectorAll('[data-publish-record-id="rec_xhs_img"] button')].find((b) => b.textContent.trim() === zh.pubEditDraftAction)
      await act(async () => { editBtn.click() })
      await flushUi()

      const openDrawerBtn = host.querySelector('[data-open-account-drawer="true"]')
      await act(async () => { openDrawerBtn.click() })
      await flushUi()
      const ytCheck = document.querySelector('[data-account-drawer="true"] [data-account-id="acc_yt"] input[type="checkbox"]')
      await act(async () => { ytCheck.click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]').click() })
      await flushUi()

      const ytRailBtn = host.querySelector('[data-rail-account-id="acc_yt"] .omnimux-social-pub-rail-select')
      await act(async () => { ytRailBtn.click() })
      await flushUi()

      // Expect explicit conflict notice, video accept attribute/hint, and hidden incompatible PNG thumbnail
      const mismatchNotice = host.querySelector('[data-mode-incompatible-notice="true"]')
      assert.ok(mismatchNotice && mismatchNotice.textContent.includes('YouTube'))
      const fileInput = host.querySelector('.omnimux-social-pub-form input[type="file"]')
      assert.ok(fileInput.getAttribute('accept').includes('video/mp4'), `Expected video accept attr, got: ${fileInput.getAttribute('accept')}`)
      assert.equal(host.querySelector('.omnimux-social-pub-form').textContent.includes(zh.pubDropHintVideo), true)
      assert.equal(host.querySelector('.omnimux-social-pub-form').textContent.includes(zh.pubDropHintImage), false)
      assert.equal(host.querySelector('.omnimux-social-pub-form .omnimux-social-media-thumb'), null)

      // One-click switch to video resolves incompatibility and marks video active
      const switchVideoBtn = host.querySelector('[data-switch-account-mode="video"]')
      await act(async () => { switchVideoBtn.click() })
      await flushUi()
      assert.equal(host.querySelector('[data-mode-incompatible-notice="true"]'), null)
      assert.equal(host.querySelector('[data-mode-option="video"]').getAttribute('data-active'), 'true')
      assert.equal(host.querySelector('[data-rail-account-id="acc_yt"]').textContent.includes(zh.pubIssueModeIncompatible), false)

      // One-click remove account works when testing removal path
      const restoreBtn = [...host.querySelectorAll('.omnimux-social-pub-form button')].find((b) => b.textContent.trim() === zh.pubRestoreBatch)
      await act(async () => { restoreBtn.click() })
      await flushUi()
      const removeBtn = host.querySelector('[data-remove-incompatible-account="acc_yt"]')
      assert.ok(removeBtn)
      await act(async () => { removeBtn.click() })
      await flushUi()
      assert.equal(host.querySelector('[data-rail-account-id="acc_yt"]'), null)

      // Locale hygiene check on added keys (zero U+00B7 middle dots)
      for (const k of [
        'pubAccountModeIncompatibleHint',
        'pubSwitchAccountModeAction',
        'pubRemoveIncompatibleAccount',
        'envDiagSidecarError',
        'envDiagAgentProblem',
        'envDiagCoreProblem',
      ]) {
        assert.equal(typeof zh[k], 'string')
        assert.equal(typeof en[k], 'string')
        assert.equal(zh[k].includes('\u00b7'), false)
        assert.equal(en[k].includes('\u00b7'), false)
      }
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      globalThis.fetch = prevFetch
    }
  })
})
