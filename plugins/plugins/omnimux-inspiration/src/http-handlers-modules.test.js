import { afterEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as httpHandlers from './http-handlers.js'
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
    assert.equal(httpHandlers.activeShares, activeShares)
    assert.equal(httpHandlers.cloudShareJobs, cloudShareJobs)
    assert.equal(httpHandlers.CAPABILITY, CAPABILITY)
    assert.equal(httpHandlers.handleShare, handleShare)
    assert.equal(httpHandlers.parseSocialMeta, parseSocialMeta)
    assert.equal(httpHandlers.resolveContainedMediaFile, resolveContainedMediaFile)
    assert.equal(httpHandlers.maybeEnsureVideoCover, maybeEnsureVideoCover)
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
