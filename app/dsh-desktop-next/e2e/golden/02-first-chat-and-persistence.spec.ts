import { afterEach, describe, expect, it } from 'vitest'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession, type GoldenSandbox } from '../support/electron-harness.ts'
import {
  installOnboardingLeakSampler,
  installTranscriptSampler,
  readOnboardingLeakReport,
  readTranscriptSampler,
  resetOnboardingLeakSampler,
} from '../support/runtime-oracle.ts'
import { firstChatPrompt, firstChatRule } from '../support/first-chat.ts'
import { ensureWorkspaceComposer } from '../support/choose-workspace.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

describe('02 First BYOK streaming chat and persistence across restart (Golden E2E)', () => {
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

  it('configures BYOK OpenAI-compatible gateway, streams SSE incrementally without bounce, and persists chat history across restart', async () => {
    const gateway = await ScriptedGateway.start()
    gateways.push(gateway)

    const fullExpectedReply = firstChatRule.chunks.join('')
    gateway.addChatRule(firstChatRule)

    const sandbox = createGoldenSandbox('byok-first-chat')
    sandboxes.push(sandbox)

    const allowedColdStart401 = [/status of 401 \(Unauthorized\).*dsh-app:\/\/app\/omnimux\/inspiration\b/u]
    const allowedColdStart401Http = [/^401 dsh-app:\/\/app\/omnimux\/inspiration\b/u]

    const session1 = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: allowedColdStart401,
        allowHttpClientErrorPatterns: allowedColdStart401Http,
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

      const keyAltBtn = session1.page.locator('.omnimux-native-runtime-alternatives button', {
        hasText: /(?:自己的\s*Key|API\s*Key|Own\s*Key)/iu,
      })
      await keyAltBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await keyAltBtn.click()

      const keyPanel = session1.page.locator('[data-omnimux-key-draft]')
      await keyPanel.waitFor({ state: 'visible', timeout: 10_000 })

      await keyPanel.locator('button.omx-key-chip[data-provider="openai"]').click()
      await keyPanel.locator('#omnimux-key-api-key').fill(gateway.apiKey)
      await keyPanel.locator('#omnimux-key-base-url').fill(`${gateway.baseUrl}/v1`)

      const continueBtn = keyPanel.locator('.omx-key-actions button.dshUk-Button-primary')
      await continueBtn.waitFor({ state: 'visible', timeout: 10_000 })
      await session1.page.waitForFunction(
        () => {
          const btn = document.querySelector('[data-omnimux-key-draft] .omx-key-actions button.dshUk-Button-primary')
          return btn instanceof HTMLButtonElement && !btn.disabled
        },
        undefined,
        { timeout: 10_000 },
      )
      const byokPutPromise = session1.page.waitForResponse(
        res => res.url().includes('/omnimux/byok/config') && res.request().method() === 'PUT',
        { timeout: 25_000 },
      )
      const runtimeModePromise = session1.page.waitForResponse(
        res => res.url().includes('/omnimux/runtime/mode') && res.request().method() === 'PUT',
        { timeout: 25_000 },
      )
      await continueBtn.click()
      const [byokPutRes, runtimeModeRes] = await Promise.all([byokPutPromise, runtimeModePromise])
      expect(byokPutRes.status()).toBe(200)
      expect(runtimeModeRes.status()).toBe(200)

      await session1.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 25_000 })
      await nativeSetup.waitFor({ state: 'hidden', timeout: 10_000 })
      await installOnboardingLeakSampler(session1.page)
      await resetOnboardingLeakSampler(session1.page)

      await ensureWorkspaceComposer(session1.page)
      const composerEditor = session1.page.locator('[data-composer-card] [contenteditable="true"]').first()
      await composerEditor.waitFor({ state: 'visible', timeout: 25_000 })
      await composerEditor.click()
      await composerEditor.type(firstChatPrompt, { delay: 5 })

      const assistantSelector = '[data-chat-group-part="response"]'
      await installTranscriptSampler(session1.page, assistantSelector)

      const sendButton = session1.page.locator('[data-composer-card] button[aria-label*="发送"], [data-composer-card] button[aria-label*="Send"]').first()
      if ((await sendButton.count()) > 0 && (await sendButton.isEnabled())) {
        await sendButton.click()
      } else {
        await session1.page.keyboard.press('Enter')
      }

      const recordedChat = await gateway.waitForChatRequest(firstChatRule.match, 20_000)
      expect(recordedChat.stream).toBe(true)

      await session1.page.waitForFunction(
        chunk => {
          const bubbles = Array.from(document.querySelectorAll('[data-chat-group-part="response"]'))
          return bubbles.some(el => (el.textContent ?? '').includes(chunk))
        },
        'Alpha-chunk-1',
        { timeout: 20_000 },
      )

      const partialCheck = await session1.page.evaluate(() => {
        const text = Array.from(document.querySelectorAll('[data-chat-group-part="response"]'))
          .map(el => el.textContent ?? '')
          .join('\n')
        return {
          hasFirstChunk: text.includes('Alpha-chunk-1'),
          hasDoneMarker: text.includes('E2E_GOLDEN_REPLY_DONE'),
        }
      })
      expect(partialCheck.hasFirstChunk).toBe(true)
      expect(partialCheck.hasDoneMarker).toBe(false)

      await gateway.waitForChatHold(firstChatRule.holdKey, 20_000)
      expect(gateway.releaseChatHold(firstChatRule.holdKey)).toBe(true)

      await session1.page.waitForFunction(
        expected => {
          const bubbles = Array.from(document.querySelectorAll('[data-chat-group-part="response"]'))
          return bubbles.some(el => (el.textContent ?? '').includes(expected))
        },
        fullExpectedReply,
        { timeout: 20_000 },
      )

      const transcriptReport = await readTranscriptSampler(session1.page)
      expect(transcriptReport.distinctNonEmptyLengths.length).toBeGreaterThanOrEqual(2)
      expect(transcriptReport.droppedToZeroAfterContent).toBe(false)
      expect(transcriptReport.finalLength).toBe(transcriptReport.maxLength)

      const duplicateCount = await session1.page.evaluate(expected => {
        return Array.from(document.querySelectorAll('[data-chat-group-part="response"]')).filter(el =>
          (el.textContent ?? '').includes(expected),
        ).length
      }, fullExpectedReply)
      expect(duplicateCount).toBe(1)

      const leakReport = await readOnboardingLeakReport(session1.page)
      expect(leakReport.visibleSampleCount).toBe(0)
      expect(gateway.getUnexpectedRequests()).toEqual([])

      // Wait briefly so persisted conversation state flushes cleanly before closing.
      await session1.page.waitForTimeout(300)

      failed = false
      sessions.pop()
      await session1.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session1.captureFailureArtifacts('02-first-chat-session1')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }

    gateway.clearLogs()
    const session2 = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: {
        allowConsolePatterns: allowedColdStart401,
        allowHttpClientErrorPatterns: allowedColdStart401Http,
      },
    })
    sessions.push(session2)
    failed = true
    try {
      await session2.dismissPreviewNoticeIfPresent()
      await session2.page.locator('#omnimux-nav-rail[data-omnimux-nav-rail="1"]').waitFor({ state: 'visible', timeout: 30_000 })

      await installOnboardingLeakSampler(session2.page)
      await session2.page.waitForTimeout(400)
      const leakAfterRestart = await readOnboardingLeakReport(session2.page)
      expect(leakAfterRestart.visibleSampleCount).toBe(0)

      const restoredReply = session2.page.locator('[data-chat-group-part="response"]').filter({ hasText: fullExpectedReply })
      if (!await restoredReply.first().isVisible()) {
        // Better Sidebar exposes sessions as tree items. The stock sidebar uses links or buttons.
        const sessionCandidate = session2.page
          .locator('[role="treeitem"][data-row-key^="session:"], [data-slot="sidebar"] a, [data-slot="sidebar"] button, nav a, nav button')
          .filter({ hasText: /(?:Golden E2E Session|E2E_GOLDEN_PROMPT_02|Hello from golden test)/iu })
          .first()
        await sessionCandidate.waitFor({ state: 'visible', timeout: 15_000 })
        await sessionCandidate.click()
      }

      const restoredPrompt = session2.page.locator('[data-chat-flow-kind="user"]').filter({ hasText: firstChatPrompt })
      await Promise.all([
        restoredPrompt.first().waitFor({ state: 'visible', timeout: 20_000 }),
        restoredReply.first().waitFor({ state: 'visible', timeout: 20_000 }),
      ])

      expect(gateway.getChatRequests()).toHaveLength(0)
      expect(gateway.getUnexpectedRequests()).toEqual([])

      failed = false
      sessions.pop()
      await session2.close()
    } catch (error) {
      if (failed) {
        const artifactDir = await session2.captureFailureArtifacts('02-first-chat-restart')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }
  })
})
