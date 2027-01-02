import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { evaluateAccountConsistency, evaluateMatrixConsistency } from '../engine/consistency.js'
import { createConfigStore } from '../engine/config-store.js'
import { createAccountsStore } from '../accounts/store.js'
import { createPublishRecordsStore } from '../publish/records-store.js'
import { createPublishOrchestrator } from '../publish/orchestrator.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createRiskController } from '../risk/controller.js'
import { createOfficialSocialService } from './service.js'
import {
  buildGatewayTikTokOptions,
  classifyTikTokApiError,
  normalizeCreatorInfo,
  validateOfficialTikTokPublish,
} from './tiktok-options.js'

describe('official TikTok API channel & dual view isolation', () => {
  it('validates Direct Post UX invariants without default privacy or hidden conflicts', () => {
    const info = normalizeCreatorInfo({
      data: {
        creator_nickname: 'OmniMux Creator',
        creator_username: 'omnimux_demo',
        privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
        comment_disabled: false,
        duet_disabled: true,
        stitch_disabled: false,
        max_video_post_duration_sec: 180,
      },
    })
    assert.deepEqual(info.privacy_level_options, ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'])
    assert.equal(info.duet_disabled, true)
    assert.equal(info.max_video_post_duration_sec, 180)

    const emptyPrivacy = validateOfficialTikTokPublish({
      mode: 'video',
      capabilities: { publish_direct: true },
      creatorInfo: info,
      caption: 'Hello',
      mediaItems: [{ kind: 'video' }],
      videoDurationSec: 12,
      tiktokOptions: { music_usage_confirmed: true },
    })
    assert.equal(emptyPrivacy.valid, false)
    assert.equal(emptyPrivacy.issues[0].code, 'privacy_level_required')

    const brandedPrivate = validateOfficialTikTokPublish({
      mode: 'video',
      capabilities: { publish_direct: true },
      creatorInfo: info,
      caption: 'Promo',
      mediaItems: [{ kind: 'video' }],
      tiktokOptions: {
        privacy_level: 'SELF_ONLY',
        commercial_content: true,
        branded_content: true,
        music_usage_confirmed: true,
      },
    })
    assert.equal(brandedPrivate.valid, false)
    assert.equal(brandedPrivate.issues.some((i) => i.code === 'branded_content_private_conflict'), true)

    const disclosureMissing = validateOfficialTikTokPublish({
      mode: 'video',
      capabilities: { publish_direct: true },
      creatorInfo: info,
      mediaItems: [{ kind: 'video' }],
      tiktokOptions: {
        privacy_level: 'PUBLIC_TO_EVERYONE',
        commercial_content: true,
        music_usage_confirmed: true,
      },
    })
    assert.equal(disclosureMissing.valid, false)
    assert.equal(disclosureMissing.issues.some((i) => i.code === 'commercial_brand_required'), true)

    const tooLong = validateOfficialTikTokPublish({
      mode: 'video',
      capabilities: { publish_direct: true },
      creatorInfo: info,
      mediaItems: [{ kind: 'video' }],
      videoDurationSec: 240,
      tiktokOptions: { privacy_level: 'PUBLIC_TO_EVERYONE', music_usage_confirmed: true },
    })
    assert.equal(tooLong.valid, false)
    assert.equal(tooLong.issues.some((i) => i.code === 'video_exceeds_max_duration'), true)

    const photoWire = buildGatewayTikTokOptions({
      mode: 'image',
      creatorInfo: info,
      title: 'Photo Title',
      description: 'Photo Desc',
      photoCoverIndex: 0,
      isAigc: true,
      tiktokOptions: {
        privacy_level: 'PUBLIC_TO_EVERYONE',
        allow_comment: true,
        allow_duet: true,
        allow_stitch: true,
        music_usage_confirmed: true,
      },
    })
    assert.equal(photoWire.allow_duet, undefined)
    assert.equal(photoWire.allow_stitch, undefined)
    assert.equal(photoWire.photo_cover_index, 0)
    assert.equal(photoWire.is_aigc, true)

    assert.equal(classifyTikTokApiError({ message: 'access_token_invalid' }).requiresReconnect, true)
    assert.equal(classifyTikTokApiError({ message: 'rate_limit_exceeded' }).retryable, true)
  })

  it('degrades gracefully when seam is missing or unauthenticated and executes signed-header 4-step publish', async () => {
    const missing = createOfficialSocialService({ getOfficialSeam: () => null })
    assert.deepEqual(await missing.listAccounts(), { available: false, signedIn: false, accounts: [] })

    const signedOut = createOfficialSocialService({
      getOfficialSeam: () => ({
        listAccounts: async () => {
          const err = new Error('sign in')
          err.code = 'needs-omnimux'
          throw err
        },
      }),
    })
    assert.deepEqual(await signedOut.listAccounts(), { available: true, signedIn: false, accounts: [] })

    const dir = await mkdtemp(join(tmpdir(), 'omx-off-tt-'))
    try {
      const videoPath = join(dir, 'clip.mp4')
      await writeFile(videoPath, Buffer.from('mp4bytes'))
      const recordsStore = createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'records.json') } })
      let pollCount = 0
      const uploaded = []
      const seam = {
        listAccounts: async () => ({
          accounts: [{ id: '42', provider: 'tiktok_direct', platform: 'tiktok', username: 'studio', capabilities: { upload_draft: true, publish_direct: true } }],
        }),
        creatorInfo: async () => ({
          data: {
            creator_nickname: 'Studio',
            creator_username: 'studio',
            privacy_level_options: ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'],
            max_video_post_duration_sec: 300,
          },
        }),
        presignMedia: async (args) => {
          assert.equal(args.size_bytes, 8)
          return {
            data: {
              upload_url: 'https://storage.example/put',
              public_url: 'https://cdn.example/clip.mp4',
              upload_method: 'PUT',
              headers: { 'If-None-Match': '*' },
            },
          }
        },
        putPresignedMedia: async (args) => {
          uploaded.push(args)
          return { ok: true, status: 200 }
        },
        createPost: async (body, opts) => {
          assert.equal(opts.caller, 'ui')
          assert.deepEqual(body.account_ids, ['42'])
          assert.equal(body.tiktok_options.privacy_level, 'SELF_ONLY')
          return { data: { id: 777, status: 'PROCESSING_UPLOAD' } }
        },
        getPost: async () => {
          pollCount += 1
          return { data: { id: 777, tiktok_status: 'PUBLISH_COMPLETE', share_url: 'https://www.tiktok.com/@studio/video/777' } }
        },
      }
      const svc = createOfficialSocialService({ getOfficialSeam: () => seam })
      const listed = await svc.listAccounts()
      assert.equal(listed.accounts[0].id, 'official:tiktok_direct:42')
      assert.deepEqual(listed.accounts[0].capabilityBadges, ['basic_profile', 'inbox_draft', 'direct_post'])

      const rec = await recordsStore.create({
        platform: 'tiktok',
        mode: 'video',
        caption: 'demo',
        media: [{ sha256: 'a'.repeat(64), kind: 'video', fileName: 'clip.mp4', mimeType: 'video/mp4' }],
        tiktokOptions: { privacy_level: 'SELF_ONLY', music_usage_confirmed: true },
        accounts: listed.accounts,
      })
      const mediaStore = {
        openMediaPreview: async () => ({ absolutePath: videoPath, mimeType: 'video/mp4', fileName: 'clip.mp4' }),
      }
      const res = await svc.executePublish({
        record: rec,
        task: rec.tasks[0],
        account: listed.accounts[0],
        mediaStore,
        recordsStore,
        caller: 'ui',
        pollIntervalMs: 1,
      })
      assert.equal(uploaded.length, 1)
      assert.equal(uploaded[0].headers['If-None-Match'], '*')
      assert.equal(pollCount, 1)
      assert.equal(res.nextStatus, 'published')
      assert.equal(res.record.tasks[0].publishedUrl, 'https://www.tiktok.com/@studio/video/777')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('isolates official_api from consistency/risk, blocks mixed-channel publishes, and auto-detects localMatrixEnabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-off-iso-'))
    try {
      const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
      const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
      const recordsStore = createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'records.json') } })
      const riskController = createRiskController({ paths: { riskStateFile: join(dir, 'risk.json') } })
      const officialAccount = {
        id: 'official:tiktok_direct:1',
        remoteAccountId: '1',
        runtimeKind: 'official_api',
        platform: 'tiktok',
        handle: '@official',
        displayName: 'Official',
        status: 'active',
        loginState: 'logged_in',
        agent_usable: true,
        group: 'default',
      }
      const officialService = {
        isAvailable: () => true,
        isOfficialAccountId: (id) => String(id).startsWith('official:tiktok_direct:'),
        listAccounts: async () => ({ available: true, signedIn: true, accounts: [officialAccount] }),
      }

      assert.equal(evaluateAccountConsistency({ account: officialAccount }).level, 'pass')
      const matrix = evaluateMatrixConsistency({ accounts: [officialAccount] })
      assert.equal(matrix.collisionClusters.length, 0)
      const riskOv = await riskController.getOverview({ accounts: [officialAccount] })
      assert.equal(riskOv.accounts.length, 0)

      const fakeDriver = {
        getRuntimeStatus: async () => ({ agent: { installed: false }, core: { installed: false }, sidecar: { running: false, state: 'stopped' }, platform: {} }),
        listProfiles: async () => ({ profiles: [] }),
        listProxies: async () => ({ proxies: [] }),
      }
      const dispatcher = createSocialDispatcher({
        driver: fakeDriver,
        accountsStore,
        officialService,
        teamClient: { getStatus: async () => ({ connected: false }) },
        configStore,
        riskController,
      })

      const cleanOverview = await dispatcher.getOverview()
      assert.equal(cleanOverview.workspace.localMatrixEnabled, false)
      assert.equal(cleanOverview.accountStats.officialAccounts, 1)

      const updated = await dispatcher.updateWorkspaceSettings({ localMatrixEnabled: true })
      assert.equal(updated.workspace.localMatrixEnabled, true)

      await accountsStore.create({ platform: 'tiktok', handle: '@local_browser', runtimeKind: 'browser' })
      await dispatcher.updateWorkspaceSettings({ localMatrixEnabled: null })
      const upgradedOverview = await dispatcher.getOverview()
      assert.equal(upgradedOverview.workspace.localMatrixEnabled, true)

      const orchestrator = createPublishOrchestrator({
        accountsStore,
        officialService,
        driver: fakeDriver,
        mediaStore: { resolveMediaItems: async () => [] },
        recordsStore,
        riskController,
      })
      const localList = await accountsStore.list()
      await assert.rejects(
        () => orchestrator.createDraft({
          platform: 'tiktok',
          caption: 'mix',
          accountIds: [officialAccount.id, localList[0].id],
        }, { caller: 'ui' }),
        /cannot be mixed/i,
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('enforces agent_usable=false on official actions, marks poll failures uncertain, drops unsafe URLs, and routes retryTask officially', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-official-r1-'))
    try {
      const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
      const recordsStore = createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'records.json') } })
      const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
      let riskWriteSuccessCalls = 0
      const riskController = {
        getOverview: async () => ({ accounts: [], summary: {} }),
        recordWriteSuccess: async () => { riskWriteSuccessCalls += 1 },
      }
      const mediaFile = join(dir, 'video.mp4')
      await writeFile(mediaFile, Buffer.from('mp4-bytes'))
      const mediaStore = {
        openMediaPreview: async () => ({ absolutePath: mediaFile, fileName: 'video.mp4', mimeType: 'video/mp4' }),
        resolveMediaItems: async () => [{ sha256: 'a'.repeat(64), kind: 'video', fileName: 'video.mp4' }],
      }

      let agentUsableFlag = false
      let failGetPost = true
      let failCreatorInfo = false
      let failPublicUrl = false
      let createPostCalls = 0
      const seam = {
        listAccounts: async () => ({
          accounts: [
            {
              id: 202,
              username: 'guarded',
              display_name: 'Guarded',
              avatar_url: 'javascript:alert(1)',
              status: 'active',
              capabilities: { upload_draft: true, publish_direct: true },
              agent_usable: agentUsableFlag,
            },
            {
              id: 203,
              username: 'localavatar',
              avatar_url: '/omnimux/accounts/203/avatar',
              status: 'active',
              capabilities: { upload_draft: true, publish_direct: true },
              agent_usable: true,
            },
          ],
        }),
        disconnectAccount: async () => ({ ok: true }),
        creatorInfo: async () => {
          if (failCreatorInfo) throw new Error('access_token_invalid')
          return {
            creator_nickname: 'Guarded',
            creator_username: 'guarded',
            privacy_level_options: ['PUBLIC_TO_EVERYONE'],
            max_video_post_duration_sec: 300,
            can_post: true,
          }
        },
        presignMedia: async () => ({
          upload_url: 'https://r2.example.com/upload',
          public_url: failPublicUrl ? 'http://insecure.example.com/v.mp4' : 'https://cdn.example.com/v.mp4',
          headers: { 'If-None-Match': '*' },
        }),
        putPresignedMedia: async () => ({ ok: true }),
        createPost: async () => {
          createPostCalls += 1
          return { id: 'post_uncertain_1', tiktok_status: 'PROCESSING_UPLOAD' }
        },
        getPost: async () => {
          if (failGetPost) throw new Error('502 Bad Gateway')
          return { id: 'post_uncertain_1', tiktok_status: 'PUBLISH_COMPLETE', published_url: 'javascript:evil()' }
        },
      }
      const officialService = createOfficialSocialService({ getOfficialSeam: () => seam })
      const listed = await officialService.listAccounts()
      assert.equal(listed.accounts[0].avatarUrl, null)
      assert.equal(listed.accounts[1].avatarUrl, '/omnimux/accounts/203/avatar')

      const fakeDriver = {
        getRuntimeStatus: async () => ({ agent: { installed: false }, core: { installed: false }, sidecar: { running: false, state: 'stopped' }, platform: {} }),
        listProfiles: async () => ({ profiles: [] }),
        listProxies: async () => ({ proxies: [] }),
      }
      const dispatcher = createSocialDispatcher({
        driver: fakeDriver,
        accountsStore,
        officialService,
        teamClient: { getStatus: async () => ({ connected: false }) },
        configStore,
        riskController,
      })

      // Agent blocked when agent_usable=false on official account delete, probe_login, and unlisted actions
      await assert.rejects(() => dispatcher.manageAccount({ action: 'delete', accountId: 'official:tiktok_direct:202', confirm: true }, { caller: 'agent' }))
      await assert.rejects(() => dispatcher.manageAccount({ action: 'probe_login', accountId: 'official:tiktok_direct:202' }, { caller: 'agent' }))
      await assert.rejects(() => dispatcher.manageAccount({ action: 'unsupported_op', accountId: 'official:tiktok_direct:202' }, { caller: 'ui' }))

      // probe_login propagates creator_info failure instead of returning ok:true
      failCreatorInfo = true
      await assert.rejects(() => dispatcher.manageAccount({ action: 'probe_login', accountId: 'official:tiktok_direct:202' }, { caller: 'ui' }))
      failCreatorInfo = false

      // Unsafe public_url rejected before upload
      const rec = await recordsStore.create({
        platform: 'tiktok',
        runtimeKind: 'official_api',
        mode: 'video',
        caption: 'test',
        media: [{ sha256: 'a'.repeat(64), kind: 'video', fileName: 'video.mp4' }],
        tiktokOptions: { privacy_level: 'PUBLIC_TO_EVERYONE', music_usage_confirmed: true },
        accounts: [{ id: 'official:tiktok_direct:202', platform: 'tiktok', handle: '@guarded', runtimeKind: 'official_api' }],
      })
      failPublicUrl = true
      const badRes = await officialService.executePublish({
        record: rec,
        task: rec.tasks[0],
        account: listed.accounts[0],
        mediaStore,
        recordsStore,
        pollIntervalMs: 0,
        maxPollAttempts: 1,
      })
      assert.equal(badRes.nextStatus, 'failed')
      failPublicUrl = false

      // Transient getPost error after createPost -> uncertain with ambiguousAfterSubmit=true
      const pollErrRes = await officialService.executePublish({
        record: rec,
        task: rec.tasks[0],
        account: listed.accounts[0],
        mediaStore,
        recordsStore,
        pollIntervalMs: 0,
        maxPollAttempts: 2,
      })
      assert.equal(pollErrRes.nextStatus, 'uncertain')
      assert.equal(pollErrRes.record.tasks[0].ambiguousAfterSubmit, true)
      assert.equal(pollErrRes.record.tasks[0].remotePostId, 'post_uncertain_1')

      // Unsafe published_url dropped in favor of safe TikTok profile URL fallback
      failGetPost = false
      const doneRes = await officialService.executePublish({
        record: rec,
        task: rec.tasks[0],
        account: listed.accounts[0],
        mediaStore,
        recordsStore,
        pollIntervalMs: 0,
        maxPollAttempts: 2,
      })
      assert.equal(doneRes.nextStatus, 'published')
      assert.equal(doneRes.record.tasks[0].publishedUrl, 'https://www.tiktok.com/@guarded')

      // Agent blocked on resolveUncertain, deleteRecord, and cancelTask for official_api when agent_usable=false
      const orchestrator = createPublishOrchestrator({
        accountsStore,
        officialService,
        driver: fakeDriver,
        mediaStore,
        recordsStore,
        riskController,
      })
      await recordsStore.updateTask(rec.id, rec.tasks[0].id, { status: 'uncertain', ambiguousAfterSubmit: true })
      await assert.rejects(() => orchestrator.resolveUncertain({ recordId: rec.id, taskId: rec.tasks[0].id, resolution: 'confirmed_published', confirm: true, caller: 'agent' }))
      await assert.rejects(() => orchestrator.deleteRecord({ recordId: rec.id, confirm: true, caller: 'agent' }))
      await assert.rejects(() => orchestrator.cancelTask({ recordId: rec.id, taskId: rec.tasks[0].id, caller: 'agent' }))

      // resolveUncertain via UI succeeds without recording local riskController write success
      await orchestrator.resolveUncertain({ recordId: rec.id, taskId: rec.tasks[0].id, resolution: 'confirmed_published', confirm: true, caller: 'ui' })
      assert.equal(riskWriteSuccessCalls, 0)

      // retryTask on failed official_api task routes through official pipeline (not browser preflight)
      agentUsableFlag = true
      const callsBeforeRetry = createPostCalls
      await recordsStore.updateTask(rec.id, rec.tasks[0].id, { status: 'failed', ambiguousAfterSubmit: false })
      const retried = await orchestrator.retryTask({ recordId: rec.id, taskId: rec.tasks[0].id, caller: 'ui' })
      await orchestrator.dispose()
      assert.ok(retried)
      assert.equal(createPostCalls > callsBeforeRetry, true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('fails closed on official_api agent permission checks when lookup is signed out, errored, or missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-official-failclosed-'))
    try {
      const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
      const recordsStore = createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'records.json') } })
      const riskController = {
        getOverview: async () => ({ accounts: [], summary: {} }),
        recordWriteSuccess: async () => {},
      }
      const fakeDriver = {
        getRuntimeStatus: async () => ({ agent: { installed: false }, core: { installed: false }, sidecar: { running: false, state: 'stopped' }, platform: {} }),
        listProfiles: async () => ({ profiles: [] }),
        listProxies: async () => ({ proxies: [] }),
      }

      let listResponse = { available: true, signedIn: false, accounts: [] }
      const officialService = {
        isAvailable: () => true,
        isOfficialAccountId: (id) => String(id).startsWith('official:tiktok_direct:'),
        listAccounts: async () => listResponse,
      }
      const orchestrator = createPublishOrchestrator({
        accountsStore,
        officialService,
        driver: fakeDriver,
        mediaStore: { resolveMediaItems: async () => [] },
        recordsStore,
        riskController,
      })

      const rec = await recordsStore.create({
        platform: 'tiktok',
        runtimeKind: 'official_api',
        mode: 'video',
        caption: 'fail-closed check',
        media: [{ sha256: 'b'.repeat(64), kind: 'video', fileName: 'clip.mp4' }],
        tiktokOptions: { privacy_level: 'PUBLIC_TO_EVERYONE', music_usage_confirmed: true },
        accounts: [{ id: 'official:tiktok_direct:909', platform: 'tiktok', handle: '@fc', runtimeKind: 'official_api' }],
      })
      const taskId = rec.tasks[0].id
      const cases = [
        { response: { available: true, signedIn: false, accounts: [] }, expectedCode: 'needs-omnimux' },
        { response: { available: true, signedIn: true, accounts: [], error: 'gateway 503' }, expectedCode: 'runtime-unavailable' },
        { response: { available: true, signedIn: true, accounts: [] }, expectedCode: 'not-found' },
      ]

      for (const tc of cases) {
        listResponse = tc.response
        await recordsStore.updateTask(rec.id, taskId, { status: 'uncertain', ambiguousAfterSubmit: true })
        await assert.rejects(
          () => orchestrator.resolveUncertain({ recordId: rec.id, taskId, resolution: 'confirmed_published', confirm: true, caller: 'agent' }),
          (err) => err?.code === tc.expectedCode,
        )
        await assert.rejects(
          () => orchestrator.deleteRecord({ recordId: rec.id, confirm: true, caller: 'agent' }),
          (err) => err?.code === tc.expectedCode,
        )
        await assert.rejects(
          () => orchestrator.cancelTask({ recordId: rec.id, taskId, caller: 'agent' }),
          (err) => err?.code === tc.expectedCode,
        )

        await recordsStore.updateTask(rec.id, taskId, { status: 'failed', ambiguousAfterSubmit: false })
        await assert.rejects(
          () => orchestrator.schedulePublish({ recordId: rec.id, scheduledAt: Date.now() + 3_600_000, confirm: true, caller: 'agent' }),
          (err) => err?.code === tc.expectedCode,
        )
        await assert.rejects(
          () => orchestrator.retryTask({ recordId: rec.id, taskId, caller: 'agent' }),
          (err) => err?.code === tc.expectedCode,
        )
      }

      const noServiceOrchestrator = createPublishOrchestrator({
        accountsStore,
        officialService: null,
        driver: fakeDriver,
        mediaStore: { resolveMediaItems: async () => [] },
        recordsStore,
        riskController,
      })
      const legacyRec = await recordsStore.create({
        platform: 'tiktok',
        mode: 'video',
        caption: 'missing runtimeKind check',
        media: [{ sha256: 'c'.repeat(64), kind: 'video', fileName: 'clip.mp4' }],
        accounts: [{ id: 'official:tiktok_direct:910', platform: 'tiktok', handle: '@legacy' }],
      })
      const legacyTaskId = legacyRec.tasks[0].id
      await recordsStore.updateTask(legacyRec.id, legacyTaskId, { runtimeKind: null, status: 'uncertain', ambiguousAfterSubmit: true })
      await assert.rejects(
        () => noServiceOrchestrator.resolveUncertain({ recordId: legacyRec.id, taskId: legacyTaskId, resolution: 'confirmed_published', confirm: true, caller: 'agent' }),
        (err) => err?.code === 'runtime-unavailable',
      )
      await assert.rejects(
        () => noServiceOrchestrator.deleteRecord({ recordId: legacyRec.id, confirm: true, caller: 'agent' }),
        (err) => err?.code === 'runtime-unavailable',
      )
      await assert.rejects(
        () => noServiceOrchestrator.cancelTask({ recordId: legacyRec.id, taskId: legacyTaskId, caller: 'agent' }),
        (err) => err?.code === 'runtime-unavailable',
      )
      await recordsStore.updateTask(legacyRec.id, legacyTaskId, { status: 'failed', ambiguousAfterSubmit: false })
      await assert.rejects(
        () => noServiceOrchestrator.schedulePublish({ recordId: legacyRec.id, scheduledAt: Date.now() + 3_600_000, confirm: true, caller: 'agent' }),
        (err) => err?.code === 'runtime-unavailable',
      )
      await assert.rejects(
        () => noServiceOrchestrator.retryTask({ recordId: legacyRec.id, taskId: legacyTaskId, caller: 'agent' }),
        (err) => err?.code === 'runtime-unavailable',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps generic listAccounts and Matrix overview lazy, short-circuits excluded filters, and deduplicates/caches official fetches', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omx-official-lazy-'))
    try {
      let seamCalls = 0
      let shouldThrowTransient = false
      let remoteAccounts = [{
        id: '301',
        username: 'lazy_demo',
        display_name: 'Lazy Demo',
        status: 'active',
        capabilities: { upload_draft: true, publish_direct: true },
        agent_usable: true,
      }]
      let releaseFirst = null
      const seam = {
        listAccounts: async () => {
          seamCalls += 1
          if (shouldThrowTransient) {
            throw new Error('temporary gateway outage')
          }
          if (releaseFirst) {
            await releaseFirst
          }
          return { accounts: remoteAccounts.map((row) => ({ ...row })) }
        },
        disconnectAccount: async () => ({ success: true }),
        setAccountMeta: (_id, patch) => {
          remoteAccounts = remoteAccounts.map((row) => ({ ...row, ...patch }))
        },
      }
      const officialService = createOfficialSocialService({
        getOfficialSeam: () => seam,
        cacheTtlMs: 5_000,
      })

      // Filters excluding official TikTok accounts short-circuit with zero remote calls.
      assert.deepEqual((await officialService.listAccounts({ platform: 'x' })).accounts, [])
      assert.deepEqual((await officialService.listAccounts({ runtimeKind: 'browser' })).accounts, [])
      assert.deepEqual((await officialService.listAccounts({ runtimeKind: 'device' })).accounts, [])
      assert.equal(seamCalls, 0)

      // Concurrent calls share a single in-flight seam request.
      let resolveGate
      releaseFirst = new Promise((resolve) => { resolveGate = resolve })
      const p1 = officialService.listAccounts({ allowCache: true })
      const p2 = officialService.listAccounts({ allowCache: true })
      resolveGate()
      const [r1, r2] = await Promise.all([p1, p2])
      releaseFirst = null
      assert.equal(seamCalls, 1)
      assert.equal(r1.accounts.length, 1)
      assert.equal(r2.accounts.length, 1)

      // Sequential allowCache read hits TTL cache; forceRefresh bypasses cache.
      assert.equal((await officialService.listAccounts({ allowCache: true })).accounts.length, 1)
      assert.equal(seamCalls, 1)
      assert.equal((await officialService.listAccounts({ forceRefresh: true })).accounts.length, 1)
      assert.equal(seamCalls, 2)

      // Mutations invalidate cache so subsequent reads reflect updated state.
      await officialService.setAgentUsable({
        accountId: 'official:tiktok_direct:301',
        agentUsable: false,
        caller: 'ui',
      })
      assert.equal(seamCalls, 3)
      const cachedAfterMeta = await officialService.listAccounts({ allowCache: true })
      assert.equal(cachedAfterMeta.accounts.at(0)?.agent_usable, false)
      assert.equal(seamCalls, 3)

      await officialService.disconnectAccount({ accountId: 'official:tiktok_direct:301' })
      remoteAccounts = []
      const afterDisconnect = await officialService.listAccounts({ allowCache: true })
      assert.equal(seamCalls, 4)
      assert.equal(afterDisconnect.accounts.length, 0)

      // Transient errors are not cached so subsequent attempts retry immediately.
      officialService.invalidateAccountsCache()
      shouldThrowTransient = true
      const failed = await officialService.listAccounts({ allowCache: true })
      assert.equal(failed.error, 'temporary gateway outage')
      assert.equal(seamCalls, 5)
      shouldThrowTransient = false
      remoteAccounts = [{
        id: '302',
        username: 'recovered_demo',
        display_name: 'Recovered Demo',
        status: 'active',
        capabilities: { upload_draft: true, publish_direct: true },
        agent_usable: true,
      }]
      const recovered = await officialService.listAccounts({ allowCache: true })
      assert.equal(seamCalls, 6)
      assert.equal(recovered.accounts.length, 1)

      // Dispatcher-level contract: Clean Mode shares 1 call across overview + listAccounts;
      // default listAccounts and Matrix Mode overview trigger 0 remote calls.
      const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
      const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
      const fakeDriver = {
        getRuntimeStatus: async () => ({ agent: { installed: false }, core: { installed: false }, sidecar: { running: false, state: 'stopped' }, platform: {} }),
        listProfiles: async () => ({ profiles: [] }),
        listProxies: async () => ({ proxies: [] }),
      }
      const freshOfficial = createOfficialSocialService({
        getOfficialSeam: () => seam,
        cacheTtlMs: 5_000,
      })
      seamCalls = 0
      const dispatcher = createSocialDispatcher({
        driver: fakeDriver,
        accountsStore,
        officialService: freshOfficial,
        teamClient: { getStatus: async () => ({ connected: false }) },
        configStore,
        riskController: createRiskController({ paths: { riskStateFile: join(dir, 'risk.json') } }),
      })

      assert.equal((await dispatcher.listAccounts()).accounts.length, 0)
      assert.equal(seamCalls, 0)
      assert.equal((await dispatcher.listAccounts({ includeOfficial: true, platform: 'x' })).accounts.length, 0)
      assert.equal(seamCalls, 0)

      const cleanOverview = await dispatcher.getOverview()
      assert.equal(cleanOverview.workspace.localMatrixEnabled, false)
      assert.equal(cleanOverview.accountStats.officialAccounts, 1)
      assert.equal(seamCalls, 1)

      const cleanList = await dispatcher.listAccounts({ includeOfficial: true })
      assert.equal(cleanList.accounts.length, 1)
      assert.equal(seamCalls, 1)

      const officialOnly = await dispatcher.listAccounts({ runtimeKind: 'official_api' })
      assert.equal(officialOnly.accounts.length, 1)
      assert.equal(seamCalls, 1)

      await dispatcher.refreshOfficialAccounts()
      assert.equal(seamCalls, 2)

      await configStore.update({ localMatrixEnabled: true })
      const matrixOverview = await dispatcher.getOverview()
      assert.equal(matrixOverview.workspace.localMatrixEnabled, true)
      assert.equal(matrixOverview.workspace.officialSignedIn, true)
      assert.equal(seamCalls, 2)

      // Publish orchestrator skips official lookups for non-TikTok / purely local drafts and records.
      const localX = await accountsStore.create({ platform: 'x', handle: '@local_x', runtimeKind: 'browser' })
      const recordsStore = createPublishRecordsStore({ paths: { publishRecordsFile: join(dir, 'records-lazy.json') } })
      const lazyOrchestrator = createPublishOrchestrator({
        accountsStore,
        officialService: freshOfficial,
        driver: fakeDriver,
        mediaStore: { resolveMediaItems: async () => [] },
        recordsStore,
        riskController: createRiskController({ paths: { riskStateFile: join(dir, 'risk-lazy.json') } }),
      })
      const localDraft = await lazyOrchestrator.createDraft({
        platform: 'x',
        accountIds: [localX.id],
        caption: 'Local X draft',
        mode: 'text',
      }, { caller: 'ui' })
      assert.equal(seamCalls, 2)
      await lazyOrchestrator.deleteRecord({ recordId: localDraft.id, confirm: true, caller: 'agent' })
      assert.equal(seamCalls, 2)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
