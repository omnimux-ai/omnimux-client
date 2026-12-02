import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { SocialError } from '../errors.js'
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

  const mockProfiles = [{ id: 'prof_tt', name: 'TT US Profile', timezone: 'America/Los_Angeles', languages: ['en-US'], proxy_id: 'px_us' }]
  const mockProxies = [{ id: 'px_us', name: 'US Residential', host: '198.51.100.8', port: 1080, last_country: 'US', last_ip: '198.51.100.8' }]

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
  it('stages content-addressed media by SHA-256 and blocks symlinks', async () => {
    const { dir, mediaStore } = await makeFixture()
    const videoFile = join(dir, 'clip.mp4')
    await writeFile(videoFile, Buffer.from('fake-mp4-header-bytes-1234'))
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
  })

  it('completes 4-stage TikTok publish lifecycle while blocking AI when agent_usable=false', async () => {
    const { accountsStore, orchestrator } = await makeFixture()
    const acc = await accountsStore.create({
      platform: 'tiktok',
      handle: '@tt_studio',
      profileId: 'prof_tt',
      proxyId: 'px_us',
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
})
