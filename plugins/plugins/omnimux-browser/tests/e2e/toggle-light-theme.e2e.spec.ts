/**
 * End-to-end verification of settings toggle track colors across all four
 * theme attribute and OS color-scheme combinations in real Chromium (#1865).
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

describe.skipIf(!runnable)('settings toggle track theme matrix E2E (#1865)', () => {
  it('renders crisp light and dark tracks across auto and explicit theme modes', { timeout: 120_000 }, async () => {
    const playwright = await import('playwright-core') as unknown as {
      chromium: {
        launchPersistentContext: (profile: string, options: Record<string, unknown>) => Promise<{
          serviceWorkers: () => Array<{ url: () => string }>
          waitForEvent: (event: string, options: { timeout: number }) => Promise<{ url: () => string }>
          newPage: () => Promise<unknown>
          close: () => Promise<void>
        }>
      }
    }

    const profile = mkdtempSync(join(tmpdir(), 'omnimux-toggle-e2e-'))
    const context = await playwright.chromium.launchPersistentContext(profile, {
      executablePath: executable,
      headless: true,
      colorScheme: 'light',
      viewport: { width: 420, height: 820 },
      args: [
        `--disable-extensions-except=${DIST}`,
        `--load-extension=${DIST}`,
        '--no-first-run',
      ],
    })

    type MinimalPage = {
      goto: (url: string, opts?: Record<string, unknown>) => Promise<unknown>
      waitForSelector: (selector: string, opts?: Record<string, unknown>) => Promise<unknown>
      waitForTimeout: (ms: number) => Promise<void>
      emulateMedia: (opts: { colorScheme: 'light' | 'dark' }) => Promise<void>
      click: (selector: string, opts?: Record<string, unknown>) => Promise<void>
      evaluate: <T = unknown>(fn: unknown) => Promise<T>
    }

    const readToggleColors = (page: MinimalPage) => page.evaluate<{
      on: { trackBg: string | null; trackBorder: string | null; knobBg: string | null }
      off: { trackBg: string | null; trackBorder: string | null; knobBg: string | null }
    }>(() => {
      const read = (sel: string) => {
        const track = document.querySelector(`${sel} .setting-toggle-control`)
        const knob = document.querySelector(`${sel} .setting-toggle-control > span`)
        const ts = track ? getComputedStyle(track) : null
        const ks = knob ? getComputedStyle(knob) : null
        return {
          trackBg: ts?.backgroundColor ?? null,
          trackBorder: ts?.borderColor ?? null,
          knobBg: ks?.backgroundColor ?? null,
        }
      }
      return {
        on: read('#omnimux-media-hover-setting'),
        off: read('#omnimux-velocity-setting'),
      }
    })

    const expectedLight = {
      on: { trackBg: 'rgb(9, 9, 11)', trackBorder: 'rgb(9, 9, 11)', knobBg: 'rgb(255, 255, 255)' },
      off: { trackBg: 'rgb(226, 232, 240)', trackBorder: 'rgb(203, 213, 225)', knobBg: 'rgb(255, 255, 255)' },
    }
    const expectedDark = {
      on: { trackBg: 'rgb(255, 255, 255)', trackBorder: 'rgb(255, 255, 255)', knobBg: 'rgb(9, 9, 11)' },
      off: { trackBg: 'rgb(39, 39, 42)', trackBorder: 'rgba(255, 255, 255, 0.15)', knobBg: 'rgb(161, 161, 170)' },
    }

    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 20_000 })
      const extId = new URL(worker.url()).host
      const page = await context.newPage() as MinimalPage
      await page.goto(`chrome-extension://${extId}/panel/index.html`, { waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.settings-trigger', { timeout: 15_000 })
      await page.click('.settings-trigger')
      await page.waitForSelector('#omnimux-media-hover-setting', { timeout: 10_000 })
      await page.click('#omnimux-velocity-setting .setting-toggle-input', { force: true })
      await page.waitForTimeout(200)

      await page.emulateMedia({ colorScheme: 'light' })
      await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
      await page.waitForTimeout(200)
      expect(await readToggleColors(page)).toEqual(expectedLight)

      await page.emulateMedia({ colorScheme: 'dark' })
      await page.evaluate(() => document.documentElement.removeAttribute('data-theme'))
      await page.waitForTimeout(200)
      expect(await readToggleColors(page)).toEqual(expectedDark)

      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      await page.waitForTimeout(200)
      expect(await readToggleColors(page)).toEqual(expectedLight)

      await page.emulateMedia({ colorScheme: 'light' })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
      await page.waitForTimeout(200)
      expect(await readToggleColors(page)).toEqual(expectedDark)
    } finally {
      await context.close().catch(() => {})
      rmSync(profile, { recursive: true, force: true })
    }
  })
})
