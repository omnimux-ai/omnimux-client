import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ROUTE_PREFIX } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createHttpHandler } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { createAccountsStore } from '../accounts/store.js'
import { createConfigStore } from './config-store.js'
import { buildRedactedDiagnostics, sanitizeDiagnosticText } from './diagnostics.js'
import { createProgressHub } from './progress-hub.js'
import { createRiskController } from '../risk/controller.js'

describe('Wave 3 Redacted Diagnostics', () => {
  it('scrubs tokens, cookies, passwords, proxy URLs, and local filesystem paths from error strings and JSON', async () => {
    const sampleUserPath = ['', 'Users', 'demo-op', 'Library', 'cfg.json'].join('/')
    const sampleHomePath = ['', 'home', 'worker', '.config', 'token.txt'].join('/')
    const sampleFileUri = `file://${sampleUserPath}`
    const sampleProxyUrl = 'socks5://admin:super_secret_pw@10.20.30.40:1080'
    const sampleAuth = ['Bearer', 'eyJ_fake_jwt_token_987654'].join(' ')
    const sampleCookie = ['sessionid', 'abc12345secretcookie'].join('=')

    const scrubbed = sanitizeDiagnosticText(
      `spawn ${sampleUserPath} (${sampleFileUri}) fallback ${sampleHomePath} via ${sampleProxyUrl} ${sampleAuth} ${sampleCookie}`,
    )
    assert.equal(scrubbed.includes('demo-op'), false)
    assert.equal(scrubbed.includes('worker'), false)
    assert.equal(scrubbed.includes('super_secret_pw'), false)
    assert.equal(scrubbed.includes('eyJ_fake_jwt_token_987654'), false)
    assert.equal(scrubbed.includes('abc12345secretcookie'), false)
    assert.ok(scrubbed.includes('<local-path>'))

    const diag = buildRedactedDiagnostics({
      overview: {
        sidecar: { running: false, state: 'error', lastError: `exec failed at ${sampleUserPath} (${sampleAuth})` },
        agent: { installed: true, path: sampleUserPath, problem: `chmod failed ${sampleHomePath}` },
        core: { installed: true, path: `${sampleUserPath}.bin` },
        mcp: { state: 'ready', liveToolsCount: 19, expectedToolsCount: 19 },
        config: {
          agentPath: sampleUserPath,
          publishUploadTimeoutSeconds: 900,
          residentSessions: true,
        },
        team: { configuredServerUrl: 'https://team.private.internal/api', connected: true },
        residentSessions: { count: 2 },
      },
      riskOverview: { activePreset: 'balanced', summary: { active: 1 }, activeBreakers: [] },
      accounts: [{ id: 'a1', platform: 'douyin', loginState: 'logged_in', agent_usable: true }],
      profilesCount: 3,
      proxiesCount: 1,
      progressStats: { totalTasks: 1, activeTasks: 1, subscriberCount: 1 },
    })

    const jsonStr = JSON.stringify(diag)
    assert.equal(jsonStr.includes('demo-op'), false)
    assert.equal(jsonStr.includes('eyJ_fake_jwt_token_987654'), false)
    assert.equal(jsonStr.includes('team.private.internal'), false)
    assert.equal(diag.config.publishUploadTimeoutSeconds, 900)
    assert.equal(diag.config.hasCustomAgentPath, true)
    assert.equal(diag.counts.accountsTotal, 1)
    assert.equal(diag.counts.agentUsableAccounts, 1)
  })

  it('serves redacted diagnostics identically on GET /runtime/diagnostics and social_runtime_manage action=diagnostics', async () => {
    const root = mkdtempSync(join(tmpdir(), 'omx-w3-diag-'))
    try {
      const paths = resolveSocialPaths({ dshHome: root })
      const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
      const configStore = createConfigStore({ configFile: paths.configFile })
      const riskController = createRiskController({ paths })
      const progressHub = createProgressHub()
      await configStore.update({ publishUploadTimeoutSeconds: 1200 })
      await accountsStore.create({ platform: 'tiktok', handle: '@diag_tt', profileId: 'p1', loginState: 'logged_in' })

      const fakeDriver = {
        getRuntimeStatus: async () => ({
          sidecar: { running: true, state: 'running', version: '0.5.5', lastError: `prev err ${root}` },
          agent: { installed: true, source: 'managed' },
          core: { installed: true, source: 'managed' },
          mcp: { state: 'ready', liveToolsCount: 19, expectedToolsCount: 19 },
        }),
        listProfiles: async () => ({ profiles: [{ id: 'p1' }] }),
        listProxies: async () => ({ proxies: [{ id: 'px1', host: '1.2.3.4', password: 'pw_secret_value' }] }),
      }

      const dispatcher = createSocialDispatcher({
        driver: fakeDriver,
        accountsStore,
        loginFlow: {},
        teamClient: { getStatus: async () => ({ connected: false }) },
        configStore,
        riskController,
        progressHub,
      })
      const http = createHttpHandler(dispatcher)

      const httpRes = await http.dispatch({ method: 'GET', url: `${ROUTE_PREFIX}/runtime/diagnostics` })
      const toolRes = await dispatcher.manageRuntime({ action: 'diagnostics' }, { caller: 'agent' })

      assert.equal(httpRes.status, 200)
      assert.equal(toolRes.ok, true)
      assert.equal(httpRes.body.diagnostics.config.publishUploadTimeoutSeconds, 1200)
      assert.equal(toolRes.diagnostics.config.publishUploadTimeoutSeconds, 1200)
      assert.equal(toolRes.diagnostics.counts.profilesTotal, 1)
      assert.equal(toolRes.diagnostics.counts.proxiesTotal, 1)
      assert.equal(JSON.stringify(toolRes).includes('pw_secret_value'), false)
      progressHub.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
