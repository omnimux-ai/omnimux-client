import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ROUTE_PREFIX } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createHttpHandler, registerSocialRoutes } from '../http-routes.js'
import { resolveSocialPaths } from '../paths.js'
import { containsLeakedSecret } from '../redact.js'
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
    const sampleLocalhostFileUri = `file://localhost${sampleUserPath}`
    const sampleWinForward = ['C:', 'Users', 'demo-op', 'file.txt'].join('/')
    const sampleProxyUrl = 'socks5://admin:super_secret_pw@10.20.30.40:1080'
    const sampleAuth = ['Bearer', 'eyJ_fake_jwt_token_987654'].join(' ')
    const sampleBasicAuth = ['Authorization:', 'Basic', 'dXNlcjpwYXNz'].join(' ')
    const sampleCookie = ['Cookie:', 'sid=1;', 'SESSDATA=secret_val_999'].join(' ')
    const sampleQuotedCookieHeader = ['Cookie:', 'sid="a=1";', 'SESSDATA=quoted_cookie_tail'].join(' ')
    const sampleQuotedApiKey = ['api_key', '"my_api_key_123"'].join('=')
    const sampleQuotedPwdSpaces = ['password', '"hello secret_spaces_val"'].join('=')
    const sampleJsonTok = JSON.stringify({ token: 'my_secret_123' })
    const sampleSk = ['sk', '1234567890abcdef1234'].join('-')

    const scrubbed = sanitizeDiagnosticText(
      `spawn ${sampleUserPath} (${sampleFileUri}) (${sampleLocalhostFileUri}) win ${sampleWinForward} fallback ${sampleHomePath} via ${sampleProxyUrl} ${sampleAuth} ${sampleBasicAuth} ${sampleCookie} ${sampleQuotedApiKey} ${sampleQuotedPwdSpaces} ${sampleJsonTok} ${sampleSk}`,
    )
    assert.equal(scrubbed.includes('demo-op'), false)
    assert.equal(scrubbed.includes('worker'), false)
    assert.equal(scrubbed.includes('admin'), false)
    assert.equal(scrubbed.includes('super_secret_pw'), false)
    assert.equal(scrubbed.includes('eyJ_fake_jwt_token_987654'), false)
    assert.equal(scrubbed.includes('dXNlcjpwYXNz'), false)
    assert.equal(scrubbed.includes('secret_val_999'), false)
    assert.equal(scrubbed.includes('my_api_key_123'), false)
    assert.equal(scrubbed.includes('secret_spaces_val'), false)
    assert.equal(scrubbed.includes('my_secret_123'), false)
    assert.equal(scrubbed.includes('1234567890abcdef1234'), false)
    assert.equal(scrubbed.includes('file://localhost'), false)
    assert.equal(scrubbed.includes('C:'), false)
    assert.equal(containsLeakedSecret(scrubbed), false)
    assert.ok(scrubbed.includes('<local-path>'))

    const scrubbedCookieHeader = sanitizeDiagnosticText(sampleQuotedCookieHeader)
    assert.equal(scrubbedCookieHeader.includes('quoted_cookie_tail'), false)
    assert.equal(containsLeakedSecret(scrubbedCookieHeader), false)

    const braceCookie = ['Cookie:', 'sid="a}1";', 'SESSDATA=brace_cookie_tail'].join(' ')
    const scrubbedBraceCookie = sanitizeDiagnosticText(braceCookie)
    assert.equal(scrubbedBraceCookie.includes('brace_cookie_tail'), false)
    assert.equal(containsLeakedSecret(scrubbedBraceCookie), false)

    const jsonCookie = ['Cookie:', 'prefs={"theme":"dark"};', 'SESSDATA=json_cookie_tail'].join(' ')
    const scrubbedJsonCookie = sanitizeDiagnosticText(jsonCookie)
    assert.equal(scrubbedJsonCookie.includes('json_cookie_tail'), false)
    assert.equal(containsLeakedSecret(scrubbedJsonCookie), false)

    const quotedFirstCookie = ['Cookie:', '"a=1";', 'SESSDATA=quoted_first_tail'].join(' ')
    const scrubbedQuotedFirstCookie = sanitizeDiagnosticText(quotedFirstCookie)
    assert.equal(scrubbedQuotedFirstCookie.includes('quoted_first_tail'), false)
    assert.equal(containsLeakedSecret(scrubbedQuotedFirstCookie), false)

    const objCookieSafe = '{ cookie: "sid=1", safe: "keep_me" }'
    const scrubbedObjCookieSafe = sanitizeDiagnosticText(objCookieSafe)
    assert.equal(scrubbedObjCookieSafe.includes('sid=1'), false)
    assert.equal(scrubbedObjCookieSafe.includes('keep_me'), true)

    const multiLineSetCookie = 'Set-Cookie: a="x}y"; Path=/; HttpOnly\nX-Safe: keep_line2'
    const scrubbedMultiLine = sanitizeDiagnosticText(multiLineSetCookie)
    assert.equal(scrubbedMultiLine.includes('x}y'), false)
    assert.equal(scrubbedMultiLine.includes('keep_line2'), true)

    const scrubbedQuotedPwd = sanitizeDiagnosticText(sampleQuotedPwdSpaces)
    assert.equal(scrubbedQuotedPwd.includes('hello'), false)
    assert.equal(scrubbedQuotedPwd.includes('secret_spaces_val'), false)
    assert.equal(containsLeakedSecret(scrubbedQuotedPwd), false)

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
          sidecar: {
            running: true,
            state: 'running',
            version: '0.5.5',
            lastError: `prev err ${root} ${['api_key', '"my_api_key_123"'].join('=')} ${['Authorization:', 'Basic', 'dXNlcjpwYXNz'].join(' ')} ${['sk', '1234567890abcdef1234'].join('-')}`,
          },
          agent: { installed: true, source: 'managed', problem: `file://localhost${['', 'Users', 'demo_op', 'a'].join('/')}` },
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
      assert.equal(JSON.stringify(toolRes).includes('my_api_key_123'), false)
      assert.equal(JSON.stringify(toolRes).includes('demo_op'), false)
      assert.equal(containsLeakedSecret(httpRes.body), false)

      let diagRoute = null
      registerSocialRoutes({ register(r) { diagRoute = r; return () => {} } }, dispatcher)
      const fullHttpRes = {
        status: 0,
        body: '',
        writeHead(s) { this.status = s },
        end(txt = '') { this.body = String(txt) },
      }
      await diagRoute.handler(
        { method: 'GET', url: `${ROUTE_PREFIX}/runtime/diagnostics`, headers: {} },
        fullHttpRes,
        { principal: { kind: 'owner' } },
      )
      assert.equal(fullHttpRes.status, 200)
      assert.equal(JSON.parse(fullHttpRes.body).diagnostics.config.publishUploadTimeoutSeconds, 1200)
      progressHub.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
