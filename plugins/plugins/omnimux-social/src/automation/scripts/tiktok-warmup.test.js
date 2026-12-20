import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../../accounts/store.js'
import { createDevicesStore } from '../../devices/store.js'
import { createRiskController } from '../../risk/controller.js'
import { resolveSocialPaths, ensureSocialDirs } from '../../paths.js'
import { createKeywordDictStore } from '../dict-store.js'
import { tiktokWarmupScript, validateTiktokWarmupParams } from './tiktok-warmup.js'

const tempDirs = []

async function makeTempEnv() {
  const root = await mkdtemp(join(tmpdir(), 'omx-tk-warmup-'))
  tempDirs.push(root)
  const paths = resolveSocialPaths({ dshHome: join(root, 'dsh'), home: join(root, 'home') })
  await ensureSocialDirs(paths)
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
  const dictStore = createKeywordDictStore({ paths })
  const riskController = createRiskController({ paths })
  return { paths, accountsStore, devicesStore, dictStore, riskController }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true, maxRetries: 3 })
  }
})

function makeFakeDeviceDriver({
  wdaReady = true,
  deviceStatus = 'ready',
  lease = null,
  observations = [],
} = {}) {
  const actions = []
  const launched = []
  let obsIdx = 0
  let currentLease = lease

  return {
    actions,
    launched,
    getLease() {
      return currentLease
    },
    setLease(next) {
      currentLease = next
    },
    async getHealth(deviceId) {
      return {
        ok: true,
        device: { id: deviceId, status: deviceStatus },
        wdaReady,
        problem: wdaReady ? null : 'WDA not ready',
      }
    },
    async launchPlatformApp(deviceId, platform, customBundleId) {
      launched.push({ deviceId, platform, customBundleId })
      return { ok: true, bundleId: customBundleId || 'com.zhiliaoapp.musically', via: 'wda' }
    },
    async observe(deviceId) {
      const idx = Math.min(obsIdx, Math.max(0, observations.length - 1))
      obsIdx += 1
      return (
        observations[idx] || {
          ok: true,
          deviceId,
          observationId: `obs_${obsIdx}`,
          screen: { width: 390, height: 844 },
          elements: [],
        }
      )
    },
    async performAction(deviceId, payload) {
      actions.push({ deviceId, payload })
      return { ok: true }
    },
  }
}

describe('omnimux-social tiktok.warmup script', () => {
  it('validates ranges, probabilities, weights, and rejects non-English keywords with 20008', () => {
    assert.throws(
      () => validateTiktokWarmupParams({ browseDurationMinutes: { min: 30, max: 10 } }),
      (err) => err?.code === 'invalid-input',
    )
    assert.throws(
      () => validateTiktokWarmupParams({ noKeyProbabilities: { likePct: 101 } }),
      (err) => err?.code === 'invalid-input',
    )
    assert.throws(
      () => validateTiktokWarmupParams({ actionWeights: { browseFeed: 0, searchVideo: 0, searchProfile: 0 } }),
      (err) => err?.code === 'invalid-input',
    )
    assert.throws(
      () => validateTiktokWarmupParams({ keywords: ['skincare', '美妆护肤'] }),
      (err) => err?.code === 'invalid-input' && err.details?.errorCode === '20008',
    )

    const valid = validateTiktokWarmupParams({
      keywords: ['  morning routine ', 'skincare'],
      hasKeyProbabilities: { likePct: 80 },
    })
    assert.deepEqual(valid.keywords, ['morning routine', 'skincare'])
    assert.equal(valid.hasKeyProbabilities.likePct, 80)
  })

  it('runs 5-point preflight catching agent_usable, device_ready, lease_conflict, risk_quota, and non-English dicts', async () => {
    const { accountsStore, devicesStore, dictStore, riskController } = await makeTempEnv()
    const device = await devicesStore.upsert({ name: 'iPhone 15 Pro', udid: 'preflight_u1', transport: 'usb' })
    const account = await accountsStore.create({
      platform: 'tiktok',
      handle: 'pf_user',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: false,
    })

    const badDict = await dictStore.create({
      name: 'Mixed Dict',
      keywords: ['coffee', '咖啡'],
    })

    const driverLocked = makeFakeDeviceDriver({
      wdaReady: false,
      deviceStatus: 'locked',
      lease: { deviceId: device.id, accountId: account.id, purpose: 'interactive', ownerCaller: 'ui' },
    })

    const preflightBad = await tiktokWarmupScript.preflight({
      account,
      device,
      deviceDriver: driverLocked,
      riskController,
      dictStore,
      caller: 'agent',
      params: { dictId: badDict.id },
    })
    assert.equal(preflightBad.ok, false)
    assert.equal(preflightBad.checks.find((c) => c.name === 'agent_usable')?.ok, false)
    assert.equal(preflightBad.checks.find((c) => c.name === 'device_ready')?.ok, false)
    assert.equal(preflightBad.checks.find((c) => c.name === 'lease_conflict')?.ok, false)
    assert.equal(preflightBad.checks.find((c) => c.name === 'dict')?.errorCode, '20008')

    // Restricted risk stage also blocks preflight
    await riskController.setStage({ accountId: account.id, stage: 'restricted', reason: 'test', caller: 'ui' })
    const goodDict = await dictStore.create({ name: 'English Only', keywords: ['travel vlog'] })
    const okDriver = makeFakeDeviceDriver({ wdaReady: true, deviceStatus: 'ready', lease: null })
    const preflightRisk = await tiktokWarmupScript.preflight({
      account: { ...account, agent_usable: true },
      device,
      deviceDriver: okDriver,
      riskController,
      dictStore,
      caller: 'automation',
      params: { dictId: goodDict.id },
    })
    assert.equal(preflightRisk.ok, false)
    assert.equal(preflightRisk.checks.find((c) => c.name === 'risk_quota')?.ok, false)

    // Unlogged loginState fails preflight with errorCode 20133
    const preflightNeedsLogin = await tiktokWarmupScript.preflight({
      account: { ...account, agent_usable: true, loginState: 'needs_login' },
      device,
      deviceDriver: okDriver,
      dictStore,
      caller: 'automation',
      params: { dictId: goodDict.id },
    })
    assert.equal(preflightNeedsLogin.ok, false)
    assert.equal(preflightNeedsLogin.checks.find((c) => c.name === 'agent_usable')?.errorCode, '20133')
  })

  it('executes browse_feed without keywords and search_video + search_profile with dict keywords, honoring noKey vs hasKey probs', async () => {
    const { accountsStore, devicesStore, dictStore } = await makeTempEnv()
    const device = await devicesStore.upsert({ name: 'iPhone 13', udid: 'exec_u1', transport: 'usb' })
    const account = await accountsStore.create({
      platform: 'tiktok',
      handle: 'warmup_runner',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })

    const dict = await dictStore.create({
      name: 'Fitness',
      keywords: ['home workout'],
    })

    // 1. No-keyword feed-only run using deterministic low roll (triggers all non-zero noKey probs)
    const feedDriver = makeFakeDeviceDriver({
      lease: { deviceId: device.id, accountId: account.id, purpose: 'automation', ownerCaller: 'automation' },
      observations: [
        {
          ok: true,
          deviceId: device.id,
          observationId: 'obs_feed_1',
          screen: { width: 390, height: 844 },
          elements: [
            { index: 1, label: 'Like video', identifier: 'like_btn', enabled: true },
            { index: 2, label: 'Add to Favorites', identifier: 'collect_btn', enabled: true },
            { index: 3, label: 'Follow', identifier: 'follow_btn', enabled: true },
            { index: 4, label: 'Comments', identifier: 'comment_btn', enabled: true },
          ],
        },
      ],
    })

    let fakeTime = 1_000_000
    const feedResult = await tiktokWarmupScript.execute({
      account,
      device,
      deviceDriver: feedDriver,
      dictStore,
      now: () => {
        fakeTime += 60_000
        return fakeTime
      },
      sleep: async () => {},
      rng: () => 0.1,
      params: {
        browseDurationMinutes: { min: 1, max: 1 },
        actionWeights: { browseFeed: 50, searchVideo: 50, searchProfile: 0 },
        noKeyProbabilities: { likePct: 100, collectPct: 0, followPct: 0, commentBrowsePct: 0 },
        hasKeyProbabilities: { likePct: 0, collectPct: 100, followPct: 100, commentBrowsePct: 0 },
        maxActionsPerRun: 1,
      },
    })

    assert.equal(feedResult.status, 'succeeded')
    assert.equal(feedResult.stats.branches.browse_feed, 1)
    assert.equal(feedResult.stats.likes, 1)
    assert.equal(feedResult.stats.collects, 0)
    assert.equal(feedResult.stats.searchQueries.length, 0)

    // 2. With keyword dict + high weight for searchVideo -> types English keyword and uses hasKeyProbabilities
    const searchDriver = makeFakeDeviceDriver({
      lease: { deviceId: device.id, accountId: account.id, purpose: 'automation', ownerCaller: 'automation' },
      observations: [
        {
          ok: true,
          deviceId: device.id,
          observationId: 'obs_home',
          screen: { width: 390, height: 844 },
          elements: [
            { index: 0, label: 'Search', identifier: 'search_icon', enabled: true },
            { index: 1, label: 'Search input', identifier: 'search_box', isTextInput: true, enabled: true },
            { index: 2, label: 'Collect', identifier: 'bookmark_btn', enabled: true },
            { index: 3, label: 'Follow', identifier: 'follow_btn', enabled: true },
            { index: 4, label: 'Back', identifier: 'back_btn', enabled: true },
          ],
        },
      ],
    })

    let searchTime = 2_000_000
    const searchResult = await tiktokWarmupScript.execute({
      account,
      device,
      deviceDriver: searchDriver,
      dictStore,
      now: () => {
        searchTime += 120_000
        return searchTime
      },
      sleep: async () => {},
      rng: () => 0.2,
      params: {
        dictId: dict.id,
        browseDurationMinutes: { min: 1, max: 1 },
        actionWeights: { browseFeed: 0, searchVideo: 100, searchProfile: 0 },
        noKeyProbabilities: { likePct: 100, collectPct: 0, followPct: 0, commentBrowsePct: 0 },
        hasKeyProbabilities: { likePct: 0, collectPct: 100, followPct: 100, commentBrowsePct: 0 },
        maxActionsPerRun: 1,
      },
    })

    assert.equal(searchResult.status, 'succeeded')
    assert.deepEqual(searchResult.stats.searchQueries, ['home workout'])
    assert.equal(searchResult.stats.collects, 1)
    assert.equal(searchResult.stats.follows, 1)
    assert.equal(searchResult.stats.likes, 0)
    assert.ok(searchDriver.actions.some((a) => a.payload.action === 'type' && a.payload.text === 'home workout'))
  })

  it('halts immediately on captcha/login screen without bypassing and stops cleanly on AbortSignal', async () => {
    const { accountsStore, devicesStore } = await makeTempEnv()
    const device = await devicesStore.upsert({ name: 'iPhone 12', udid: 'halt_u1', transport: 'usb' })
    const account = await accountsStore.create({
      platform: 'tiktok',
      handle: 'captcha_acct',
      deviceId: device.id,
      runtimeKind: 'device',
      loginState: 'logged_in',
      agent_usable: true,
    })

    const captchaDriver = makeFakeDeviceDriver({
      lease: { deviceId: device.id, accountId: account.id, purpose: 'automation', ownerCaller: 'automation' },
      observations: [
        {
          ok: true,
          deviceId: device.id,
          observationId: 'obs_cap',
          screen: { width: 390, height: 844 },
          elements: [
            { index: 0, label: 'Drag the puzzle piece to verify to continue', identifier: 'captcha_slider', enabled: true },
          ],
        },
      ],
    })

    const halted = await tiktokWarmupScript.execute({
      account,
      device,
      deviceDriver: captchaDriver,
      sleep: async () => {},
      params: { browseDurationMinutes: { min: 1, max: 1 } },
    })

    assert.equal(halted.status, 'needs_human_auth')
    assert.equal(halted.errorCode, '20115')
    assert.equal(captchaDriver.actions.length, 0, 'must never click captcha slider/verify controls')

    // AbortSignal cancels mid-sleep cleanly
    const abortController = new AbortController()
    const normalDriver = makeFakeDeviceDriver({
      lease: { deviceId: device.id, accountId: account.id, purpose: 'automation', ownerCaller: 'automation' },
      observations: [
        { ok: true, deviceId: device.id, observationId: 'obs_1', screen: { width: 390, height: 844 }, elements: [] },
      ],
    })
    setTimeout(() => abortController.abort(), 15)
    await assert.rejects(
      () =>
        tiktokWarmupScript.execute(
          {
            account,
            device,
            deviceDriver: normalDriver,
            params: { browseDurationMinutes: { min: 5, max: 5 } },
          },
          abortController.signal,
        ),
      (err) => err?.details?.errorCode === '20002',
    )

    // Missing/cleared automation lease fails closed immediately
    const noLeaseDriver = makeFakeDeviceDriver({ lease: null })
    await assert.rejects(
      () =>
        tiktokWarmupScript.execute({
          account,
          device,
          deviceDriver: noLeaseDriver,
          sleep: async () => {},
          params: { browseDurationMinutes: { min: 1, max: 1 } },
        }),
      (err) => err?.code === 'device-busy' && err?.details?.errorCode === '20002',
    )
    assert.equal(noLeaseDriver.actions.length, 0)
  })
})
