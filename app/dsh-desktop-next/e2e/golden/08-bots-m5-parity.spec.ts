import { afterEach, describe, expect, it } from 'vitest'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  type BotsFlowSession,
} from '../support/bots-m1-flow.ts'
import { installM4GatewayFallbacks } from '../support/bots-m4-flow.ts'
import { runBotsM5ParityFlow, setupBotsM5TeamForGolden } from '../support/bots-m5-flow.ts'
import {
  createGoldenSandbox,
  launchGoldenElectron,
  type GoldenElectronSession,
  type GoldenSandbox,
} from '../support/electron-harness.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

function wrapGoldenSession(
  rawSession: GoldenElectronSession,
  gateway: ScriptedGateway,
  activeSessions: Set<GoldenElectronSession>,
  onCurrentSession?: (session: BotsFlowSession) => void,
): BotsFlowSession {
  activeSessions.add(rawSession)

  const relaunch = async (
    mode: 'close' | 'sigkill',
    options?: {
      clearGatewayLogs?: boolean
      beforeRelaunch?: (sandbox: GoldenSandbox) => Promise<void> | void
    },
  ): Promise<BotsFlowSession> => {
    activeSessions.delete(rawSession)
    if (mode === 'sigkill') {
      await rawSession.killSigkill()
    } else {
      await rawSession.close()
    }
    if (options?.beforeRelaunch) {
      await options.beforeRelaunch(rawSession.sandbox)
    }
    if (options?.clearGatewayLogs) {
      gateway.clearLogs()
    }
    const nextRaw = await launchGoldenElectron(rawSession.sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
    })
    const wrappedNext = wrapGoldenSession(nextRaw, gateway, activeSessions, onCurrentSession)
    onCurrentSession?.(wrappedNext)
    return wrappedNext
  }

  const wrapped: BotsFlowSession = {
    sandbox: rawSession.sandbox,
    page: rawSession.page,
    oracle: rawSession.oracle,
    mainPid: rawSession.mainPid,
    dismissPreviewNoticeIfPresent: rawSession.dismissPreviewNoticeIfPresent,
    captureFailureArtifacts: rawSession.captureFailureArtifacts,
    restart: options => relaunch('close', options),
    killAndRelaunch: options => relaunch('sigkill', options),
    close: async closeOptions => {
      activeSessions.delete(rawSession)
      await rawSession.close(closeOptions)
    },
  }
  onCurrentSession?.(wrapped)
  return wrapped
}

describe('08 Bots M5 parity (Golden E2E)', () => {
  const sandboxes: GoldenSandbox[] = []
  const gateways: ScriptedGateway[] = []
  const activeSessions = new Set<GoldenElectronSession>()

  afterEach(async () => {
    for (const s of [...activeSessions]) {
      activeSessions.delete(s)
      try {
        await s.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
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

  it('verifies AC-9 (AC-9a Privacy: HTTP-only private Bot, role/group/extraDirs/shared-dir blockers, AI 27-tool guard, 9 cross-boundary & Projects/FTS blocks, non-never policy + TOCTOU foreground/drift/hidden approvals, live toggle rotation, SIGKILL privateArchives & TeamSettingsDialog double-confirmed release, dual themes & 390px)', async () => {
    const gateway = await ScriptedGateway.start()
    gateways.push(gateway)
    installM4GatewayFallbacks(gateway)

    const sandbox = createGoldenSandbox('bots-m5-parity')
    sandboxes.push(sandbox)

    const initialRaw = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
    })
    let currentSession!: BotsFlowSession
    const initialWrapped = wrapGoldenSession(initialRaw, gateway, activeSessions, s => {
      currentSession = s
    })
    let failed = true
    try {
      const setup = await setupBotsM5TeamForGolden(initialWrapped, gateway)
      currentSession = setup.session

      const outcome = await runBotsM5ParityFlow(currentSession, gateway)
      currentSession = outcome.finalSession

      expect(outcome.mainBotId).toMatch(/^bot-/u)
      expect(outcome.privateBotId).toMatch(/^bot-/u)
      expect(outcome.toggleBotId).toMatch(/^bot-/u)
      expect(outcome.companionBotId).toMatch(/^bot-/u)
      expect(gateway.getUnexpectedRequests()).toEqual([])

      await currentSession.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
      failed = false
    } catch (error) {
      if (failed) {
        const artifactDir = await currentSession.captureFailureArtifacts('08-bots-m5-parity')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }
  }, 360_000)
})
