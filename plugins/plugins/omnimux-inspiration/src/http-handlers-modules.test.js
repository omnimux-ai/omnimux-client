import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as httpHandlers from './http-handlers.js'
import { handleCancelAnalysis } from './scoped-analysis.js'
import {
  CAPABILITY,
  capabilityOf,
  parseSocialMeta,
  socialPayloadLayers,
} from './social-meta-parser.js'
import {
  maybeEnsureVideoCover,
  resolveContainedMediaFile,
} from './video-cover.js'
import {
  activeShares,
  cloudShareJobs,
  handleShare,
  shareMetaOf,
  sharePromptOf,
} from './share-handlers.js'
import {
  activeJobs,
  handleFetchMedia,
  handleImportUrl,
  importLocks,
  sweepStaleImports,
} from './import-handlers.js'
import {
  buildImportRecord,
  createAbortError,
  duplicateBody,
  needsVideoUpgrade,
} from './import-persistence.js'
import {
  isCloudCatalogMediaPath,
  normalizeCloudMediaAddress,
  resolveCloudMediaAssets,
} from './cloud-catalog-import.js'

const tempDirs = []

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-insp-modules-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('http-handlers module extraction parity', () => {
  it('preserves all 25 named runtime exports and singleton references', () => {
    const expected = [
      'CAPABILITY',
      'activeJobs',
      'activeShares',
      'capabilityOf',
      'cloudShareJobs',
      'handleAnalyze',
      'handleBatchDelete',
      'handleCancelAnalysis',
      'handleCreate',
      'handleDeleteItem',
      'handleFetchMedia',
      'handleGetItem',
      'handleImportUrl',
      'handleList',
      'handlePatchItem',
      'handleShare',
      'handleTranslate',
      'importLocks',
      'maybeEnsureVideoCover',
      'parseSocialMeta',
      'resolveContainedMediaFile',
      'shareMetaOf',
      'sharePromptOf',
      'socialPayloadLayers',
      'sweepStaleImports',
    ]
    assert.deepEqual(Object.keys(httpHandlers).sort(), expected)
    assert.equal(httpHandlers.handleCancelAnalysis, handleCancelAnalysis)
    assert.equal(httpHandlers.CAPABILITY, CAPABILITY)
    assert.equal(httpHandlers.capabilityOf, capabilityOf)
    assert.equal(httpHandlers.parseSocialMeta, parseSocialMeta)
    assert.equal(httpHandlers.socialPayloadLayers, socialPayloadLayers)
    assert.equal(httpHandlers.maybeEnsureVideoCover, maybeEnsureVideoCover)
    assert.equal(httpHandlers.resolveContainedMediaFile, resolveContainedMediaFile)
    assert.equal(httpHandlers.activeShares, activeShares)
    assert.equal(httpHandlers.cloudShareJobs, cloudShareJobs)
    assert.equal(httpHandlers.handleShare, handleShare)
    assert.equal(httpHandlers.shareMetaOf, shareMetaOf)
    assert.equal(httpHandlers.sharePromptOf, sharePromptOf)
    assert.equal(httpHandlers.activeJobs, activeJobs)
    assert.equal(httpHandlers.handleFetchMedia, handleFetchMedia)
    assert.equal(httpHandlers.handleImportUrl, handleImportUrl)
    assert.equal(httpHandlers.importLocks, importLocks)
    assert.equal(httpHandlers.sweepStaleImports, sweepStaleImports)
  })
})

describe('social-meta-parser', () => {
  it('resolves known platform capabilities and defaults unknown ones to video', () => {
    assert.equal(capabilityOf('x'), 'tweet')
    assert.equal(capabilityOf('instagram'), 'post')
    assert.equal(capabilityOf('youtube'), 'video')
    assert.equal(capabilityOf('tiktok'), 'video')
    assert.equal(capabilityOf('threads'), 'video')
  })

  it('unwraps gateway layers once without duplicating identical object references', () => {
    const shared = { text: 'hello' }
    const layers = socialPayloadLayers({ data: shared, result: shared })
    assert.equal(layers.length, 2)
    assert.equal(layers.at(1), shared)
  })

  it('ignores malformed bare URLs safely and decodes X HTML entities only for X platforms', () => {
    const meta = parseSocialMeta(
      {
        text: 'Tom &amp; Jerry &lt;3&#x21;',
        video_url: 'http://[::1',
        url: 'not a valid url',
      },
      { platform: 'x' },
    )
    assert.equal(meta.text, 'Tom & Jerry <3!')
    assert.equal(meta.video_url, '')
    assert.equal(meta.has_metadata, true)

    const tiktok = parseSocialMeta({ text: 'Tom &amp; Jerry' }, { platform: 'tiktok' })
    assert.equal(tiktok.text, 'Tom &amp; Jerry')
  })
})

describe('video-cover resolveContainedMediaFile', () => {
  it('rejects null bytes, missing, outside, directory, and symlink targets while accepting regular contained files', () => {
    const root = makeTempDir()
    const mediaDir = join(root, 'media')
    const outsideDir = join(root, 'outside')
    mkdirSync(mediaDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    const insideFile = join(mediaDir, 'clip.mp4')
    const outsideFile = join(outsideDir, 'secret.mp4')
    const subDir = join(mediaDir, 'nested')
    const linkFile = join(mediaDir, 'link.mp4')
    writeFileSync(insideFile, Buffer.from('mp4bytes'))
    writeFileSync(outsideFile, Buffer.from('secret'))
    mkdirSync(subDir, { recursive: true })
    symlinkSync(outsideFile, linkFile)

    const ok = resolveContainedMediaFile(insideFile, mediaDir)
    assert.equal(ok.ok, true)
    if (ok.ok) assert.equal(ok.size, 8)

    assert.deepEqual(resolveContainedMediaFile(join(mediaDir, 'missing.mp4'), mediaDir), { ok: false, reason: 'missing' })
    assert.deepEqual(resolveContainedMediaFile(outsideFile, mediaDir), { ok: false, reason: 'outside' })
    assert.deepEqual(resolveContainedMediaFile('bad\0path.mp4', mediaDir), { ok: false, reason: 'outside' })
    assert.deepEqual(resolveContainedMediaFile(subDir, mediaDir), { ok: false, reason: 'not-file' })
    assert.deepEqual(resolveContainedMediaFile(linkFile, mediaDir), { ok: false, reason: 'symlink' })
  })
})

describe('share-handlers', () => {
  it('derives prompt priority and default metadata cleanly', () => {
    assert.equal(
      sharePromptOf({ content: 'Primary copy', deconstruction: { hook: 'Hook line' } }),
      'Primary copy',
    )
    assert.equal(sharePromptOf({ content: '', deconstruction: 'String breakdown' }), 'String breakdown')
    assert.equal(
      sharePromptOf({ content: '', deconstruction: { hook: '', replication: 'Replication prompt' } }),
      'Replication prompt',
    )
    const meta = shareMetaOf({ type: 'image', title: 'Sample', content: 'Caption text' })
    assert.equal(meta.mediaType, 'image')
    assert.equal(meta.title, 'Sample')
    assert.equal(meta.prompt.includes('Caption text'), true)
  })

  it('returns 404 for unknown non-cloud ids and 503 when inspirationShare capability is absent', async () => {
    const emptyStore = { get: () => null }
    const missing = await handleShare({ id: 'insp_missing', store: emptyStore, req: { body: {} } })
    assert.equal(missing.status, 404)

    const cloudUnavailable = await handleShare({ id: '998877', store: emptyStore, req: { body: {} } })
    assert.equal(cloudUnavailable.status, 503)

    const localStore = { get: (id) => ({ id, title: 'Local clip', content: 'Body', local_paths: {} }) }
    const localUnavailable = await handleShare({ id: 'insp_local1', store: localStore, req: { body: {} } })
    assert.equal(localUnavailable.status, 503)
  })
})

describe('import-persistence', () => {
  it('constructs standard AbortError instances and evaluates duplicate upgrade eligibility', () => {
    const cause = new Error('upstream cancel')
    const abortErr = createAbortError('cancelled by caller', cause)
    assert.equal(abortErr.name, 'AbortError')
    assert.equal(abortErr.code, 'ABORT_ERR')
    assert.equal(abortErr.cause, cause)

    assert.equal(needsVideoUpgrade(null), false)
    assert.equal(needsVideoUpgrade({ type: 'video', media_items: [] }), false)
    assert.equal(needsVideoUpgrade({ type: 'image', media_items: [] }), true)
    assert.equal(needsVideoUpgrade({ type: 'image', media_items: [{ type: 'image', url: 'a' }], import_status: 'ready' }), false)

    assert.equal(duplicateBody({ id: 'insp_1', type: 'video' }, true).status, 200)
    const conflict = duplicateBody({ id: 'insp_2', type: 'image', media_items: [] }, false)
    assert.equal(conflict.status, 409)
    assert.equal(conflict.body.upgradable, true)
  })

  it('builds settled import records and suppresses remote cover fallback for non-renderable covers', () => {
    const record = buildImportRecord(
      { rawUrl: 'https://example.com/post', platform: 'tiktok', autoAnalyze: false, customTags: ['tag1'] },
      {
        title: 'Clip',
        text: 'Body',
        cover_url: 'https://cdn.example.com/bad.heic',
        images: ['https://cdn.example.com/a.jpg', 'https://cdn.example.com/b.jpg'],
        content_shape: '',
      },
      {
        localPaths: { image_1: '/tmp/a.jpg', image_2: '/tmp/b.jpg' },
        mediaItems: [
          { type: 'image', url: '/omnimux/inspiration/local/media/images/a.jpg' },
          { type: 'image', url: '/omnimux/inspiration/local/media/images/b.jpg' },
        ],
        localVideoPath: '',
        localCoverPath: '',
        coverRenderable: false,
      },
    )
    assert.equal(record.cover_url, '')
    assert.equal(record.type, 'image')
    assert.equal(record.content_shape, 'gallery')
    assert.equal(record.import_status, 'ready')
    assert.equal(record.auto_analyze, false)
  })
})

describe('cloud-catalog-import', () => {
  it('validates catalog media paths and blocks traversal or private URLs', () => {
    assert.equal(isCloudCatalogMediaPath('/omnimux/inspiration/media/abc/clip.mp4'), true)
    assert.equal(isCloudCatalogMediaPath('https://omnimux.ai/api/inspiration/v1/media/item/clip.mp4'), true)
    assert.equal(isCloudCatalogMediaPath('https://evil.example/api/inspiration/v1/media/item/clip.mp4'), false)

    assert.equal(normalizeCloudMediaAddress('items/clip.mp4'), '/omnimux/inspiration/media/items/clip.mp4')
    assert.equal(normalizeCloudMediaAddress('/api/inspiration/v1/media/items/clip.mp4'), '/omnimux/inspiration/media/items/clip.mp4')
    assert.equal(normalizeCloudMediaAddress('items/../secret.mp4'), '')
    assert.equal(normalizeCloudMediaAddress('http://127.0.0.1/internal.mp4'), '')
    assert.equal(normalizeCloudMediaAddress('https://omnimux.ai/api/inspiration/v1/media/a/b.mp4?token=1'), '')
  })

  it('rejects items with invalid declared media addresses and resolves valid fallback keys', () => {
    assert.deepEqual(
      resolveCloudMediaAssets({ media_urls: ['http://169.254.169.254/meta'] }),
      { assets: [], invalidDeclared: true },
    )
    assert.deepEqual(
      resolveCloudMediaAssets({ type: 'video', video_key: 'videos/clip.mp4' }),
      { assets: [{ type: 'video', url: '/omnimux/inspiration/media/videos/clip.mp4' }], invalidDeclared: false },
    )
  })
})

describe('import-handlers', () => {
  it('sweeps expired importing rows while skipping live ids and vanished rows', () => {
    const expiredAt = new Date(Date.now() - 60 * 60 * 1000).toISOString()
    const rows = [
      { id: 'insp_live', import_status: 'importing', import_started_at: expiredAt },
      { id: 'insp_vanished', import_status: 'importing', import_started_at: expiredAt },
      { id: 'insp_stale', import_status: 'importing', import_started_at: expiredAt },
    ]
    const updated = []
    const store = {
      readAll: () => rows,
      update: (id, patch) => {
        if (id === 'insp_vanished') throw new Error('missing row')
        updated.push({ id, patch })
      },
    }
    const failed = sweepStaleImports(store, new Set(['insp_live']))
    assert.equal(failed?.size, 1)
    assert.equal(failed?.has('insp_stale'), true)
    assert.equal(updated.length, 1)
    assert.equal(updated.at(0)?.id, 'insp_stale')
  })

  it('validates handleFetchMedia and handleImportUrl request payloads before network access', async () => {
    assert.equal((await handleFetchMedia({ req: { body: {} } })).status, 400)
    assert.equal((await handleFetchMedia({ req: { body: { url: 'https://example.com', kind: 'gif' } } })).status, 400)
    assert.equal((await handleFetchMedia({ req: { body: { url: 'http://127.0.0.1/x', kind: 'video' } } })).status, 400)
    assert.equal((await handleImportUrl({ req: { body: {} }, detectPlatformFromUrl: () => '' })).status, 400)
  })
})
