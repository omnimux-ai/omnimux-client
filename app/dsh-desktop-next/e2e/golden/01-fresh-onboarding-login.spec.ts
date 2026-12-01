import { afterEach, describe, expect, it } from 'vitest'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession, type GoldenSandbox } from '../support/electron-harness.ts'
import {
  installOnboardingLeakSampler,
  readOnboardingLeakReport,
  resetOnboardingLeakSampler,
} from '../support/runtime-oracle.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

describe('01 Fresh onboarding and device-code login (Golden E2E)', () => {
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

  it('completes fresh device-code onboarding without popping system browser and persists across restart', async () => {
    const gateway = await ScriptedGateway.start({ pollIntervalSeconds: 1 })
    gateways.push(gateway)
    gateway.setNextDeviceFlow({ outcome: 'pending' })

    const sandbox = createGoldenSandbox('onboarding-login')
    sandboxes.push(sandbox)

    const session1 = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    sessions.push(session1)
    let failed = true
    try {
      await session1.dismissPreviewNoticeIfPresent()
      const bundles = await session1.assertAllProductBundlesPresent()
      expect(bundles).toContain('omnimux')

      const nativeSetup = session1.page.locator('[data-omnimux-native-runtime]')
      await nativeSetup.waitFor({ state: 'visible', timeout: 30_000 })

      const signInButton = session1.page.locator('button.omnimux-native-runtime-signin')
      await signInButton.waitFor({ state: 'visible', timeout: 10_000 })
      await signInButton.click()

      const loginDialog = session1.page.locator('.omnimux-onboarding-login-dialog')
      await loginDialog.waitFor({ state: 'visible', timeout: 15_000 })

      const primaryDialogBtn = loginDialog.locator('.omnimux-onboarding-login-actions button.dshUk-Button-primary')
      await primaryDialogBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await primaryDialogBtn.click()

      const deviceSession = await gateway.waitForDeviceCode(15_000)
      await loginDialog.locator('code.omx-device-code').waitFor({ state: 'visible', timeout: 10_000 })
      const displayedCode = (await loginDialog.locator('code.omx-device-code').textContent())?.trim()
      expect(displayedCode).toBe(deviceSession.userCode)

      const openedUrl = await session1.waitForOpenedExternalUrl(
        url => url.startsWith(gateway.baseUrl) && url.includes(deviceSession.userCode),
        10_000,
      )
      expect(openedUrl).toContain(deviceSession.userCode)

      await gateway.waitForDeviceTokenPoll(1, 10_000)
      expect(await loginDialog.isVisible()).toBe(true)

      gateway.authorizeLatestDeviceCode()

      const navRail = session1.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]')
      await navRail.waitFor({ state: 'visible', timeout: 25_000 })
      await nativeSetup.waitFor({ state: 'hidden', timeout: 10_000 })

      await installOnboardingLeakSampler(session1.page)
      await resetOnboardingLeakSampler(session1.page)
      await session1.page.waitForTimeout(300)
      const leakReportBeforeRestart = await readOnboardingLeakReport(session1.page)
      expect(leakReportBeforeRestart.visibleSampleCount).toBe(0)

      expect(gateway.getUnexpectedRequests()).toEqual([])
      expect(gateway.getRequests().some(r => r.pathname === '/api/user/device/code')).toBe(true)
      expect(gateway.getRequests().some(r => r.pathname === '/api/user/device/token')).toBe(true)
      expect(gateway.getRequests().some(r => r.pathname === '/api/user/self')).toBe(true)

      failed = false
      sessions.pop()
      await session1.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session1.captureFailureArtifacts('01-onboarding-first-launch')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }

    gateway.clearLogs()
    const session2 = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    sessions.push(session2)
    failed = true
    try {
      await session2.dismissPreviewNoticeIfPresent()
      const navRail2 = session2.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]')
      await navRail2.waitFor({ state: 'visible', timeout: 30_000 })

      await installOnboardingLeakSampler(session2.page)
      await session2.page.waitForTimeout(600)
      const leakReportAfterRestart = await readOnboardingLeakReport(session2.page)
      expect(leakReportAfterRestart.visibleSampleCount).toBe(0)
      expect(await session2.getOpenedExternalUrls()).toEqual([])
      expect(gateway.getUnexpectedRequests()).toEqual([])

      failed = false
      sessions.pop()
      await session2.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session2.captureFailureArtifacts('01-onboarding-restart')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }
  })

  it('recovers cleanly from denied device authorization and allows retrying to completion', async () => {
    const gateway = await ScriptedGateway.start({ pollIntervalSeconds: 1 })
    gateways.push(gateway)
    gateway.setNextDeviceFlow({ outcome: 'denied' })

    const sandbox = createGoldenSandbox('onboarding-retry')
    sandboxes.push(sandbox)

    const session = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: [
          /status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u,
          /status of 403 \(Forbidden\).*dsh-app:\/\/app\/omnimux\/auth\/poll\b/u,
        ],
        allowHttpClientErrorPatterns: [
          /^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u,
          /^403 dsh-app:\/\/app\/omnimux\/auth\/poll\b/u,
        ],
      },
    })
    sessions.push(session)
    let failed = true
    try {
      await session.dismissPreviewNoticeIfPresent()
      await session.page.locator('button.omnimux-native-runtime-signin').waitFor({ state: 'visible', timeout: 30_000 })
      await session.page.locator('button.omnimux-native-runtime-signin').click()

      const loginDialog = session.page.locator('.omnimux-onboarding-login-dialog')
      await loginDialog.waitFor({ state: 'visible', timeout: 15_000 })

      const primaryBtn = loginDialog.locator('.omnimux-onboarding-login-actions button.dshUk-Button-primary')
      await primaryBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await primaryBtn.click()

      const firstDevice = await gateway.waitForDeviceCode(10_000)
      await gateway.waitForDeviceTokenPoll(1, 10_000)
      await loginDialog.locator('[role="alert"]').waitFor({ state: 'visible', timeout: 10_000 })

      gateway.setNextDeviceFlow({ outcome: 'pending' })
      await session.clearOpenedExternalUrls()

      await primaryBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await primaryBtn.click()

      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        const latest = gateway.getLatestDeviceSession()
        if (latest && latest.deviceCode !== firstDevice.deviceCode) break
        await session.page.waitForTimeout(50)
      }
      const secondDevice = gateway.getLatestDeviceSession()
      expect(secondDevice).toBeDefined()
      expect(secondDevice?.deviceCode).not.toBe(firstDevice.deviceCode)

      const secondUrl = await session.waitForOpenedExternalUrl(
        url => url.startsWith(gateway.baseUrl) && url.includes(secondDevice!.userCode),
        10_000,
      )
      expect(secondUrl).toContain(secondDevice!.userCode)

      await loginDialog.locator('code.omx-device-code').waitFor({ state: 'visible', timeout: 10_000 })
      gateway.authorizeLatestDeviceCode()

      await session.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 25_000 })
      expect(gateway.getUnexpectedRequests()).toEqual([])

      failed = false
      sessions.pop()
      await session.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session.captureFailureArtifacts('01-onboarding-retry')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }
  })

  it('allows skipping account setup for current session and cleanly prompts again if unconfigured on restart', async () => {
    const gateway = await ScriptedGateway.start({ pollIntervalSeconds: 1 })
    gateways.push(gateway)

    const sandbox = createGoldenSandbox('onboarding-skip')
    sandboxes.push(sandbox)

    const session1 = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    sessions.push(session1)
    let failed = true
    try {
      await session1.dismissPreviewNoticeIfPresent()
      const nativeSetup = session1.page.locator('[data-omnimux-native-runtime]')
      await nativeSetup.waitFor({ state: 'visible', timeout: 30_000 })

      const skipBtn = session1.page.getByRole('button', { name: /^(?:跳过|Skip)$/u })
      await skipBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await skipBtn.click()

      await session1.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 25_000 })
      await nativeSetup.waitFor({ state: 'hidden', timeout: 10_000 })
      expect(await session1.getOpenedExternalUrls()).toEqual([])

      failed = false
      sessions.pop()
      await session1.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session1.captureFailureArtifacts('01-onboarding-skip')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }

    const session2 = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u],
        allowHttpClientErrorPatterns: [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u],
      },
    })
    sessions.push(session2)
    failed = true
    try {
      await session2.dismissPreviewNoticeIfPresent()
      const nativeSetup2 = session2.page.locator('[data-omnimux-native-runtime]')
      await nativeSetup2.waitFor({ state: 'visible', timeout: 30_000 })

      failed = false
      sessions.pop()
      await session2.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session2.captureFailureArtifacts('01-onboarding-skip-restart')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }
  })
})
