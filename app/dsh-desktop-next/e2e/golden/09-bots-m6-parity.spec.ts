import { afterEach, describe, expect, it } from 'vitest'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  type BotsFlowSession,
} from '../support/bots-m1-flow.ts'
import { installM4GatewayFallbacks } from '../support/bots-m4-flow.ts'
import {
  installSandboxFakeClis,
  runBotsM6ParityFlow,
  setupBotsM6TeamForGolden,
} from '../support/bots-m6-flow.ts'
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
  fakeEnv: Record<string, string>,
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
      await rawSession.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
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
      env: fakeEnv,
    })
    const wrappedNext = wrapGoldenSession(nextRaw, gateway, activeSessions, fakeEnv, onCurrentSession)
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

describe('09 Bots M6 parity (Golden E2E)', () => {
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

  it('verifies AC-10 (Local CLI detection, TeamSettings & plugins.detail.section, Isolated Profile + Custom ACP CRUD, engine rollover, hidden effort, disabled preset, private disclosure, loopback MCP + omnimux_bot_approve_cli_action, restart persistence, dual themes & 390px)', async () => {
    const gateway = await ScriptedGateway.start()
    gateways.push(gateway)
    installM4GatewayFallbacks(gateway)

    const sandbox = createGoldenSandbox('bots-m6-parity')
    sandboxes.push(sandbox)
    const fakeClis = installSandboxFakeClis(sandbox)

    const initialRaw = await launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
      env: fakeClis.env,
    })
    let currentSession!: BotsFlowSession
    const initialWrapped = wrapGoldenSession(initialRaw, gateway, activeSessions, fakeClis.env, s => {
      currentSession = s
    })
    let failed = true
    try {
      const setup = await setupBotsM6TeamForGolden(initialWrapped, gateway)
      currentSession = setup.session

      const outcome = await runBotsM6ParityFlow(currentSession, gateway, {
        fakeAcpBin: fakeClis.fakeAcpBin,
      })
      currentSession = outcome.finalSession

      expect(outcome.localClaudeBotId).toMatch(/^bot-/u)
      expect(outcome.privateCodexBotId).toMatch(/^bot-/u)
      expect(outcome.profileRoute).toBe('local-codex-cli@m6work')
      expect(outcome.customRoute).toMatch(/^local-acp-/u)
      expect(gateway.getUnexpectedRequests()).toEqual([])

      await currentSession.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
      failed = false
    } catch (error) {
      if (failed) {
        const artifactDir = await currentSession.captureFailureArtifacts('09-bots-m6-parity')
        throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifactDir}`, { cause: error })
      }
      throw error
    }
  }, 360_000)
})
