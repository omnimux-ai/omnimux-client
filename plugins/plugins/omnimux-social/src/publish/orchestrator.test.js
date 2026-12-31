import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { ROUTE_PREFIX } from '../constants.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { SocialError } from '../errors.js'
import { createHttpHandler } from '../http-routes.js'
import { createRiskController } from '../risk/controller.js'
import { createMediaStore } from './media-store.js'
import { createPublishOrchestrator, isRetryableTask } from './orchestrator.js'
import { createPublishRecordsStore } from './records-store.js'

const dirs = []
async function makeFixture({ driverOverrides = {} } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-social-pub-test-'))
  dirs.push(dir)
  const paths = {
    accountsFile: join(dir, 'accounts.json'),
    mediaDir: join(dir, 'media'),
    publishRecordsFile: join(dir, 'publish-records.json'),
    riskStateFile: join(dir, 'risk-state.json'),
  }
  const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
  const riskController = createRiskController({ paths })
  const mediaStore = createMediaStore({ paths })
  const recordsStore = createPublishRecordsStore({ paths })

  const mockProfiles = [
    { id: 'prof_tt', name: 'TT US Profile', timezone: 'America/Los_Angeles', languages: ['en-US'], proxy_id: 'px_us' },
    { id: 'prof_tt_2', name: 'TT US Profile 2', timezone: 'America/Los_Angeles', languages: ['en-US'], proxy_id: 'px_us_2' },
  ]
  const mockProxies = [
    { id: 'px_us', name: 'US Residential', host: '198.51.100.8', port: 1080, last_country: 'US', last_ip: '198.51.100.8' },
    { id: 'px_us_2', name: 'US Residential 2', host: '198.51.100.9', port: 1080, last_country: 'US', last_ip: '198.51.100.9' },
  ]

  const driver = {
    listProfiles: async () => ({ profiles: mockProfiles }),
    listProxies: async () => ({ proxies: mockProxies }),
    openUrl: async ({ profileId, url }) => ({ ok: true, profileId, url }),
    readPage: async () => ({ url: 'https://www.tiktok.com/tiktokstudio/upload?from=webapp', title: 'TikTok Studio', text: 'Select video' }),
    injectTikTokDraft: async () => ({ ok: true, message: 'Draft injected' }),
    submitTikTokPublish: async () => ({ confirmed: true, publishedUrl: 'https://www.tiktok.com/@studio/video/123456' }),
    ...driverOverrides,
  }

  const orchestrator = createPublishOrchestrator({
    accountsStore,
    driver,
    mediaStore,
    recordsStore,
    riskController,
  })

  return { dir, accountsStore, riskController, mediaStore, recordsStore, orchestrator, driver }
}

after(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
})

describe('PublishOrchestrator, MediaStore, and TikTokAdapter safety gates', () => {
  it('keeps both drafts when HTTP and Agent create through the shared publish service concurrently', async () => {
    const { accountsStore, orchestrator } = await makeFixture()
    const account = await accountsStore.create({ platform: 'tiktok', handle: '@tt_studio', profileId: 'prof_tt' })
    await accountsStore.update(account.id, { agent_usable: true }, { caller: 'ui' })
    const dispatcher = createSocialDispatcher({ accountsStore, publishOrchestrator: orchestrator })
    const http = createHttpHandler(dispatcher)
    const url = `${ROUTE_PREFIX}/publish/records`
    const input = { platform: 'tiktok', accountIds: [account.id] }
    const [ui, agent] = await Promise.all([
      http.dispatch({ method: 'POST', url, body: { ...input, title: 'UI draft' } }),
      dispatcher.managePublish({ ...input, action: 'create_draft', title: 'Agent draft' }, { caller: 'agent' }),
    ])

    assert.equal(ui.status, 200)
    assert.equal(agent.ok, true)
    const listed = await http.dispatch({ method: 'GET', url })
    assert.deepEqual(
      listed.body.records.map((record) => record.id).sort(),
      [ui.body.record.id, agent.record.id].sort(),
    )
  })

  it('shares the write order across stores on the same file and continues after a rejected mutation', async () => {
    const { dir, recordsStore } = await makeFixture()
    const otherStore = createPublishRecordsStore({ paths: { publishRecordsFile: `${dir}/./publish-records.json` } })
    const input = { platform: 'tiktok', accounts: [{ id: 'account', platform: 'tiktok', handle: '@fixture' }] }
    const keep = await recordsStore.create({ ...input, title: 'Retained draft' })
    const discard = await recordsStore.create({ ...input, title: 'Removed draft' })
    const [updated, rejected, removed, created] = await Promise.allSettled([
      recordsStore.updateTask(keep.id, keep.tasks[0].id, { status: 'awaiting_confirm' }),
      otherStore.remove('missing-record'),
      otherStore.remove(discard.id),
      recordsStore.create({ ...input, title: 'New draft' }),
    ])

    assert.equal(updated.status, 'fulfilled')
    assert.equal(rejected.status, 'rejected')
    assert.equal(rejected.reason.code, 'not-found')
    assert.equal(removed.status, 'fulfilled')
    assert.equal(created.status, 'fulfilled')
    const rows = await otherStore.list()
    assert.deepEqual(rows.map((record) => record.id).sort(), [keep.id, created.value.id].sort())
    assert.equal(rows.find((record) => record.id === keep.id).tasks[0].status, 'awaiting_confirm')
  })

  it('stages content-addressed media by SHA-256 and blocks symlinks', async () => {
    const { dir, mediaStore } = await makeFixture()
    const videoFile = join(dir, 'clip.mp4')
    await writeFile(videoFile, Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(12)]))
    const staged1 = await mediaStore.stageMedia({ sourcePath: videoFile })
    const staged2 = await mediaStore.stageMedia({ sourcePath: videoFile })
    assert.equal(staged1.sha256, staged2.sha256)
    assert.equal(staged1.kind, 'video')
    assert.ok(staged1.objectPath.startsWith(join(dir, 'media', 'objects')))

    const linkPath = join(dir, 'evil.mp4')
    await symlink(videoFile, linkPath)
    await assert.rejects(
      () => mediaStore.stageMedia({ sourcePath: linkPath }),
      (err) => err instanceof SocialError && err.code === 'media-invalid',
    )

    // B5 regression: reject traversal (..) and relative paths
    await assert.rejects(
      () => mediaStore.stageMedia({ sourcePath: `${dir}/../clip.mp4` }),
      (err) => err instanceof SocialError && err.code === 'invalid-path',
    )
    await assert.rejects(
      () => mediaStore.stageMedia({ sourcePath: 'relative/clip.mp4' }),
      (err) => err instanceof SocialError && err.code === 'invalid-path',
    )
  })

  it('completes 4-stage TikTok publish lifecycle while blocking AI when agent_usable=false', async () => {
    const { accountsStore, orchestrator } = await makeFixture()
    const acc = await accountsStore.create({
      platform: 'tiktok',
      handle: '@tt_studio',
      profileId: 'prof_tt',
      proxyId: 'px_us',
      agent_usable: false,
    })

    // Agent caller is blocked when agent_usable is false
    await assert.rejects(
      () => orchestrator.createDraft({ platform: 'tiktok', title: 'Video 1', caption: 'Hello', accountIds: [acc.id] }, { caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'account-not-usable',
    )

    // UI Owner creates draft and toggles agent_usable=true
    await accountsStore.update(acc.id, { agent_usable: true }, { caller: 'ui' })
    const draft = await orchestrator.createDraft({
      platform: 'tiktok',
      title: 'Campaign Clip',
      caption: 'Launch day #demo',
      accountIds: [acc.id],
    }, { caller: 'agent' })
    assert.equal(draft.status, 'draft')

    const pre = await orchestrator.runPreflight({ recordId: draft.id, caller: 'agent' })
    assert.equal(pre.status, 'preflight')

    const inj = await orchestrator.injectDraft({ recordId: draft.id, caller: 'agent' })
    assert.equal(inj.status, 'awaiting_confirm')

    // confirm: true required for single-click submit
    await assert.rejects(
      () => orchestrator.confirmPublish({ recordId: draft.id, confirm: false, caller: 'agent' }),
      (err) => err instanceof SocialError && err.code === 'confirmation-required',
    )

    const done = await orchestrator.confirmPublish({ recordId: draft.id, confirm: true, caller: 'agent' })
    assert.equal(done.status, 'published')
    assert.equal(done.tasks[0].publishedUrl, 'https://www.tiktok.com/@studio/video/123456')
    assert.equal(isRetryableTask(done.tasks[0]), false)
  })

  it('locks post-click ambiguous submissions into uncertain (isRetryableTask=false), rejects blind retry, and halts cleanly on CAPTCHA/2FA without bypass', async () => {
    const { accountsStore, orchestrator } = await makeFixture({
      driverOverrides: {
        readPage: async () => ({
          url: 'https://www.tiktok.com/tiktokstudio/upload?from=webapp',
          title: 'TikTok Studio',
          text: 'Select video',
        }),
        submitTikTokPublish: async () => {
          const err = new Error('Network interrupted after click')
          err.clickDispatched = true
          throw err
        },
      },
    })

    const acc = await accountsStore.create({
      platform: 'tiktok',
      handle: '@tt_uncertain',
      profileId: 'prof_tt',
      proxyId: 'px_us',
    })
    const rec = await orchestrator.createDraft({ platform: 'tiktok', title: 'Ambiguous Post', accountIds: [acc.id] }, { caller: 'ui' })
    await orchestrator.runPreflight({ recordId: rec.id, caller: 'ui' })
    await orchestrator.injectDraft({ recordId: rec.id, caller: 'ui' })
    const afterSubmit = await orchestrator.confirmPublish({ recordId: rec.id, confirm: true, caller: 'ui' })
    const uncertainTask = afterSubmit.tasks[0]

    assert.equal(uncertainTask.status, 'uncertain')
    assert.equal(isRetryableTask({ status: 'uncertain' }), false)
    assert.equal(isRetryableTask(uncertainTask), false)

    // Blind retry MUST be rejected
    await assert.rejects(
      () => orchestrator.retryTask({ recordId: rec.id, taskId: uncertainTask.id, caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'uncertain-locked',
    )

    // Human verifies studio outcome -> requires confirm: true
    const resolved = await orchestrator.resolveUncertain({
      recordId: rec.id,
      taskId: uncertainTask.id,
      resolution: 'confirmed_published',
      reason: 'Confirmed live in TikTok Studio',
      confirm: true,
    })
    assert.equal(resolved.status, 'published')

    // Separate fixture: CAPTCHA/2FA challenge triggers needs_human_auth without attempting bypass
    const authFx = await makeFixture({
      driverOverrides: {
        readPage: async () => ({
          url: 'https://www.tiktok.com/login',
          title: 'Log in | TikTok',
          text: 'Verify you are human with captcha puzzle',
        }),
      },
    })
    const accAuth = await authFx.accountsStore.create({
      platform: 'tiktok',
      handle: '@tt_auth',
      profileId: 'prof_tt',
      proxyId: 'px_us',
    })
    const authRec = await authFx.orchestrator.createDraft({ platform: 'tiktok', title: 'Auth Needed', accountIds: [accAuth.id] }, { caller: 'ui' })
    const authPre = await authFx.orchestrator.runPreflight({ recordId: authRec.id, caller: 'ui' })
    assert.equal(authPre.status, 'needs_human_auth')
  })

  it('preserves already published sibling tasks on record-level preflight (B3) and recovers from pre-click readPage throw without stranding submitting (B4)', async () => {
    // B3 regression: multi-account publish record with one published task + one draft task
    const fx = await makeFixture()
    const aDone = await fx.accountsStore.create({ platform: 'tiktok', handle: '@done_acc', profileId: 'prof_tt', proxyId: 'px_us' })
    const aPend = await fx.accountsStore.create({ platform: 'tiktok', handle: '@pend_acc', profileId: 'prof_tt_2', proxyId: 'px_us_2' })
    const multi = await fx.orchestrator.createDraft({ platform: 'tiktok', title: 'Multi', accountIds: [aDone.id, aPend.id] }, { caller: 'ui' })
    const tDone = multi.tasks[0]
    const tPend = multi.tasks[1]

    await fx.orchestrator.runPreflight({ recordId: multi.id, taskId: tDone.id, caller: 'ui' })
    await fx.orchestrator.injectDraft({ recordId: multi.id, taskId: tDone.id, caller: 'ui' })
    const afterDone = await fx.orchestrator.confirmPublish({ recordId: multi.id, taskId: tDone.id, confirm: true, caller: 'ui' })
    assert.equal(afterDone.tasks.find((t) => t.id === tDone.id).status, 'published')

    // Record-level runPreflight (no taskId) must NOT overwrite tDone from 'published' back to 'preflight'
    const afterBulkPre = await fx.orchestrator.runPreflight({ recordId: multi.id, caller: 'ui' })
    assert.equal(afterBulkPre.tasks.find((t) => t.id === tDone.id).status, 'published')
    assert.equal(afterBulkPre.tasks.find((t) => t.id === tPend.id).status, 'preflight')

    // B4 regression: readPage throwing inside submitDraft transitions cleanly to 'failed', never stranded in 'submitting'
    let failSubmitRead = false
    const errFx = await makeFixture({
      driverOverrides: {
        readPage: async () => {
          if (failSubmitRead) throw new Error('IPC socket reset before click')
          return { url: 'https://www.tiktok.com/tiktokstudio/upload?from=webapp', title: 'TikTok Studio', text: 'Select video' }
        },
      },
    })
    const accErr = await errFx.accountsStore.create({ platform: 'tiktok', handle: '@err_acc', profileId: 'prof_tt', proxyId: 'px_us' })
    const recErr = await errFx.orchestrator.createDraft({ platform: 'tiktok', title: 'PreClickThrow', accountIds: [accErr.id] }, { caller: 'ui' })
    await errFx.orchestrator.runPreflight({ recordId: recErr.id, caller: 'ui' })
    await errFx.orchestrator.injectDraft({ recordId: recErr.id, caller: 'ui' })
    failSubmitRead = true
    const afterThrow = await errFx.orchestrator.confirmPublish({ recordId: recErr.id, confirm: true, caller: 'ui' })
    assert.equal(afterThrow.tasks[0].status, 'failed')
    assert.equal(isRetryableTask(afterThrow.tasks[0]), true)

    // B4 regression: post-click needsHumanAuth resolves to 'uncertain' instead of unrecoverable deadlock
    const postAuthFx = await makeFixture({
      driverOverrides: {
        submitTikTokPublish: async () => ({ clickDispatched: true, needsHumanAuth: true, message: 'CAPTCHA after click' }),
      },
    })
    const accPost = await postAuthFx.accountsStore.create({ platform: 'tiktok', handle: '@post_auth', profileId: 'prof_tt', proxyId: 'px_us' })
    const recPost = await postAuthFx.orchestrator.createDraft({ platform: 'tiktok', title: 'PostClickAuth', accountIds: [accPost.id] }, { caller: 'ui' })
    await postAuthFx.orchestrator.runPreflight({ recordId: recPost.id, caller: 'ui' })
    await postAuthFx.orchestrator.injectDraft({ recordId: recPost.id, caller: 'ui' })
    const resPost = await postAuthFx.orchestrator.confirmPublish({ recordId: recPost.id, confirm: true, caller: 'ui' })
    assert.equal(resPost.tasks[0].status, 'uncertain')
    assert.equal(isRetryableTask(resPost.tasks[0]), false)
  })

  it('executes single-call publishNow in headless background mode, enforces confirm & uncertain lock, and auto-closes container only when not awaiting human auth', async () => {
    const launchedBackground = []
    const stoppedProfiles = []
    const fx = await makeFixture({
      driverOverrides: {
        openUrl: async ({ profileId, url, background }) => {
          launchedBackground.push({ profileId, url, background })
          return { ok: true, profileId, url }
        },
        stopProfile: async ({ id }) => {
          stoppedProfiles.push(id)
          return { ok: true }
        },
      },
    })
    const acc = await fx.accountsStore.create({ platform: 'tiktok', handle: '@tiktok_demo', profileId: 'prof_tt', proxyId: 'px_us' })

    // 1. confirm !== true rejected cleanly
    await assert.rejects(
      () => fx.orchestrator.publishNow({ platform: 'tiktok', title: 'Headless', accountIds: [acc.id], confirm: false, caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'confirmation-required',
    )

    // 2. Full one-shot headless background flow succeeds & auto-closes browser
    const done = await fx.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'Headless Test',
      caption: 'Live test #omnimux',
      visibility: 'private',
      headless: true,
      autoClose: true,
      accountIds: [acc.id],
      confirm: true,
      caller: 'ui',
    })
    assert.equal(done.status, 'published')
    assert.equal(done.visibility, 'private')
    assert.equal(done.headless, true)
    assert.ok(launchedBackground.every((call) => call.background === true))
    assert.deepEqual(stoppedProfiles, ['prof_tt'])

    // 3. When CAPTCHA/login gate triggers during preflight, stopProfile MUST NOT auto-close (keeps window for human auth)
    const stoppedAuth = []
    const authFx = await makeFixture({
      driverOverrides: {
        readPage: async () => ({ url: 'https://www.tiktok.com/verify', title: 'Captcha', text: 'Verify you are human' }),
        stopProfile: async ({ id }) => { stoppedAuth.push(id); return { ok: true } },
      },
    })
    const authAcc = await authFx.accountsStore.create({ platform: 'tiktok', handle: '@auth_tt', profileId: 'prof_tt', proxyId: 'px_us' })
    const authRes = await authFx.orchestrator.publishNow({
      platform: 'tiktok',
      title: 'Auth Halt',
      accountIds: [authAcc.id],
      confirm: true,
      caller: 'ui',
    })
    assert.equal(authRes.status, 'needs_human_auth')
    assert.equal(stoppedAuth.length, 0)

    // 4. urlHint uses adapter domain (xiaohongshu.com), and browser_assisted (injected: false) pauses cleanly at awaiting_confirm without stopProfile or fake submit
    const seenHints = []
    const stoppedAssisted = []
    let submitCalled = false
    const assistedFx = await makeFixture({
      driverOverrides: {
        openCdpPage: async ({ urlHint }) => {
          seenHints.push(urlHint)
          return null
        },
        readPage: async () => ({ url: 'https://creator.xiaohongshu.com/publish/publish', title: 'XHS', text: '发布' }),
        stopProfile: async ({ id }) => { stoppedAssisted.push(id); return { ok: true } },
      },
    })
    assistedFx.orchestrator.adapters.get('xhs').submitDraft = async () => {
      submitCalled = true
      return { ok: true, status: 'published' }
    }
    const xhsAcc = await assistedFx.accountsStore.create({ platform: 'xhs', handle: '@xhs_acc', profileId: 'prof_tt', proxyId: 'px_us' })
    const assistedRes = await assistedFx.orchestrator.publishNow({
      platform: 'xhs',
      title: 'Assisted Pause',
      accountIds: [xhsAcc.id],
      confirm: true,
      caller: 'ui',
    })
    assert.deepEqual(seenHints, ['creator.xiaohongshu.com'])
    assert.equal(assistedRes.status, 'awaiting_confirm')
    assert.equal(submitCalled, false)
    assert.equal(stoppedAssisted.length, 0)
  })

  it('persists video coverMode and cover via coverHash/coverPath, omits cover outside video mode, and rejects non-image covers', async () => {
    const fx = await makeFixture()
    const acc = await fx.accountsStore.create({ platform: 'douyin', handle: '@dy_cov', profileId: 'prof_tt', proxyId: 'px_us' })
    const fakeMp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00])
    const vidStaged = await fx.mediaStore.stageMediaBytes({ bytes: fakeMp4, fileName: 'clip.mp4' })
    const covStaged = await fx.mediaStore.stageMediaBytes({ bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), fileName: 'cover.png' })
    const localCoverPath = join(fx.dir, 'local-cover.jpg')
    await writeFile(localCoverPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))

    // 1. Video mode persists coverMode & cover resolved via coverHash
    const recHash = await fx.orchestrator.createDraft({
      platform: 'douyin',
      mode: 'video',
      title: 'Covered By Hash',
      visibility: 'public',
      accountIds: [acc.id],
      mediaHashes: [vidStaged.sha256],
      coverMode: 'custom',
      coverHash: covStaged.sha256,
    }, { caller: 'ui' })
    assert.equal(recHash.coverMode, 'custom')
    assert.equal(recHash.cover?.sha256, covStaged.sha256)
    assert.equal(recHash.cover?.kind, 'image')

    const fetched = await fx.orchestrator.getRecord(recHash.id)
    assert.equal(fetched.coverMode, 'custom')
    assert.equal(fetched.cover?.sha256, covStaged.sha256)

    // 2. Video mode persists cover resolved via coverPath & publishNow passes cover fields
    const recNow = await fx.orchestrator.publishNow({
      platform: 'douyin',
      mode: 'video',
      title: 'Covered By Path',
      visibility: 'public',
      accountIds: [acc.id],
      mediaHashes: [vidStaged.sha256],
      coverMode: 'default',
      coverPath: localCoverPath,
      confirm: true,
      caller: 'ui',
    })
    assert.equal(recNow.coverMode, 'default')
    assert.equal(recNow.cover?.kind, 'image')

    // 3. Image / text modes ignore cover fields and default coverMode
    const recImg = await fx.orchestrator.createDraft({
      platform: 'douyin',
      mode: 'image',
      title: 'Image Post',
      accountIds: [acc.id],
      mediaHashes: [covStaged.sha256],
      coverMode: 'custom',
      coverHash: covStaged.sha256,
    }, { caller: 'ui' })
    assert.equal(recImg.coverMode, 'default')
    assert.equal(recImg.cover, null)

    // 4. Rejects non-image coverHash & coverPath with SocialError(media-invalid)
    await assert.rejects(
      () => fx.orchestrator.createDraft({
        platform: 'douyin',
        mode: 'video',
        title: 'Bad Cover Hash',
        accountIds: [acc.id],
        mediaHashes: [vidStaged.sha256],
        coverMode: 'custom',
        coverHash: vidStaged.sha256,
      }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'media-invalid',
    )

    const localVideoPath = join(fx.dir, 'not-an-image.mp4')
    await writeFile(localVideoPath, fakeMp4)
    await assert.rejects(
      () => fx.orchestrator.createDraft({
        platform: 'douyin',
        mode: 'video',
        title: 'Bad Cover Path',
        accountIds: [acc.id],
        mediaHashes: [vidStaged.sha256],
        coverMode: 'custom',
        coverPath: localVideoPath,
      }, { caller: 'ui' }),
      (err) => err instanceof SocialError && err.code === 'media-invalid',
    )
  })

  it('emits de-identified omnimux:funnel events on publishNow and resolveUncertain and survives throwing hubEvents', async () => {
    const emitted = []
    let shouldThrow = false
    const dir = await mkdtemp(join(tmpdir(), 'omx-social-funnel-test-'))
    dirs.push(dir)
    const paths = {
      accountsFile: join(dir, 'accounts.json'),
      mediaDir: join(dir, 'media'),
      publishRecordsFile: join(dir, 'publish-records.json'),
      riskStateFile: join(dir, 'risk-state.json'),
    }
    const accountsStore = createAccountsStore({ accountsFile: paths.accountsFile })
    const riskController = createRiskController({ paths })
    const mediaStore = createMediaStore({ paths })
    const recordsStore = createPublishRecordsStore({ paths })
    const driver = {
      listProfiles: async () => ({ profiles: [{ id: 'prof_tt', name: 'TT', timezone: 'America/Los_Angeles', languages: ['en-US'], proxy_id: 'px_us' }] }),
      listProxies: async () => ({ proxies: [{ id: 'px_us', name: 'US', host: '198.51.100.8', port: 1080, last_country: 'US', last_ip: '198.51.100.8' }] }),
      openUrl: async () => ({ ok: true }),
      readPage: async () => ({ url: 'https://www.tiktok.com/tiktokstudio/upload?from=webapp', title: 'TikTok Studio', text: 'Select video' }),
      injectTikTokDraft: async () => ({ ok: true, message: 'Draft injected' }),
      submitTikTokPublish: async () => ({ confirmed: true, publishedUrl: 'https://www.tiktok.com/@studio/video/999' }),
    }
    const orchestrator = createPublishOrchestrator({
      accountsStore,
      driver,
      mediaStore,
      recordsStore,
      riskController,
      getHubEvents: () => ({
        emit(event) {
          if (shouldThrow) throw new Error('hubEvents offline')
          emitted.push(event)
        },
      }),
    })

    const acc = await accountsStore.create({ platform: 'tiktok', handle: '@private_handle', profileId: 'prof_tt' })
    const videoFile = join(dir, 'funnel.mp4')
    await writeFile(videoFile, Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(12)]))
    const staged = await mediaStore.stageMedia({ sourcePath: videoFile })

    const rec = await orchestrator.publishNow({
      platform: 'tiktok',
      mode: 'video',
      title: 'Secret Campaign Title',
      caption: 'Secret Caption Text',
      accountIds: [acc.id],
      mediaHashes: [staged.sha256],
      confirm: true,
      caller: 'ui',
    })
    assert.equal(rec.tasks[0].status, 'published')
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0].type, 'omnimux:funnel')
    assert.equal(emitted[0].payload.event, 'funnel-social-publish')
    assert.equal(emitted[0].payload.platform, 'tiktok')
    assert.equal(emitted[0].payload.status, 'published')
    assert.equal(emitted[0].payload.trigger, 'manual')
    for (const forbidden of ['title', 'caption', 'accountId', 'handle', 'private_handle', 'Secret']) {
      assert.ok(!JSON.stringify(emitted[0]).includes(forbidden), `unexpected PII leak: ${forbidden}`)
    }

    // Resolution emits funnel-social-resolution (separate from automated attempts).
    const resRec = await recordsStore.create({
      platform: 'tiktok',
      title: 'Uncertain Resolution Check',
      accounts: [{ id: acc.id, platform: 'tiktok', handle: acc.handle }],
    })
    await recordsStore.updateTask(resRec.id, resRec.tasks[0].id, { status: 'uncertain', ambiguousAfterSubmit: true })
    await orchestrator.resolveUncertain({
      recordId: resRec.id,
      taskId: resRec.tasks[0].id,
      resolution: 'confirmed_published',
      confirm: true,
      caller: 'ui',
    })
    assert.equal(emitted.length, 2)
    assert.deepEqual(emitted[1], {
      type: 'omnimux:funnel',
      payload: {
        event: 'funnel-social-resolution',
        platform: 'tiktok',
        publishAction: 'publish',
        resolution: 'confirmed_published',
        trigger: 'manual',
      },
    })

    // Throwing hubEvents must never break publish or resolveUncertain.
    const uncertainRec = await recordsStore.create({
      platform: 'tiktok',
      title: 'Uncertain Title',
      accounts: [{ id: acc.id, platform: 'tiktok', handle: acc.handle }],
    })
    await recordsStore.updateTask(uncertainRec.id, uncertainRec.tasks[0].id, { status: 'uncertain', ambiguousAfterSubmit: true })
    shouldThrow = true
    const resolved = await orchestrator.resolveUncertain({
      recordId: uncertainRec.id,
      taskId: uncertainRec.tasks[0].id,
      resolution: 'confirmed_published',
      confirm: true,
      caller: 'ui',
    })
    assert.equal(resolved.tasks[0].status, 'published')
  })
})
