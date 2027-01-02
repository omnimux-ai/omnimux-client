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
})
