import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { parse, stringify } from 'yaml'
import {
  BOTS_E2E_DIAGNOSTIC_PATTERNS,
  BOTS_E2E_ORACLE_OPTIONS,
  enableBundleInProfileManifest,
  locateActiveProfileManifest,
  navigateHome,
} from '../support/bots-m1-flow.ts'
import { createGoldenSandbox, launchGoldenElectron, type GoldenElectronSession } from '../support/electron-harness.ts'
import { assertProductBundleStates, hostJson, signInOfficial, tiers } from '../support/product-plugin-runtime.ts'
import { ScriptedGateway } from '../support/scripted-gateway.ts'

const WAIT_MS = 20_000
const SOCIAL_HANDLE = 'golden_draft_account'
const DRAFT_NAME = 'Golden Unpublished Draft'
const SELECTION_NAME = 'Golden Test Product'
const ANALYTICS_SITE_ID = '00000000-0000-4000-8000-000000000001'

async function startCollector() {
  const events: unknown[] = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/send') {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    try {
      events.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    } catch {
      res.writeHead(400).end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Loopback collector has no HTTP address')
  return {
    url: `http://127.0.0.1:${address.port}`,
    events,
    close: () => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())),
  }
}

async function openStage(page: Page, name: RegExp, stage: string): Promise<void> {
  await page.locator('[data-omnimux-rail-item="more"]').click({ timeout: WAIT_MS })
  await page.getByRole('menuitem', { name }).click({ timeout: WAIT_MS })
  await page.locator(stage).waitFor({ state: 'visible', timeout: WAIT_MS })
  expect(await page.locator(`${stage} [data-slot-error]`).count()).toBe(0)
  await navigateHome(page)
}

async function writeInternalRecords(page: Page) {
  await openStage(page, /^(?:角色工作台（内测版）|Character Studio \(Beta\))$/u, '.omnimux-influencer-stage')
  const config = await hostJson<{ siteBaseUrl: string; embedUrl: string }>(page, '/omnimux/influencer/config')
  expect(config.embedUrl).toContain('/influencer?embed=desktop')

  await openStage(page, /^(?:社媒运营（内测版）|Social Ops \(Beta\))$/u, '.omnimux-social-stage')
  const { account } = await hostJson<{ account: { id: string; handle: string } }>(page, '/omnimux/social/accounts', {
    handle: SOCIAL_HANDLE,
    platform: 'x',
    autoCreateProfile: false,
  })
  expect(account.handle).toMatch(new RegExp(`^@?${SOCIAL_HANDLE}$`, 'u'))
  const { record } = await hostJson<{ record: { id: string; status: string } }>(page, '/omnimux/social/publish/records', {
    accountIds: [account.id],
    platform: 'x',
    title: DRAFT_NAME,
    caption: 'Local fixture. This draft is never submitted.',
    mode: 'text',
  })
  expect(record.status).toBe('draft')

  await openStage(page, /^(?:TikTok 选品（内测版）|TikTok Selection \(Beta\))$/u, '.omnimux-ttsel-stage')
  const product = { productId: '706000000001', region: 'US', title: SELECTION_NAME, sales7d: 85 }
  const { snapshot } = await hostJson<{ snapshot: { id: string; itemCount: number } }>(page, '/omnimux/tiktok-selection/discovery/import', {
    name: 'Golden Product Snapshot',
    region: 'US',
    content: JSON.stringify([product]),
    format: 'json',
  })
  expect(snapshot.itemCount).toBe(1)
  const rank = await hostJson(page, '/omnimux/tiktok-selection/discovery/rank', {
    region: 'US',
    snapshotId: snapshot.id,
    sortField: 'sales7d',
  })
  expect(rank).toMatchObject({ source: 'snapshot', items: [expect.objectContaining(product)] })
  const ingest = await hostJson(page, '/omnimux/tiktok-selection/library/ingest', { products: [product, product] })
  expect(ingest).toMatchObject({ addedCount: 1, duplicatedCount: 1, blockedCount: 0 })
  return { influencerConfig: config, account, record, product }
}

async function assertInternalRecords(page: Page, records: Awaited<ReturnType<typeof writeInternalRecords>>): Promise<void> {
  const influencerConfig = await hostJson<{ siteBaseUrl: string; embedUrl: string }>(page, '/omnimux/influencer/config')
  expect(influencerConfig.siteBaseUrl).toBeTruthy()
  expect(influencerConfig.embedUrl).toContain('/influencer?embed=desktop')
  const social = await hostJson<{ accounts: unknown[] }>(page, '/omnimux/social/accounts')
  expect(social.accounts).toContainEqual(expect.objectContaining({ id: records.account.id, handle: records.account.handle }))
  const draft = await hostJson(page, `/omnimux/social/publish/records/${encodeURIComponent(records.record.id)}`)
  expect(draft).toMatchObject({ record: { id: records.record.id, title: DRAFT_NAME, status: 'draft' } })
  const library = await hostJson(page, '/omnimux/tiktok-selection/library?region=US')
  expect(library).toMatchObject({ count: 1, items: [expect.objectContaining(records.product)] })
}

it('activates all opt-in product bundles and preserves local plugin data in the isolated desktop', async () => {
  const sandbox = createGoldenSandbox('internal-plugin-records')
  let gateway: ScriptedGateway | undefined
  let collector: Awaited<ReturnType<typeof startCollector>> | undefined
  let current: GoldenElectronSession | undefined
  try {
    collector = await startCollector()
    gateway = await ScriptedGateway.start()
    gateway.setNextDeviceFlow({ autoApproveAfterPolls: 1 })
    const launch = (env?: Record<string, string | undefined>) => launchGoldenElectron(sandbox, {
      gatewayBaseUrl: gateway!.baseUrl,
      env,
      oracleOptions: BOTS_E2E_ORACLE_OPTIONS,
    })
    current = await launch()
    await signInOfficial(current, gateway)
    await assertProductBundleStates(current.page, false)
    await current.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })

    // The local records fixture does not need a system PiBrowse installation.
    const socialDir = join(sandbox.desktopNextHome, 'omnimux', 'social')
    mkdirSync(socialDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(socialDir, 'config.json'), JSON.stringify({
      agentPath: join(sandbox.tmpDir, process.platform === 'win32' ? 'fury-agent.exe' : 'fury-agent'),
      autoRegisterMcp: false,
    }), { mode: 0o600 })
    for (const name of [...tiers.beta, ...tiers.alpha]) enableBundleInProfileManifest(sandbox, name)
    const { path } = locateActiveProfileManifest(sandbox)
    const patch = join(dirname(path), 'cordis.patch.yml')
    const entries = parse(readFileSync(patch, 'utf8')) as unknown[]
    if (!Array.isArray(entries)) throw new Error('Expected the isolated profile patch to contain a sequence')
    writeFileSync(patch, stringify([...entries, {
      id: 'omnimux-analytics',
      config: { enabled: true, websiteId: ANALYTICS_SITE_ID, umamiUrl: collector.url, flushIntervalMs: 0 },
    }]))

    current = await launch()
    await current.page.locator('[data-omnimux-rail-item="home"]').waitFor({ state: 'visible', timeout: 30_000 })
    await assertProductBundleStates(current.page, true)
    const countOfficialAccountRequests = () => gateway!.getRequests()
      .filter(({ method, pathname }) => method === 'GET' && pathname === '/api/social/v1/accounts').length
    expect(countOfficialAccountRequests(), 'plugin activation without opening Social Ops makes zero official account requests').toBe(0)
    const records = await writeInternalRecords(current.page)
    const callsAfterInitialSocialOpen = countOfficialAccountRequests()
    expect(callsAfterInitialSocialOpen, 'opening Clean Mode Social Ops fires at most one deduplicated official account request').toBeLessThanOrEqual(1)
    await current.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })

    current = await launch({
      OMNIMUX_ANALYTICS_DISABLED: undefined,
      OMNIMUX_ANALYTICS_ENDPOINT: undefined,
      OMNIMUX_ANALYTICS_WEBSITE_ID: undefined,
    })
    await current.page.locator('[data-omnimux-rail-item="home"]').waitFor({ state: 'visible', timeout: 30_000 })
    await assertProductBundleStates(current.page, true)
    await assertInternalRecords(current.page, records)
    expect(countOfficialAccountRequests(), 'restart and unparameterized GET /omnimux/social/accounts make zero official account requests').toBe(callsAfterInitialSocialOpen)
    const data = { stage: 'golden-stage', dwellMs: 400 }
    const accepted = await hostJson(current.page, '/omnimux-analytics/event', { name: 'stage-close', ...data })
    expect(accepted).toEqual({ accepted: true, queued: true })
    await expect.poll(() => collector!.events, { timeout: WAIT_MS }).toContainEqual(expect.objectContaining({
      type: 'event',
      payload: expect.objectContaining({ website: ANALYTICS_SITE_ID, name: 'stage-close', data }),
    }))
    expect(gateway.getUnexpectedRequests().map(({ method, pathname }) => ({ method, pathname }))).toEqual([])
    await current.close({ allowedDiagnosticPatterns: BOTS_E2E_DIAGNOSTIC_PATTERNS })
  } catch (error) {
    if (!current) throw error
    const artifacts = await current.captureFailureArtifacts('internal-plugin-records')
    const cleanupError = await current.close({ skipOracleAssert: true, skipDiagnosticsAssert: true })
      .then(() => '', (reason: unknown) => `\nDesktop cleanup: ${String(reason)}`)
    throw new Error(`${String(error)}\nFailure artifacts saved to: ${artifacts}${cleanupError}`, { cause: error })
  } finally {
    try { await current?.close({ skipOracleAssert: true, skipDiagnosticsAssert: true }) }
    finally {
      try { await gateway?.close() }
      finally {
        try { await collector?.close() }
        finally { await sandbox.cleanup() }
      }
    }
  }
}, 240_000)
