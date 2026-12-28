import { afterEach, describe, expect, it } from 'vitest'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession, type GoldenSandbox } from '../support/electron-harness.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

interface DragHitResult {
  x: number
  y: number
  decided: string
  draggable: boolean
  owner: string
  hitTarget: boolean
  topTag: string | null
}

async function signInViaDeviceCode(session: GoldenElectronSession, gateway: ScriptedGateway): Promise<void> {
  await session.dismissPreviewNoticeIfPresent()
  await session.page.locator('[data-omnimux-native-runtime]').waitFor({ state: 'visible', timeout: 45_000 })
  const signInBtn = session.page.locator('button.omnimux-native-runtime-signin')
  await signInBtn.waitFor({ state: 'visible', timeout: 30_000 })
  await signInBtn.click()

  const loginDialog = session.page.locator('.omnimux-onboarding-login-dialog')
  await loginDialog.waitFor({ state: 'visible', timeout: 15_000 })
  const primaryBtn = loginDialog.locator('.omnimux-onboarding-login-actions button.dshUk-Button-primary')
  await primaryBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await primaryBtn.click()

  const device = await gateway.waitForDeviceCode(15_000)
  await session.waitForOpenedExternalUrl(url => url.startsWith(gateway.baseUrl) && url.includes(device.userCode), 10_000)
  await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 25_000 })
}

async function inspectControlHit(session: GoldenElectronSession, selector: string): Promise<DragHitResult> {
  return await session.page.evaluate(sel => {
    const targetEl = document.querySelector(sel)
    if (!targetEl) {
      throw new Error(`Selector not found for drag hit inspection: ${sel}`)
    }
    const targetBox = targetEl.getBoundingClientRect()
    const x = targetBox.left + targetBox.width / 2
    const y = targetBox.top + targetBox.height / 2

    let decided = 'none'
    let owner = 'none'
    for (const el of document.querySelectorAll('*')) {
      const style = getComputedStyle(el)
      const region = style.getPropertyValue('-webkit-app-region').trim()
      if (!region || region === 'none' || style.visibility !== 'visible' || ['none', 'contents', 'inline'].includes(style.display)) {
        continue
      }
      const box = el.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0) continue
      if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) {
        decided = region
        owner = el.tagName + (el.className ? `.${String(el.className).split(/\s+/)[0]}` : '')
      }
    }

    const topEl = document.elementFromPoint(x, y)
    return {
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      decided,
      draggable: decided === 'drag',
      owner,
      hitTarget: Boolean(topEl && (targetEl === topEl || targetEl.contains(topEl))),
      topTag: topEl?.tagName ?? null,
    }
  }, selector)
}

async function findDraggableStripPoint(session: GoldenElectronSession): Promise<DragHitResult | null> {
  return await session.page.evaluate(() => {
    const regions: Array<{ region: string; box: DOMRect; owner: string }> = []
    for (const el of document.querySelectorAll('*')) {
      const style = getComputedStyle(el)
      const region = style.getPropertyValue('-webkit-app-region').trim()
      if (!region || region === 'none' || style.visibility !== 'visible' || ['none', 'contents', 'inline'].includes(style.display)) {
        continue
      }
      const box = el.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0) continue
      regions.push({
        region,
        box,
        owner: el.tagName + (el.className ? `.${String(el.className).split(/\s+/)[0]}` : ''),
      })
    }

    const evalPoint = (x: number, y: number) => {
      let decided = 'none'
      let owner = 'none'
      for (const entry of regions) {
        if (x >= entry.box.left && x < entry.box.right && y >= entry.box.top && y < entry.box.bottom) {
          decided = entry.region
          owner = entry.owner
        }
      }
      return { decided, owner }
    }

    for (const entry of regions) {
      if (entry.region !== 'drag' || entry.box.width < 24 || entry.box.height < 8) continue
      const y = entry.box.top + entry.box.height / 2
      const step = Math.max(8, Math.floor(entry.box.width / 12))
      for (let x = entry.box.left + 8; x <= entry.box.right - 8; x += step) {
        const hit = evalPoint(x, y)
        if (hit.decided === 'drag') {
          const topEl = document.elementFromPoint(x, y)
          return {
            x: Math.round(x * 100) / 100,
            y: Math.round(y * 100) / 100,
            decided: hit.decided,
            draggable: true,
            owner: hit.owner,
            hitTarget: Boolean(topEl),
            topTag: topEl?.tagName ?? null,
          }
        }
      }
    }
    return null
  })
}

async function verifyComputerUseSettings(session: GoldenElectronSession): Promise<void> {
  const { page } = session
  await page.locator('[data-omnimux-rail-item="more"]').click({ timeout: 15_000 })
  await page.getByRole('menuitem', { name: /^(?:浏览更多插件|插件|Browse (?:more|other) plugins|Plugins)$/iu })
    .click({ timeout: 10_000 })

  const panel = page.locator('[data-plugin-panel]')
  await panel.waitFor({ state: 'visible', timeout: 15_000 })
  const installed = panel.getByRole('tab', { name: /^(?:我的|My plugins)$/iu })
  if (await installed.isVisible()) await installed.click()

  const desktopItem = panel.locator('[data-next-plugin-controls]').getByRole('button', { name: /^(?:电脑操作|Computer Use) — /u })
  await desktopItem.click({ timeout: 15_000 })
  const next = panel.locator('[data-plugin-item-detail="desktop-next-computer-use"]')
  await next.locator('[data-plugin-row="computer-use-command"]').waitFor({ state: 'visible', timeout: 15_000 })
  expect(await next.locator('[data-plugin-row]').count()).toBe(1)
  await next.locator('.dshNextPermissionList').waitFor({ state: 'visible', timeout: 15_000 })
  await panel.locator('[data-plugin-page-header="detail"]')
    .getByRole('button', { name: /^(?:返回插件|Back to plugins)$/iu }).click({ timeout: 10_000 })
  await desktopItem.waitFor({ state: 'visible', timeout: 15_000 })

  const builtIn = panel.locator('[data-mine-group="builtin"] [data-plugin-item="ui-cua"]')
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    expect(await builtIn.count()).toBe(0)
    return
  }

  await builtIn.getByRole('button', { name: /^(?:自动电脑操作|Computer Use)$/iu }).click({ timeout: 15_000 })
  const official = panel.locator('[data-plugin-item-detail="ui-cua"]')
  const toggle = official.getByRole('switch', { name: /^(?:启用自动电脑操作|Enable Computer Use)$/iu })
  await toggle.waitFor({ state: 'visible', timeout: 15_000 })
  expect(await toggle.getAttribute('aria-checked')).toBe('false')
  expect(await official.getByRole('switch', {
    name: /^(?:允许请求使用系统鼠标和键盘|Allow requests to use the system mouse and keyboard)$/iu,
  }).count()).toBe(0)
  expect(await official.locator('[data-plugin-row="computer-use-command"]').count()).toBe(0)

  // The shell clips its grid, so document scrollWidth alone cannot detect a clipped switch.
  const originalSize = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await toggle.click({ trial: true, timeout: 10_000 })
    const bounds = await toggle.evaluate(button => {
      const rect = button.getBoundingClientRect()
      const panel = button.closest('[data-plugin-panel]')!.getBoundingClientRect()
      return { width: innerWidth, panelRight: panel.right, switchRight: rect.right, switchLeft: rect.left }
    })
    expect(bounds.width).toBe(390)
    expect(bounds.panelRight).toBeLessThanOrEqual(bounds.width)
    expect(bounds.switchRight).toBeLessThanOrEqual(bounds.panelRight)
    expect(bounds.switchLeft).toBeGreaterThanOrEqual(0)
    expect(await toggle.getAttribute('aria-checked')).toBe('false')
  } finally {
    await page.setViewportSize(originalSize)
  }
}

describe('03 Left nav rail fullscreen, drag regions, and overlay z-index (Golden E2E)', () => {
  const sandboxes: GoldenSandbox[] = []
  const gateways: ScriptedGateway[] = []
  const sessions: GoldenElectronSession[] = []

  afterEach(async () => {
    while (sessions.length > 0) {
      const s = sessions.pop()
      try {
        await s?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
      } catch {
        // Ignore cleanup errors on already-failed tests.
      }
    }
    while (gateways.length > 0) {
      await gateways.pop()?.close()
    }
    while (sandboxes.length > 0) {
      await sandboxes.pop()?.cleanup()
    }
  })

  it('switches cleanly between Home and fullscreen business views, preserves app-region hit targets, toggles the sidebar, and opens Settings and Computer Use plugin details', async () => {
    const gateway = await ScriptedGateway.start({ pollIntervalSeconds: 1 })
    gateways.push(gateway)
    gateway.setNextDeviceFlow({ autoApproveAfterPolls: 1 })

    const sandbox = createGoldenSandbox('nav-rail-geometry')
    sandboxes.push(sandbox)

    const session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    sessions.push(session)
    let failed = true

    try {
      await signInViaDeviceCode(session, gateway)

      const initialAttrs = await session.page.evaluate(() => ({
        railActive: document.documentElement.getAttribute('data-omnimux-nav-rail-active'),
        navView: document.documentElement.getAttribute('data-omnimux-nav-view'),
      }))
      expect(initialAttrs.railActive).toBe('1')
      expect(initialAttrs.navView).toBe('home')

      // Check Home drag/no-drag hit targets in expanded mode
      const homeRailHit = await inspectControlHit(session, '[data-omnimux-rail-item="home"]')
      expect(homeRailHit.draggable).toBe(false)
      expect(homeRailHit.hitTarget).toBe(true)

      const toggleBtn = session.page.locator('[data-omnimux-sidebar-toggle-topbar="1"]')
      await toggleBtn.waitFor({ state: 'visible', timeout: 15_000 })
      const toggleExpandedHit = await inspectControlHit(session, '[data-omnimux-sidebar-toggle-topbar="1"]')
      expect(toggleExpandedHit.draggable).toBe(false)
      expect(toggleExpandedHit.hitTarget).toBe(true)

      if (process.platform === 'darwin' || process.platform === 'win32') {
        const dragStripHit = await findDraggableStripPoint(session)
        expect(dragStripHit).not.toBeNull()
        expect(dragStripHit?.draggable).toBe(true)
      }

      // Collapse sidebar and re-verify controls remain clickable & non-draggable (#516)
      const collapsedBefore = await session.page.evaluate(() =>
        document.documentElement.hasAttribute('data-omnimux-left-collapsed'),
      )
      await toggleBtn.click()
      await session.page.waitForFunction(
        prev => document.documentElement.hasAttribute('data-omnimux-left-collapsed') !== prev,
        collapsedBefore,
        { timeout: 10_000 },
      )
      await toggleBtn.waitFor({ state: 'visible', timeout: 10_000 })
      const toggleCollapsedHit = await inspectControlHit(session, '[data-omnimux-sidebar-toggle-topbar="1"]')
      expect(toggleCollapsedHit.draggable).toBe(false)
      expect(toggleCollapsedHit.hitTarget).toBe(true)

      const newSessionBtn = session.page.locator('[data-omnimux-topbar-new-session="1"]')
      if ((await newSessionBtn.count()) > 0 && (await newSessionBtn.first().isVisible())) {
        const newSessionHit = await inspectControlHit(session, '[data-omnimux-topbar-new-session="1"]')
        expect(newSessionHit.draggable).toBe(false)
        expect(newSessionHit.hitTarget).toBe(true)
      }

      // Restore expanded sidebar
      await toggleBtn.click()
      await session.page.waitForFunction(
        prev => document.documentElement.hasAttribute('data-omnimux-left-collapsed') === prev,
        collapsedBefore,
        { timeout: 10_000 },
      )

      // Pick two visible local-safe fullscreen business tabs in the nav rail
      const availableBusinessIds = await session.page.evaluate(() => {
        const preferred = ['projects', 'assets', 'inspiration']
        return preferred.filter(id => {
          const el = document.querySelector(`[data-omnimux-rail-item="${id}"]`)
          if (!el) return false
          const rect = el.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        })
      })
      expect(availableBusinessIds.length).toBeGreaterThanOrEqual(2)

      for (const railId of availableBusinessIds.slice(0, 2)) {
        const itemBtn = session.page.locator(`[data-omnimux-rail-item="${railId}"]`)
        await itemBtn.click()

        await session.page.waitForFunction(
          () => document.documentElement.getAttribute('data-omnimux-nav-view') === 'business',
          undefined,
          { timeout: 15_000 },
        )

        const geometryHandle = await session.page.waitForFunction(
          () => {
            const rail = document.getElementById('omnimux-nav-rail')
            if (!rail) return null
            const railRect = rail.getBoundingClientRect()

            const overlay = document.querySelector('[data-slot="shell.overlay"]')
            const overlayStages = overlay
              ? Array.from(overlay.children).filter(el => {
                  const style = getComputedStyle(el)
                  const rect = el.getBoundingClientRect()
                  return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 10 && rect.height > 10
                })
              : []

            const rightFullscreen = document.querySelector('[data-sidebar-right-panel="fullscreen"]')
            const activePane = overlayStages[0] ?? rightFullscreen
            if (!activePane) return null
            const stageRect = activePane.getBoundingClientRect()
            if (
              stageRect.left > railRect.right + 8 ||
              stageRect.width < window.innerWidth - railRect.right - 24 ||
              stageRect.height < window.innerHeight - 80
            ) {
              return null
            }

            return {
              viewportWidth: window.innerWidth,
              viewportHeight: window.innerHeight,
              railRect: { left: railRect.left, right: railRect.right, width: railRect.width, height: railRect.height },
              stageRect: {
                left: stageRect.left,
                top: stageRect.top,
                right: stageRect.right,
                bottom: stageRect.bottom,
                width: stageRect.width,
                height: stageRect.height,
              },
              navView: document.documentElement.getAttribute('data-omnimux-nav-view'),
              productStage: document.documentElement.getAttribute('data-dsh-product-stage'),
              rightFullscreen: document.documentElement.getAttribute('data-omnimux-rightbar-fullscreen'),
            }
          },
          undefined,
          { timeout: 10_000 },
        )

        const geometry = await geometryHandle.jsonValue()
        expect(geometry).not.toBeNull()
        expect(geometry?.navView).toBe('business')
        expect(geometry?.stageRect).not.toBeNull()
        expect(geometry!.stageRect!.left).toBeLessThanOrEqual(geometry!.railRect.right + 8)
        expect(geometry!.stageRect!.left).toBeGreaterThanOrEqual(geometry!.railRect.right - 2)
        expect(geometry!.stageRect!.width).toBeGreaterThanOrEqual(geometry!.viewportWidth - geometry!.railRect.right - 24)
        expect(geometry!.stageRect!.height).toBeGreaterThanOrEqual(geometry!.viewportHeight - 80)

        const homeItemHitInBusiness = await inspectControlHit(session, '[data-omnimux-rail-item="home"]')
        expect(homeItemHitInBusiness.draggable).toBe(false)
        expect(homeItemHitInBusiness.hitTarget).toBe(true)

        // Single click back to Home
        await session.page.locator('[data-omnimux-rail-item="home"]').click()
        await session.page.waitForFunction(
          () => document.documentElement.getAttribute('data-omnimux-nav-view') === 'home',
          undefined,
          { timeout: 10_000 },
        )
      }

      // Open Settings via nav rail anchored menu and assert modal sits cleanly above rail/overlay
      const settingsBtn = session.page.locator('[data-omnimux-rail-item="settings"]')
      await settingsBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await settingsBtn.click()

      const settingsMenuItem = session.page
        .locator('[role="menu"] [role="menuitem"]')
        .filter({ hasText: /^(?:设置|Settings)/u })
        .first()
      await settingsMenuItem.waitFor({ state: 'visible', timeout: 10_000 })
      await settingsMenuItem.click()

      const settingsDialog = session.page.locator('[role="dialog"], [data-slot="dialog-content"]').first()
      await settingsDialog.waitFor({ state: 'visible', timeout: 15_000 })

      const dialogCenterCheck = await session.page.evaluate(() => {
        const dialog =
          document.querySelector('[role="dialog"]') ?? document.querySelector('[data-slot="dialog-content"]')
        if (!dialog) return null
        const rect = dialog.getBoundingClientRect()
        const cx = rect.left + rect.width / 2
        const cy = rect.top + rect.height / 2
        const topEl = document.elementFromPoint(cx, cy)
        return {
          width: rect.width,
          height: rect.height,
          hitInsideDialog: Boolean(topEl && (dialog === topEl || dialog.contains(topEl))),
          topTag: topEl?.tagName ?? null,
        }
      })
      expect(dialogCenterCheck).not.toBeNull()
      expect(dialogCenterCheck!.width).toBeGreaterThan(200)
      expect(dialogCenterCheck!.height).toBeGreaterThan(150)
      expect(dialogCenterCheck!.hitInsideDialog).toBe(true)

      await session.page.keyboard.press('Escape')
      await settingsDialog.waitFor({ state: 'hidden', timeout: 10_000 })

      await verifyComputerUseSettings(session)

      expect(gateway.getUnexpectedRequests()).toEqual([])
      failed = false
      sessions.pop()
      await session.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session.captureFailureArtifacts('03-nav-rail')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }
  })
})
