// @vitest-environment jsdom
/**
 * The two settings cards in the panel's settings view.
 *
 * The panel is the writer of both switches, so this spec pins the contract the
 * page side depends on: the card structure (feature name above a single switch
 * row), the key each switch is bound to, the state each switch reads, and the
 * three things a toggle does — persist, mirror, and tell the active tab.
 *
 * The React tree is read from source rather than rendered: the panel only mounts
 * against a live bridge, and what the page side actually depends on is the keys,
 * the copy and the switch wiring, all of which are static here.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FEATURE_FLAG, readFlagSync } from '../src/feature-flags.ts'
import { readFabVisibilityModeSync } from '../src/fab-visibility.ts'
import { PANEL_COPY } from '../src/panel/strings.ts'

const root = process.cwd()
const APP = readFileSync(resolve(root, 'src/panel/App.tsx'), 'utf8')
const STYLES = readFileSync(resolve(root, 'src/panel/styles.css'), 'utf8')

/** The JSX of one grouped feature-switch row from its `id` to the next row or closing section. */
function cardOf(source: string, id: string): string {
  const start = source.indexOf(`id="${id}"`)
  expect(start, `settings row not found: ${id}`).toBeGreaterThan(-1)
  const nextRow = source.indexOf('<div className="feature-switch"', start + 1)
  const sectionEnd = source.indexOf('</section>', start)
  const end = nextRow !== -1 && nextRow < sectionEnd ? nextRow : sectionEnd
  expect(end, `settings row is not closed: ${id}`).toBeGreaterThan(start)
  return source.slice(start, end)
}

/** The body of a top-level function declared in the panel source. */
function functionBodyOf(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`)
  expect(start, `function not found: ${name}`).toBeGreaterThan(-1)
  const end = source.indexOf('\n  }', start)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

/** Declarations of the rule whose selector is exactly `selector`. */
function declarationsOf(css: string, selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const lines = clean.split('\n')
  const at = lines.findIndex((line) => line.trim() === `${selector} {`)
  expect(at, `css rule not found: ${selector}`).toBeGreaterThan(-1)
  const body = lines.slice(at).join('\n')
  return body.slice(body.indexOf('{') + 1, body.indexOf('}'))
}

describe('the two page-surface switches', () => {
  it('titles both cards and labels both switches in the user\'s language', () => {
    expect(PANEL_COPY.zh.settings.pageFeaturesSection).toBe('页面功能')
    expect(PANEL_COPY.zh.settings.fabToggle).toBe('悬浮球')
    expect(PANEL_COPY.zh.settings.fabModeLabels).toEqual({
      supported: '支持网站',
      all: '所有网站',
      off: '始终隐藏',
    })
    expect(PANEL_COPY.zh.settings.fabModeHelp.supported).toMatch(/X 和 TikTok/)
    expect(PANEL_COPY.zh.settings.shortcutTitle).toBe('呼出侧边栏快捷键')

    expect(PANEL_COPY.zh.settings.mediaHoverToggle).toBe('图片悬浮栏')
    expect(PANEL_COPY.zh.settings.mediaHoverToggleHelp).toMatch(/悬停/)
    expect(PANEL_COPY.zh.settings.mediaHoverToggleHelp).toMatch(/工具栏/)

    expect(PANEL_COPY.en.settings.pageFeaturesSection).toBe('Page features')
    expect(PANEL_COPY.en.settings.fabToggle).not.toBe('')
    expect(PANEL_COPY.en.settings.fabModeHelp.supported).toMatch(/X and TikTok/)
    expect(PANEL_COPY.en.settings.shortcutTitle).not.toBe('')
    expect(PANEL_COPY.en.settings.mediaHoverToggle).not.toBe('')
    expect(PANEL_COPY.en.settings.mediaHoverToggleHelp).toMatch(/hover/i)
  })

  it('renders a floating-ball card bound to the floating-ball switch', () => {
    expect(APP).toContain('settings-card-heading')
    expect(APP).toContain('copy.settings.pageFeaturesSection')
    const card = cardOf(APP, 'omnimux-fab-setting')
    expect(card).toContain('copy.settings.fabToggle')
    expect(card).toContain('copy.settings.fabModeHelp[fabVisibilityMode]')
    expect(card).toContain('role="radiogroup"')
    expect(card).toContain('role="radio"')
    expect(card).toContain('aria-checked={selected}')
    expect(card).toContain('updateFabVisibilityMode(mode)')
  })

  it('renders an image-toolbar card bound to the hover-capsule switch', () => {
    const card = cardOf(APP, 'omnimux-media-hover-setting')
    expect(card).toContain('copy.settings.mediaHoverToggle')
    expect(card).toContain('copy.settings.mediaHoverToggleHelp')
    expect(card).toContain('className="setting-toggle"')
    expect(card).toContain('type="checkbox"')
    expect(card).toContain('checked={mediaHoverEnabled}')
    expect(card).toContain('updateFeatureFlag(FEATURE_FLAG.mediaHover, event.target.checked)')
    expect(card).toContain('setting-toggle-control')
  })

  it('shows both cards inside the settings view, below the workspace settings card', () => {
    const settingsView = APP.slice(APP.indexOf('if (showSettings) {'))
    const fab = settingsView.indexOf('omnimux-fab-setting')
    const mediaHover = settingsView.indexOf('omnimux-media-hover-setting')
    const workspace = settingsView.indexOf('Associated Workspace')
    expect(workspace).toBeGreaterThan(-1)
    expect(fab).toBeGreaterThan(workspace)
    expect(mediaHover).toBeGreaterThan(fab)
  })

  it('starts both switches from the stored value, which defaults to on', () => {
    expect(APP).toContain(`useState<FabVisibilityMode>(() => readFabVisibilityModeSync())`)
    expect(APP).toContain(`useState<boolean>(() => readFlagSync(FEATURE_FLAG.mediaHover))`)
    expect(readFabVisibilityModeSync()).toBe('supported')
    expect(readFlagSync(FEATURE_FLAG.mediaHover)).toBe(true)
  })

  it('persists a toggle and tells the active tab about it', () => {
    const updateFab = functionBodyOf(APP, 'updateFabVisibilityMode')
    expect(updateFab).toContain('void writeFabVisibilityMode(mode)')
    expect(updateFab).toContain('void notifyFabVisibility({ mode })')

    const update = functionBodyOf(APP, 'updateFeatureFlag')
    expect(update).toContain('void writeFlag(key, enabled)')
    expect(update).toContain('void notifyFeatureFlag(key, enabled)')
    expect(update).toContain('setMediaHoverEnabled(enabled)')

    const notify = functionBodyOf(APP, 'notifyFeatureFlag')
    expect(notify).toContain('chrome.tabs.query({ active: true, currentWindow: true })')
    expect(notify).toContain('chrome.tabs.sendMessage(tabId, featureFlagMessage(key, enabled))')

    const notifyFab = functionBodyOf(APP, 'notifyFabVisibility')
    expect(notifyFab).toContain('chrome.tabs.query({ active: true, currentWindow: true })')
    expect(notifyFab).toContain('chrome.tabs.sendMessage(tabId, fabVisibilityMessage(update))')
  })

  it('reads both switches back from storage and follows changes made elsewhere', () => {
    expect(APP).toContain('readFabVisibilityMode()')
    expect(APP).toContain('readFabHiddenHosts()')
    expect(APP).toContain('subscribeFabVisibility(')
    expect(APP).toContain('readFlag(FEATURE_FLAG.mediaHover)')
    expect(APP).toContain('subscribeFlag(FEATURE_FLAG.mediaHover, setMediaHoverEnabled)')
  })
})

describe('the settings switch chrome', () => {
  it('draws the card heading inside the existing rounded card', () => {
    expect(declarationsOf(STYLES, '.settings-panel')).toMatch(/border-radius:\s*16px/)
    const heading = declarationsOf(STYLES, '.settings-card-heading')
    expect(heading).toMatch(/padding:/)
    expect(heading).toMatch(/font-weight:/)
  })

  it('slides the knob with a transition instead of snapping', () => {
    const track = declarationsOf(STYLES, '.setting-toggle-control')
    expect(track).toMatch(/border-radius:\s*999px/)
    expect(track).toMatch(/transition:[^;]*background-color/)

    const knob = declarationsOf(STYLES, '.setting-toggle-control > span')
    expect(knob).toMatch(/border-radius:\s*50%/)
    expect(knob).toMatch(/transition:[^;]*transform/)

    const checked = declarationsOf(STYLES, '.setting-toggle-input:checked + .setting-toggle-control > span')
    expect(checked).toMatch(/transform:\s*translateX\(/)
  })
})
