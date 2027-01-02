/**
 * End-to-end verification of floating ball visibility defaults, hover dismiss
 * quick menu, per-site hide/restore, mode switching, and live keyboard shortcut
 * reading inside a real Chromium instance with the built unpacked extension.
 */

import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const PLUGIN_ROOT = resolve(import.meta.dirname, '../..')
const DIST = join(PLUGIN_ROOT, 'extension/dist')

function chromiumExecutable(): string | undefined {
  const cacheRoot = join(homedir(), 'Library', 'Caches', 'ms-playwright')
  if (!existsSync(cacheRoot)) return undefined
  for (const dir of readdirSync(cacheRoot).filter((entry) => entry.startsWith('chromium-')).sort().reverse()) {
    const candidate = join(cacheRoot, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

const hasPlaywright = (() => {
  try { createRequire(import.meta.url).resolve('playwright-core'); return true } catch { return false }
})()
const executable = chromiumExecutable()
const runnable = hasPlaywright && executable !== undefined && existsSync(join(DIST, 'manifest.json'))

const syntheticPage = (title: string) =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1></body></html>`

describe.skipIf(!runnable)('floating ball visibility and side panel shortcut E2E (#1861)', () => {
  it('filters default sites, hides per-page/per-site via opaque menu, restores from settings, and reads live command shortcut', { timeout: 120_000 }, async () => {
    const playwright = await import('playwright-core') as unknown as {
      chromium: {
        launchPersistentContext: (profile: string, options: Record<string, unknown>) => Promise<{
          serviceWorkers: () => Array<{ url: () => string }>
          waitForEvent: (event: string, options: { timeout: number }) => Promise<{ url: () => string }>
          pages: () => Array<unknown>
          newPage: () => Promise<unknown>
          close: () => Promise<void>
        }>
      }
    }

    const profile = mkdtempSync(join(tmpdir(), 'omnimux-fab-e2e-'))
    const context = await playwright.chromium.launchPersistentContext(profile, {
      executablePath: executable,
      headless: true,
      colorScheme: 'dark',
      viewport: { width: 1280, height: 800 },
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        '--no-first-run',
      ],
    })

    type MinimalPage = {
      route: (pattern: string, handler: (route: { fulfill: (res: { contentType: string; body: string }) => void }) => void) => Promise<void>
      goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>
      reload: (opts?: Record<string, unknown>) => Promise<unknown>
      waitForFunction: (fn: unknown) => Promise<unknown>
      waitForSelector: (selector: string, opts?: Record<string, unknown>) => Promise<unknown>
      waitForTimeout: (ms: number) => Promise<void>
      setViewportSize: (size: { width: number; height: number }) => Promise<void>
      click: (selector: string) => Promise<void>
      evaluate: <T = unknown>(fn: unknown) => Promise<T>
    }

    const readFabState = (page: MinimalPage) => page.evaluate<{
      display: string | null
      menuHidden: boolean | null
      menuBackdrop: string | null
      pageLocalStorage: string | null
    }>(() => {
      const sr = document.getElementById('omnimux-companion-root')?.shadowRoot
      const fab = sr?.getElementById('omnimux-fab-btn')
      const menu = sr?.getElementById('omnimux-fab-quick-menu')
      return {
        display: fab ? getComputedStyle(fab).display : null,
        menuHidden: menu ? menu.hidden : null,
        menuBackdrop: menu ? getComputedStyle(menu).backdropFilter : null,
        pageLocalStorage: localStorage.getItem('omnimux_fab_hidden_hosts'),
      }
    })

    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20_000 })
      const extId = new URL(worker.url()).host
      const page = (context.pages()[0] ?? await context.newPage()) as MinimalPage

      await page.route('https://example.com/**', (r) => r.fulfill({ contentType: 'text/html', body: syntheticPage('Example') }))
      await page.route('https://x.com/**', (r) => r.fulfill({ contentType: 'text/html', body: syntheticPage('X Home') }))
      await page.route('https://www.tiktok.com/**', (r) => r.fulfill({ contentType: 'text/html', body: syntheticPage('TikTok') }))

      // Default site filtering
      await page.goto('https://example.com/', { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-btn')))
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).toBe('none')

      await page.goto('https://www.tiktok.com/foryou', { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-btn')))
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).not.toBe('none')

      await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-btn')))
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).not.toBe('none')

      // Open opaque quick menu via dismiss trigger and hide for now
      await page.evaluate(() => {
        document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-dismiss-btn')?.click()
      })
      const menuState = await readFabState(page)
      expect(menuState.menuHidden).toBe(false)
      expect(menuState.menuBackdrop).toBe('none')

      await page.evaluate(() => {
        document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-hide-page')?.click()
      })
      expect((await readFabState(page)).display).toBe('none')

      // Reload clears temporary hide
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-btn')))
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).not.toBe('none')

      // Right-click and hide on site without polluting page localStorage
      await page.evaluate(() => {
        const sr = document.getElementById('omnimux-companion-root')?.shadowRoot
        sr?.getElementById('omnimux-fab-btn')?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        sr?.getElementById('omnimux-fab-hide-site')?.click()
      })
      await page.waitForTimeout(200)
      const hiddenState = await readFabState(page)
      expect(hiddenState.display).toBe('none')
      expect(hiddenState.pageLocalStorage).toBeNull()

      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-btn')))
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).toBe('none')

      // Settings page: restore hidden host, check modes, check live shortcut
      const panelPage = await context.newPage() as MinimalPage
      await panelPage.setViewportSize({ width: 360, height: 780 })
      await panelPage.goto(`chrome-extension://${extId}/panel/index.html`, { waitUntil: 'domcontentloaded' })
      await panelPage.waitForSelector('.settings-trigger', { timeout: 15_000 })
      await panelPage.click('.settings-trigger')
      await panelPage.waitForSelector('#omnimux-fab-setting', { timeout: 10_000 })
      await panelPage.waitForTimeout(250)

      const settingsState = await panelPage.evaluate<{
        mode: string | null
        chips: string[]
        shortcut: string | null
        overflowX: boolean
      }>(() => ({
        mode: document.querySelector('#omnimux-fab-setting .fab-mode-option[aria-checked="true"]')?.getAttribute('data-mode') ?? null,
        chips: [...document.querySelectorAll('#omnimux-fab-setting .fab-host-chip > span')].map((el) => el.textContent ?? ''),
        shortcut: document.querySelector('#omnimux-shortcut-setting .shortcut-kbd')?.textContent ?? null,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      }))
      expect(settingsState.mode).toBe('supported')
      expect(settingsState.chips).toEqual(['x.com'])
      expect(settingsState.shortcut).toBeTruthy()
      expect(settingsState.overflowX).toBe(false)

      // Restore x.com and verify live tab re-shows FAB
      await panelPage.click('#omnimux-fab-setting .fab-host-chip button')
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).not.toBe('none')

      // Switch to all -> example.com shows FAB; switch to off -> both hidden
      await panelPage.click('#omnimux-fab-setting .fab-mode-option[data-mode="all"]')
      await page.goto('https://example.com/', { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(() => Boolean(document.getElementById('omnimux-companion-root')?.shadowRoot?.getElementById('omnimux-fab-btn')))
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).not.toBe('none')

      await panelPage.click('#omnimux-fab-setting .fab-mode-option[data-mode="off"]')
      await page.waitForTimeout(200)
      expect((await readFabState(page)).display).toBe('none')
    } finally {
      await context.close().catch(() => {})
      rmSync(profile, { recursive: true, force: true })
    }
  })
})
