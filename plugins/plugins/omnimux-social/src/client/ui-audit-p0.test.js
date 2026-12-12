import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildAnalyticsCsv, buildTopPostsCsv } from './analytics/csv.js'
import { en, zh } from './locales.js'
import { isMediaCompatibleWithMode, withVideoThumbnailTimeHint } from './publish-capabilities.js'
import {
  createEmptyBatchDraft,
  isPublishDraftDirty,
  reconcileDraftForAccounts,
  resolveBatchCapabilities,
  validateAccountDraft,
} from './publish-draft-state.js'
import { STYLES } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))

describe('omnimux-social Wave 1 UI Audit P0/P1 pure & contract regressions', () => {
  it('enforces media requirements by mode and eliminates false missing_content blocks when valid media exists', () => {
    const tt = { id: 'acc_tt', platform: 'tiktok', status: 'active' }
    const xAcc = { id: 'acc_x', platform: 'x', status: 'active' }

    const noMediaVideo = validateAccountDraft(tt, { ...createEmptyBatchDraft('tiktok'), mode: 'video', title: 'Clip Title', caption: 'Ready copy', mediaItems: [] })
    assert.equal(noMediaVideo.valid, false)
    assert.ok(noMediaVideo.issues.includes('missing_video'))
    assert.equal(noMediaVideo.issues.includes('missing_content'), false)

    const validVideo = validateAccountDraft(tt, {
      ...createEmptyBatchDraft('tiktok'),
      mode: 'video',
      title: 'Clip Title',
      caption: 'Ready copy',
      mediaItems: [{ sha256: 'a'.repeat(64), kind: 'video', mimeType: 'video/mp4', fileName: 'demo.mp4' }],
    })
    assert.equal(validVideo.valid, true)
    assert.deepEqual(validVideo.issues, [])

    const noMediaImage = validateAccountDraft(tt, { ...createEmptyBatchDraft('tiktok'), mode: 'image', title: 'Photo Post', mediaItems: [] })
    assert.equal(noMediaImage.valid, false)
    assert.ok(noMediaImage.issues.includes('missing_image'))

    const textOnlyX = validateAccountDraft(xAcc, { ...createEmptyBatchDraft('x'), mode: 'text', caption: 'Thread launch update', mediaItems: [] })
    assert.equal(textOnlyX.valid, true)
    assert.deepEqual(textOnlyX.issues, [])
  })

  it('resolveBatchCapabilities accounts for per-account overrides and reconcileDraftForAccounts preserves media safely', () => {
    const accounts = [
      { id: 'acc_tt', platform: 'tiktok', status: 'active' },
      { id: 'acc_yt', platform: 'youtube', status: 'active' },
    ]
    // Without override, batch mode image is unsupported on youtube
    const rawCaps = resolveBatchCapabilities(accounts, 'image')
    assert.equal(rawCaps.incompatibleModeAccounts.length, 1)
    assert.equal(rawCaps.incompatibleModeAccounts[0].id, 'acc_yt')

    // With per-account override resolving acc_yt to video, contradictory batch mismatch clears
    const resolvedCaps = resolveBatchCapabilities(accounts, 'image', { acc_yt: { mode: 'video' } })
    assert.equal(resolvedCaps.incompatibleModeAccounts.length, 0)

    const stagedVideo = { sha256: 'v'.repeat(64), kind: 'video', mimeType: 'video/mp4', fileName: 'clip.mp4' }
    const reconciled = reconcileDraftForAccounts(
      [{ id: 'acc_xhs', platform: 'xhs', status: 'active' }],
      { mode: 'video', title: 'Keep me', caption: 'Keep caption', tags: ['tag1'], visibility: 'unlisted', headless: true, mediaItems: [stagedVideo] },
      { acc_yt: { mode: 'video' } },
    )
    assert.equal(reconciled.batchDraft.mediaItems.length, 1)
    assert.equal(reconciled.batchDraft.visibility, 'public')
    assert.equal(reconciled.accountOverrides.acc_yt, undefined)

    assert.equal(isMediaCompatibleWithMode(stagedVideo, 'video'), true)
    assert.equal(withVideoThumbnailTimeHint('https://example.com/clip.mp4'), 'https://example.com/clip.mp4#t=0.1')
    assert.equal(withVideoThumbnailTimeHint('data:video/mp4;base64,AAAA'), 'data:video/mp4;base64,AAAA')

    assert.equal(isPublishDraftDirty({
      batchDraft: { ...createEmptyBatchDraft('tiktok'), title: 'Unsaved headline' },
      accountOverrides: {},
      selectedAccountIds: ['acc_tt'],
      editingRecordId: null,
      initialSnapshot: null,
    }), true)
  })

  it('exports raw unformatted numeric CSV values matching active table sort without # comment lines', () => {
    const dashboard = {
      platformBreakdown: [
        { platform: 'tiktok', label: 'TikTok', accountCount: 2, followers: 15400, postsCount: 4, views: 25600, likes: 1800, comments: 120, shares: 95, collects: 40, engagementRate: 0.08125 },
      ],
      topPosts: [
        { postId: 'p2', title: '=SUM(A1)', platform: 'youtube', accountHandle: '@yt', publishedAt: '2026-12-01', views: 500, likes: 50, comments: 5, shares: 2, collects: 1, engagementRate: 0.116 },
        { postId: 'p1', title: 'High Reach Clip', platform: 'tiktok', accountHandle: '@tt', publishedAt: '2026-12-02', views: 15400, likes: 1200, comments: 80, shares: 45, collects: 30, engagementRate: 0.088 },
      ],
    }
    const sortedPosts = [...dashboard.topPosts].sort((a, b) => b.views - a.views)
    const csv = buildAnalyticsCsv(dashboard, { sortedPosts })
    assert.equal(csv.includes('#'), false, 'CSV must omit # metadata comment lines')
    assert.equal(csv.includes('15.4K'), false, 'CSV must export raw integers rather than compact K strings')
    assert.ok(csv.includes('15400'))
    assert.ok(csv.includes("'=SUM(A1)"))
    assert.ok(csv.indexOf('High Reach Clip') < csv.indexOf("'=SUM(A1)"))

    const postsOnlyCsv = buildTopPostsCsv(sortedPosts)
    assert.ok(postsOnlyCsv.indexOf('15400') < postsOnlyCsv.indexOf('500'))
  })

  it('retains platform fallback, raw percentages, custom columns and standalone post sorting', () => {
    const platformBreakdown = [
      { label: 'TikTok', accountsCount: 2, followersCount: null, postsCount: 3, views: 0, likes: 1200, er: 0.08125 },
    ]
    const topPosts = [{ title: 'B', views: 2 }, { title: 'A', views: 1 }]
    const dashboard = { platformBreakdown, topPosts }
    const csv = buildAnalyticsCsv(dashboard, { sortedPosts: [] })
    assert.equal(csv, '\uFEFFPlatform,Accounts,Followers,Posts,Views,Likes,Comments,Shares,Collects,ER\nTikTok,2,,3,0,1200,,,,0.08125\n')
    assert.equal(buildAnalyticsCsv({ platformBreakdown }), csv)
    const asc = buildAnalyticsCsv(dashboard, { sortKey: 'views', sortDir: 'asc' })
    assert.equal(asc, buildTopPostsCsv([...topPosts].reverse()))
    assert.equal(buildTopPostsCsv(topPosts, [['title', 'Label']]), '\uFEFFLabel\nB\nA\n')
  })

  it('maintains zh/en locale parity, removes banned jargon, and enforces CSS P0 foundation contracts', () => {
    const zhKeys = Object.keys(zh)
    const enKeys = Object.keys(en)
    assert.deepEqual(zhKeys.filter((k) => !(k in en)), [])
    assert.deepEqual(enKeys.filter((k) => !(k in zh)), [])

    const allStrings = [...Object.values(zh), ...Object.values(en)]
    for (const s of allStrings) {
      assert.equal(s.includes('·'), false)
      assert.equal(s.includes('一键安装'), false)
      assert.equal(s.includes('句柄'), false)
      assert.equal(s.includes('指纹容器'), false)
    }

    const strippedCanonicalScrollVars = STYLES
      .replace('background: var(--dsw-alias-bg-base, var(--dsw-bg, #111215));', '')
      .replace('--dsw-bg: var(--dsw-alias-bg-base);', '')
    assert.ok(STYLES.includes('background: var(--dsw-alias-bg-base, var(--dsw-bg, #111215));'))
    assert.equal(strippedCanonicalScrollVars.includes('#111215'), false)
    assert.equal(strippedCanonicalScrollVars.includes('--dsw-bg'), false)
    assert.ok(STYLES.includes('@media (prefers-reduced-motion: reduce)'))
    assert.ok(STYLES.includes('container-type: inline-size'))
    assert.ok(STYLES.includes('@container (max-width: 860px)'))
    assert.ok(STYLES.includes('264px'))
    assert.ok(STYLES.includes('bottom: 72px'))
    assert.ok(STYLES.includes('object-fit: contain'))
    assert.equal(/font-size:\s*(?:8|9|10|11)px/.test(STYLES), false, 'all typography must stay >= 12px')
    assert.equal(
      /background:\s*var\(--dsw-alias-state-(?:error|warn)-secondary\)/.test(STYLES),
      false,
      'banners, notices, toasts, and pills must not use oversaturated secondary hover fills',
    )

    const svgChartSrc = readFileSync(resolve(here, './analytics/SvgChart.jsx'), 'utf8')
    assert.ok(svgChartSrc.includes('resolveChartPlatformColor'))
    const platformsSrc = readFileSync(resolve(here, './platforms.js'), 'utf8')
    assert.equal(platformsSrc.includes("default:\n      return"), true)
    assert.equal(/default:\s*\n\s*case 'instagram':/.test(platformsSrc), false, 'unknown platform must not fall through to Instagram glyph')
  })
})
