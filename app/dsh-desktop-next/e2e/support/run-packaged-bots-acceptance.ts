import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { Page } from 'playwright'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  runBotsM1ParityFlow,
  type BotsFlowSession,
  type StepEvidenceRecorder,
} from './bots-m1-flow.ts'
import { runBotsM2ParityFlow } from './bots-m2-flow.ts'
import { runBotsM3ParityFlow } from './bots-m3-flow.ts'
import { installM4GatewayFallbacks, runBotsM4ParityFlow } from './bots-m4-flow.ts'
import { runBotsM5ParityFlow } from './bots-m5-flow.ts'
import { createGoldenSandbox, type GoldenSandbox } from './electron-harness.ts'
import { launchPackagedMacApp, resolvePackagedAppBundle, type PackagedMacSession } from './packaged-mac-harness.ts'
import { ScriptedGateway } from './scripted-gateway.ts'

interface RecordedStep {
  readonly id: string
  readonly action: string
  readonly result: string
  readonly subject?: string
  readonly artifact: {
    readonly path: string
    readonly sha256: string
  }
}

const M1_CASE_ORDER = ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5'] as const
const M2_CASE_ORDER = ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5', 'AC-6'] as const
const M3_CASE_ORDER = ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5', 'AC-6', 'AC-7'] as const
const M4_CASE_ORDER = ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5', 'AC-6', 'AC-7', 'AC-8'] as const
const M5_CASE_ORDER = ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5', 'AC-6', 'AC-7', 'AC-8', 'AC-9'] as const

function sha256File(filePath: string): string {
  const bytes = readFileSync(filePath)
  return createHash('sha256').update(bytes).digest('hex')
}

function sanitizeSegment(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_.-]+/gu, '_').replace(/^_+|_+$/gu, '') || 'step'
}

function wrapPackagedSession(
  rawSession: PackagedMacSession,
  appOrDmgPath: string,
  gateway: ScriptedGateway,
  activeSessions: Set<PackagedMacSession>,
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
    const nextRaw = await launchPackagedMacApp(rawSession.sandbox, {
      appOrDmgPath,
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
    })
    const wrappedNext = wrapPackagedSession(nextRaw, appOrDmgPath, gateway, activeSessions, onCurrentSession)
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

async function main(): Promise<void> {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
  const { values } = parseArgs({
    options: {
      app: { type: 'string' },
      'out-dir': { type: 'string' },
      issue: { type: 'string' },
      milestone: { type: 'string', default: 'm2' },
      payload: { type: 'string' },
    },
  })

  const milestone = values.milestone === 'm1'
    ? 'm1'
    : (values.milestone === 'm2'
      ? 'm2'
      : (values.milestone === 'm3'
        ? 'm3'
        : (values.milestone === 'm4'
          ? 'm4'
          : (values.milestone === 'm5'
            ? 'm5'
            : (() => {
              throw new Error(`Invalid milestone: ${String(values.milestone)} (expected m1, m2, m3, m4, or m5)`)
            })()))))
  const caseOrder = milestone === 'm1'
    ? M1_CASE_ORDER
    : (milestone === 'm2'
      ? M2_CASE_ORDER
      : (milestone === 'm3' ? M3_CASE_ORDER : (milestone === 'm4' ? M4_CASE_ORDER : M5_CASE_ORDER)))
  const defaultIssue = milestone === 'm1'
    ? '534'
    : (milestone === 'm2' ? '579' : (milestone === 'm3' ? '590' : (milestone === 'm4' ? '592' : '646')))
  const defaultOutRel = milestone === 'm1'
    ? '.workbuddy/evidence/bots-m1-desktop-ac'
    : (milestone === 'm2'
      ? '.workbuddy/evidence/bots-m2-desktop-ac'
      : (milestone === 'm3'
        ? '.workbuddy/evidence/bots-m3-desktop-ac'
        : (milestone === 'm4' ? '.workbuddy/evidence/bots-m4-desktop-ac' : '.workbuddy/evidence/bots-m5-desktop-ac')))

  const defaultAppPath = resolve(repoRoot, 'app/dsh-desktop-next/dist/mac-smoke/mac-arm64/OmniMux.app')
  const appOrDmgPath = resolve(values.app ?? defaultAppPath)
  const outDir = resolve(values['out-dir'] ?? join(repoRoot, defaultOutRel))
  const payloadDir = resolve(values.payload ?? join(repoRoot, 'app/dsh-desktop-next/.desktop-build/targets/arm64/payload'))
  const issue = Number.parseInt(values.issue ?? defaultIssue, 10)
  if (!Number.isSafeInteger(issue) || issue <= 0) {
    throw new Error(`Invalid issue number: ${String(values.issue)}`)
  }

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })

  // Capture sealed build metadata before launching.
  const mounted = resolvePackagedAppBundle(appOrDmgPath)
  let buildCommit = mounted.buildInfo.repo?.commit ?? ''
  const buildArtifacts: Array<{ path: string; sha256: string }> = []
  try {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(buildCommit)) {
      throw new Error(`Invalid repo.commit in build-info.json: ${JSON.stringify(mounted.buildInfo)}`)
    }
    if (mounted.buildInfo.repo?.dirty !== false) {
      throw new Error(`Packaged build-info.json reports dirty tree: ${JSON.stringify(mounted.buildInfo.repo)}`)
    }
    const buildInfoSrc = join(mounted.appPath, 'Contents', 'Resources', 'build-info.json')
    const buildInfoDest = join(outDir, 'build-info.json')
    copyFileSync(buildInfoSrc, buildInfoDest)
    buildArtifacts.push({ path: 'build-info.json', sha256: sha256File(buildInfoDest) })

    const runtimeManifestSrc = join(payloadDir, 'desktop-runtime.json')
    if (existsSync(runtimeManifestSrc)) {
      const runtimeManifestDest = join(outDir, 'desktop-runtime.json')
      copyFileSync(runtimeManifestSrc, runtimeManifestDest)
      buildArtifacts.push({ path: 'desktop-runtime.json', sha256: sha256File(runtimeManifestDest) })
    }
  } finally {
    mounted.dispose()
  }

  const verifyScript = resolve(repoRoot, 'app/scripts/verify-desktop-acceptance.mjs')
  const inputs = JSON.parse(
    execFileSync(process.execPath, [verifyScript, '--print-inputs', buildCommit], { encoding: 'utf8' }),
  ) as { commit: string; inputsSha256: string }
  const stepsByCase = new Map<string, RecordedStep[]>(caseOrder.map(id => [id, []]))

  const recorder: StepEvidenceRecorder = {
    async record(caseId: string, stepId: string, page: Page, action: string, result: string, subject?: string) {
      const list = stepsByCase.get(caseId)
      if (!list) {
        throw new Error(`Unexpected case ID: ${caseId}`)
      }
      const filename = `${sanitizeSegment(caseId)}_${sanitizeSegment(stepId)}.png`
      const absPath = join(outDir, filename)
      await page.screenshot({ path: absPath })
      if (realpathSync(absPath) !== absPath) {
        throw new Error(`Refusing symlinked evidence artifact: ${absPath}`)
      }
      list.push({
        id: stepId,
        action,
        result,
        ...(subject ? { subject } : {}),
        artifact: {
          path: filename,
          sha256: sha256File(absPath),
        },
      })
    },
  }

  const gateway = await ScriptedGateway.start()
  installM4GatewayFallbacks(gateway)
  const sandbox = createGoldenSandbox(`packaged-bots-${milestone}`)
  const activeSessions = new Set<PackagedMacSession>()
  let currentSession: BotsFlowSession | undefined

  try {
    const rawInitial = await launchPackagedMacApp(sandbox, {
      appOrDmgPath,
      gatewayBaseUrl: gateway.baseUrl,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
    })
    const wrappedInitial = wrapPackagedSession(rawInitial, appOrDmgPath, gateway, activeSessions, s => {
      currentSession = s
    })

    const m1Outcome = await runBotsM1ParityFlow(wrappedInitial, gateway, recorder)
    currentSession = m1Outcome.finalSession

    if (milestone === 'm2' || milestone === 'm3' || milestone === 'm4' || milestone === 'm5') {
      const m2Outcome = await runBotsM2ParityFlow(currentSession, gateway, { recorder })
      currentSession = m2Outcome.finalSession
    }
    if (milestone === 'm3' || milestone === 'm4' || milestone === 'm5') {
      const m3Outcome = await runBotsM3ParityFlow(currentSession, gateway, { recorder })
      currentSession = m3Outcome.finalSession
    }
    if (milestone === 'm4' || milestone === 'm5') {
      const m4Outcome = await runBotsM4ParityFlow(currentSession, gateway, { recorder })
      currentSession = m4Outcome.finalSession
    }
    if (milestone === 'm5') {
      const m5Outcome = await runBotsM5ParityFlow(currentSession, gateway, { recorder })
      currentSession = m5Outcome.finalSession
    }

    if (gateway.getUnexpectedRequests().length > 0) {
      throw new Error(`Unexpected ScriptedGateway requests: ${JSON.stringify(gateway.getUnexpectedRequests())}`)
    }

    await currentSession.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
    currentSession = undefined

    const requirements = {
      issue,
      cases: caseOrder.map(caseId => ({
        id: caseId,
        steps: (stepsByCase.get(caseId) ?? []).map(step => step.id),
      })),
    }
    const report = {
      issue,
      build: {
        commit: buildCommit,
        inputsSha256: inputs.inputsSha256,
        artifacts: buildArtifacts,
      },
      cases: caseOrder.map(caseId => ({
        id: caseId,
        verdict: 'pass' as const,
        steps: stepsByCase.get(caseId) ?? [],
      })),
    }

    const reqPath = join(outDir, 'requirements.json')
    const reportPath = join(outDir, 'report.json')
    writeFileSync(reqPath, `${JSON.stringify(requirements, null, 2)}\n`, 'utf8')
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

    console.log(JSON.stringify({
      ok: true,
      milestone,
      issue,
      outDir,
      requirementsPath: reqPath,
      reportPath,
      commit: buildCommit,
      inputsSha256: inputs.inputsSha256,
      caseSteps: Object.fromEntries(caseOrder.map(id => [id, (stepsByCase.get(id) ?? []).length])),
    }, null, 2))
  } catch (error) {
    if (currentSession) {
      try {
        const failDir = await currentSession.captureFailureArtifacts(`packaged-bots-${milestone}`)
        console.error(`Packaged acceptance failure artifacts: ${failDir}`)
      } catch {
        // Ignore failure artifact capture error.
      }
    }
    for (const s of [...activeSessions]) {
      activeSessions.delete(s)
      try {
        await s.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
      } catch {
        // Ignore cleanup error.
      }
    }
    throw error
  } finally {
    await gateway.close()
    await sandbox.cleanup()
  }
}

await main()
