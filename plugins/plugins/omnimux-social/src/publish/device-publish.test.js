import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { createDevicesStore } from '../devices/store.js'
import { SocialError } from '../errors.js'
import { resolveSocialPaths } from '../paths.js'
import { createRiskController } from '../risk/controller.js'
import { createMediaStore } from './media-store.js'
import { createPublishOrchestrator } from './orchestrator.js'
import { createPublishRecordsStore } from './records-store.js'

const dirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-dev-pub-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

const PNG_BASE = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
]

async function buildEnv({ driverOverrides = {} } = {}) {
  const dir = await makeTempDir()
  const paths = resolveSocialPaths({ dshHome: join(dir, 'dsh'), home: join(dir, 'home') })
  const devicesStore = createDevicesStore({ devicesFile: paths.devicesFile })
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const mediaStore = createMediaStore({ paths })
  const recordsStore = createPublishRecordsStore({ paths })
  const riskController = createRiskController({ paths })

  const device = await devicesStore.upsert({
    provider: 'local',
    os: 'ios',
    transport: 'usb',
    udid: '00008110-PUB-0001',
    name: 'Publish iPhone',
    exitTag: 'exit-ios-lab',
  })

  const restrictedDevice = await devicesStore.upsert({
    provider: 'local',
    os: 'ios',
    transport: 'usb',
    udid: '00008110-PUB-0002',
    name: 'Restricted iPhone',
    exitTag: 'exit-ios-restricted',
  })

  const acc1 = await accountsStore.create({
    runtimeKind: 'device',
    deviceId: device.id,
    platform: 'tiktok',
    handle: '@ios_creator_1',
    loginState: 'logged_in',
    agent_usable: true,
  })
  const acc2 = await accountsStore.create({
    runtimeKind: 'device',
    deviceId: device.id,
    platform: 'tiktok',
    handle: '@ios_creator_2',
    loginState: 'logged_in',
    agent_usable: true,
  })
  const restrictedAcc = await accountsStore.create({
    runtimeKind: 'device',
    deviceId: restrictedDevice.id,
    platform: 'xhs',
    handle: '@blocked_creator',
    loginState: 'logged_in',
    agent_usable: false,
  })

  const staged = await mediaStore.stageMediaBytes({
    bytes: Buffer.from(PNG_BASE),
    fileName: 'post.png',
  })
  const stagedB = await mediaStore.stageMediaBytes({
    bytes: Buffer.from([...PNG_BASE, 0x00, 0x01]),
    fileName: 'post-b.png',
  })

  const callLog = []
  let leaseState = null
  const mockDeviceDriver = {
    async connect(id) {
      return mockDeviceDriver.getHealth(id)
    },
    async getHealth(id) {
      callLog.push(['health', id])
      return { ok: true, wdaReady: true, device: { ...device, wdaReady: true, status: 'ready' } }
    },
    acquireLease({ deviceId, accountId, purpose, forceSwitch, allowDowngrade, caller = 'agent' }) {
      callLog.push(['lease', deviceId, accountId, purpose, Boolean(forceSwitch)])
      if (leaseState && leaseState.accountId !== accountId && !forceSwitch) {
        throw new SocialError('device-busy', 'Device busy')
      }
      leaseState = {
        deviceId,
        accountId,
        purpose: leaseState?.purpose === 'publish' && !allowDowngrade ? 'publish' : purpose,
        ownerCaller: caller,
      }
      return { ...leaseState }
    },
    getLease(id) {
      return leaseState && leaseState.deviceId === id ? { ...leaseState } : null
    },
    releaseLease({ deviceId, accountId, caller = 'agent' }) {
      callLog.push(['release', deviceId, accountId, caller])
      if (!leaseState || leaseState.deviceId !== deviceId) return { released: false }
      if (caller === 'agent' && (leaseState.purpose === 'publish' || leaseState.ownerCaller === 'ui')) {
        throw new SocialError('device-busy', 'Agent cannot release active publish or UI lease')
      }
      if (!accountId || leaseState.accountId === accountId) {
        leaseState = null
        return { released: true }
      }
      return { released: false }
    },
    async importStagedMedia(id, item) {
      callLog.push(['importMedia', id, item.fileName])
      return { ok: true, assetCount: 1 }
    },
    async performAction(id, action) {
      callLog.push(['action', id, action.action, action.text || ''])
      return { ok: true }
    },
    async launchPlatformApp(id, platform) {
      callLog.push(['launchApp', id, platform])
      return { ok: true, bundleId: 'com.zhiliaoapp.musically', via: 'wda' }
    },
    ...driverOverrides,
  }

  const orchestrator = createPublishOrchestrator({
    accountsStore,
    devicesStore,
    driver: null,
    deviceDriver: mockDeviceDriver,
    mediaStore,
    recordsStore,
    riskController,
  })

  return {
    orchestrator,
    device,
    restrictedDevice,
    acc1,
    acc2,
    restrictedAcc,
    staged,
    stagedB,
    callLog,
    getLease: () => leaseState,
    driver: mockDeviceDriver,
  }
}

describe('device-assisted iOS publish orchestrator', () => {
  it('imports SHA-256 media, copies pasteboard, launches app, stops at awaiting_confirm, and confirms publish releasing lease', async () => {
    const { orchestrator, acc1, staged, callLog, getLease } = await buildEnv()

    const draft = await orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [acc1.id],
      mode: 'image',
      title: 'Clip One',
      caption: 'Hello Phone',
      tags: ['ios', 'workflow'],
      mediaHashes: [staged.sha256],
    })

    const prep = await orchestrator.publishNow(
      { recordId: draft.id, confirm: true, async: false },
      { caller: 'user' },
    )
    const task = prep.tasks[0]
    assert.equal(task.status, 'awaiting_confirm')
    assert.equal(task.runtimeKind, 'device')
    assert.equal(task.reasonCode, 'device_ready_for_publish')
    assert.ok(callLog.some((c) => c[0] === 'importMedia' && c[2] === staged.fileName))
    assert.ok(callLog.some((c) => c[0] === 'action' && c[2] === 'pasteboard' && c[3].includes('#ios')))
    assert.ok(callLog.some((c) => c[0] === 'launchApp' && c[2] === 'tiktok'))
    assert.equal(getLease()?.purpose, 'publish')

    const confirmed = await orchestrator.confirmPublish(
      { recordId: draft.id, confirm: true, async: false, publishedUrl: 'https://www.tiktok.com/@ios_creator_1/video/1' },
      { caller: 'user' },
    )
    assert.equal(confirmed.status, 'published')
    assert.equal(confirmed.tasks[0].publishedUrl, 'https://www.tiktok.com/@ios_creator_1/video/1')
    assert.equal(getLease(), null)
  })

  it('degrades cleanly to needs_human_auth when WDA lacks /wda/import-media and enforces agent_usable guard', async () => {
    const { orchestrator, acc1, restrictedAcc, staged } = await buildEnv({
      driverOverrides: {
        async importStagedMedia() {
          throw new SocialError('media-import-unsupported', 'No import-media endpoint')
        },
      },
    })

    await assert.rejects(
      () =>
        orchestrator.createDraft(
          {
            platform: 'xhs',
            accountIds: [restrictedAcc.id],
            mode: 'image',
            caption: 'Not allowed for agent',
            mediaHashes: [staged.sha256],
          },
          { caller: 'agent' },
        ),
      { code: 'account-not-usable' },
    )

    const userCreatedDraft = await orchestrator.createDraft(
      {
        platform: 'xhs',
        accountIds: [restrictedAcc.id],
        mode: 'image',
        caption: 'User created but restricted from agent',
        mediaHashes: [staged.sha256],
      },
      { caller: 'user' },
    )
    await assert.rejects(
      () => orchestrator.publishNow({ recordId: userCreatedDraft.id, confirm: true, async: false, caller: 'agent' }),
      { code: 'account-not-usable' },
    )

    const draft = await orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [acc1.id],
      mode: 'image',
      caption: 'Fallback image post',
      mediaHashes: [staged.sha256],
    })
    const prep = await orchestrator.publishNow(
      { recordId: draft.id, confirm: true, async: false },
      { caller: 'user' },
    )
    assert.equal(prep.tasks[0].status, 'needs_human_auth')
    assert.equal(prep.tasks[0].reasonCode, 'device_media_import_manual')
  })

  it('serializes concurrent device publish queue jobs on the same physical phone and guards lease across accounts', async () => {
    const order = []
    const { orchestrator, acc1, acc2, staged, stagedB } = await buildEnv({
      driverOverrides: {
        async importStagedMedia(id, item) {
          order.push(`start:${item.fileName}`)
          await new Promise((r) => setTimeout(r, 25))
          order.push(`end:${item.fileName}`)
          return { ok: true, assetCount: 1 }
        },
      },
    })

    // Same account queued twice on the same physical phone must execute serially
    const d1 = await orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [acc1.id],
      mode: 'image',
      caption: 'First on phone',
      mediaHashes: [staged.sha256],
    })
    const d2 = await orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [acc1.id],
      mode: 'image',
      caption: 'Second on phone',
      mediaHashes: [stagedB.sha256],
    })
    // Different account on the same phone queued behind d1 must wait and fail with device-busy instead of clobbering d1
    const dOther = await orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [acc2.id],
      mode: 'image',
      caption: 'Other account while busy',
      mediaHashes: [staged.sha256],
    })

    const r1 = await orchestrator.publishNow({ recordId: d1.id, confirm: true, async: true, caller: 'user' })
    const r2 = await orchestrator.publishNow({ recordId: d2.id, confirm: true, async: true, caller: 'user' })
    const rOther = await orchestrator.publishNow({ recordId: dOther.id, confirm: true, async: true, caller: 'user' })
    assert.equal(r1.status, 'queued')
    assert.equal(r2.status, 'queued')
    assert.equal(rOther.status, 'queued')

    const deadline = Date.now() + 3000
    let records = []
    while (Date.now() < deadline) {
      records = await orchestrator.listRecords({})
      const targetRecs = records.filter((r) => r.id === d1.id || r.id === d2.id || r.id === dOther.id)
      const stillActive = targetRecs.some((r) =>
        r.tasks.some((tk) => ['queued', 'inject', 'submitting'].includes(tk.status)),
      )
      if (!stillActive) break
      await new Promise((r) => setTimeout(r, 15))
    }

    await orchestrator.dispose()
    assert.deepEqual(order, [
      `start:${staged.fileName}`,
      `end:${staged.fileName}`,
      `start:${stagedB.fileName}`,
      `end:${stagedB.fileName}`,
    ])

    const otherRec = records.find((r) => r.id === dOther.id)
    assert.equal(otherRec.tasks[0].status, 'failed')
    assert.equal(otherRec.tasks[0].reasonCode, 'device-busy')
  })

  it('preserves publish lease through awaiting_confirm/manual-media fallback and completes confirmPublish cleanly', async () => {
    const envSuccess = await buildEnv()
    const draftOk = await envSuccess.orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [envSuccess.acc1.id],
      mode: 'image',
      caption: 'Keep publish lease through awaiting_confirm',
      mediaHashes: [envSuccess.staged.sha256],
    })
    const prepOk = await envSuccess.orchestrator.publishNow(
      { recordId: draftOk.id, confirm: true, async: false },
      { caller: 'user' },
    )
    assert.equal(prepOk.tasks[0].status, 'awaiting_confirm')
    assert.equal(
      envSuccess.driver.getLease(envSuccess.device.id)?.purpose,
      'publish',
      'prepareDevicePublish must keep purpose=publish lease instead of downgrading to interactive',
    )
    const confirmedOk = await envSuccess.orchestrator.confirmPublish(
      { recordId: draftOk.id, taskId: prepOk.tasks[0].id, confirm: true, publishedUrl: 'https://www.tiktok.com/@ios_creator_1/video/88' },
      { caller: 'user' },
    )
    assert.equal(confirmedOk.tasks[0].status, 'published')
    assert.equal(confirmedOk.tasks[0].publishedUrl, 'https://www.tiktok.com/@ios_creator_1/video/88')
    assert.equal(envSuccess.driver.getLease(envSuccess.device.id), null)
    await envSuccess.orchestrator.dispose()

    const envManual = await buildEnv({
      driverOverrides: {
        async importStagedMedia() {
          throw new SocialError('media-import-unsupported', 'Manual media import required')
        },
      },
    })
    const draftManual = await envManual.orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [envManual.acc1.id],
      mode: 'image',
      caption: 'Manual media confirm path',
      mediaHashes: [envManual.staged.sha256],
    })
    const prepManual = await envManual.orchestrator.publishNow(
      { recordId: draftManual.id, confirm: true, async: false },
      { caller: 'user' },
    )
    assert.equal(prepManual.tasks[0].status, 'needs_human_auth')
    assert.equal(prepManual.tasks[0].reasonCode, 'device_media_import_manual')
    assert.equal(envManual.driver.getLease(envManual.device.id)?.purpose, 'publish')

    const confirmedManual = await envManual.orchestrator.confirmPublish(
      {
        recordId: draftManual.id,
        taskId: prepManual.tasks[0].id,
        confirm: true,
        publishedUrl: 'https://www.tiktok.com/@ios_creator_1/video/99',
      },
      { caller: 'user' },
    )
    assert.equal(confirmedManual.tasks[0].status, 'published')
    assert.equal(confirmedManual.tasks[0].publishedUrl, 'https://www.tiktok.com/@ios_creator_1/video/99')
    assert.equal(envManual.driver.getLease(envManual.device.id), null)
    await envManual.orchestrator.dispose()
  })

  it('allows agent cancelTask on agent-initiated publish tasks releasing lease while blocking agent cancel on UI-owned lease', async () => {
    const env = await buildEnv()
    const agentDraft = await env.orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [env.acc1.id],
      mode: 'image',
      caption: 'Agent-owned cancel check',
      mediaHashes: [env.staged.sha256],
      caller: 'agent',
    })
    const prepAgent = await env.orchestrator.publishNow(
      { recordId: agentDraft.id, confirm: true, async: false, caller: 'agent' },
      { caller: 'agent' },
    )
    assert.equal(prepAgent.tasks[0].status, 'awaiting_confirm')
    assert.equal(env.driver.getLease(env.device.id)?.ownerCaller, 'agent')
    assert.equal(env.driver.getLease(env.device.id)?.purpose, 'publish')

    const cancelled = await env.orchestrator.cancelTask({
      recordId: agentDraft.id,
      taskId: prepAgent.tasks[0].id,
      caller: 'agent',
    })
    assert.equal(cancelled.tasks[0].status, 'cancelled')
    assert.equal(env.driver.getLease(env.device.id), null, 'agent cancelTask must release its own agent-initiated publish lease')

    const uiDraft = await env.orchestrator.createDraft({
      platform: 'tiktok',
      accountIds: [env.acc1.id],
      mode: 'image',
      caption: 'UI-owned lease cancel lock check',
      mediaHashes: [env.staged.sha256],
      caller: 'ui',
    })
    const prepUi = await env.orchestrator.publishNow(
      { recordId: uiDraft.id, confirm: true, async: false, caller: 'ui' },
      { caller: 'ui' },
    )
    assert.equal(prepUi.tasks[0].status, 'awaiting_confirm')
    assert.equal(env.driver.getLease(env.device.id)?.ownerCaller, 'ui')

    await assert.rejects(
      () => env.orchestrator.cancelTask({
        recordId: uiDraft.id,
        taskId: prepUi.tasks[0].id,
        caller: 'agent',
      }),
      { code: 'device-busy' },
    )
    assert.equal(env.driver.getLease(env.device.id)?.ownerCaller, 'ui')

    const uiCancelled = await env.orchestrator.cancelTask({
      recordId: uiDraft.id,
      taskId: prepUi.tasks[0].id,
      caller: 'ui',
    })
    assert.equal(uiCancelled.tasks[0].status, 'cancelled')
    assert.equal(env.driver.getLease(env.device.id), null)
    await env.orchestrator.dispose()
  })
})
