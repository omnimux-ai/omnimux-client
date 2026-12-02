import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from './index.js'
import { createLocalStore } from './local-store.js'
import { resolveInspirationPaths } from './paths.js'
import { resolveInspirationLocalVideo } from './resolve-local-video.js'

function setupFixture() {
  const root = mkdtempSync(join(tmpdir(), 'omnimux-insp-resolve-'))
  const paths = resolveInspirationPaths({ homeDir: root })
  mkdirSync(paths.videosDir, { recursive: true })
  const store = createLocalStore({ paths })
  const videoPath = join(paths.videosDir, 'video_insp_1.mp4')
  writeFileSync(videoPath, Buffer.from('ftypisom-insp-video'))
  store.add({
    id: 'insp_1',
    title: 'Sample Hook',
    type: 'video',
    local_paths: { video: videoPath },
  })
  return { root, paths, store, videoPath }
}

describe('resolveInspirationLocalVideo', () => {
  it('resolves @inspiration/<id>.mp4, @inspiration/<id>, and @inspiration/videos/<filename>', () => {
    const { root, paths, store, videoPath } = setupFixture()
    try {
      const expected = realpathSync(videoPath)
      const byExt = resolveInspirationLocalVideo({ store, paths }, '@inspiration/insp_1.mp4')
      assert.deepEqual(byExt, { ok: true, path: expected, id: 'insp_1' })

      const byId = resolveInspirationLocalVideo({ store, paths }, '@inspiration/insp_1')
      assert.deepEqual(byId, { ok: true, path: expected, id: 'insp_1' })

      const byFilename = resolveInspirationLocalVideo({ store, paths }, '@inspiration/videos/video_insp_1.mp4')
      assert.deepEqual(byFilename, { ok: true, path: expected, id: 'insp_1' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns no-local-video when record has no downloaded video path and not-found for unknown IDs', () => {
    const { root, paths, store } = setupFixture()
    try {
      store.add({ id: 'insp_noved', title: 'Image Only', type: 'image', local_paths: {} })
      const missingVideo = resolveInspirationLocalVideo({ store, paths }, '@inspiration/insp_noved.mp4')
      assert.equal(missingVideo.ok, false)
      assert.equal(missingVideo.reason, 'no-local-video')

      const unknown = resolveInspirationLocalVideo({ store, paths }, '@inspiration/insp_unknown.mp4')
      assert.equal(unknown.ok, false)
      assert.equal(unknown.reason, 'not-found')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects traversal, control chars, drive prefixes, symlinks, and outside paths fail-closed', () => {
    const { root, paths, store } = setupFixture()
    try {
      const outside = join(root, 'outside.mp4')
      writeFileSync(outside, Buffer.from('ftypisom-outside'))

      for (const bad of [
        '@inspiration/../outside.mp4',
        '@inspiration/videos/../../outside.mp4',
        '@inspiration/a\\b.mp4',
        '@inspiration/bad\x00.mp4',
        '@inspiration/C:clip.mp4',
        '@inspiration/a/b/c.mp4',
        '@asset/ast_1.mp4',
      ]) {
        const res = resolveInspirationLocalVideo({ store, paths }, bad)
        assert.equal(res.ok, false, bad)
        assert.equal(res.reason, 'invalid-ref', bad)
      }

      const symlinkTarget = join(paths.videosDir, 'linked.mp4')
      symlinkSync(outside, symlinkTarget)
      store.add({
        id: 'insp_sym',
        title: 'Symlinked',
        type: 'video',
        local_paths: { video: symlinkTarget },
      })
      const symRes = resolveInspirationLocalVideo({ store, paths }, '@inspiration/insp_sym.mp4')
      assert.equal(symRes.ok, false)
      assert.equal(symRes.reason, 'path-denied')

      store.add({
        id: 'insp_out',
        title: 'Outside',
        type: 'video',
        local_paths: { video: outside },
      })
      const outRes = resolveInspirationLocalVideo({ store, paths }, '@inspiration/insp_out.mp4')
      assert.equal(outRes.ok, false)
      assert.equal(outRes.reason, 'path-denied')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('provides inspirationLibrary.resolveLocalVideo from apply(ctx)', () => {
    const { root, videoPath } = setupFixture()
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = root
    try {
      const provided = {}
      apply({
        tools: { register() {} },
        provide(name, api) { provided[name] = api },
        get() { return undefined },
      })
      assert.equal(typeof provided.inspirationLibrary?.resolveLocalVideo, 'function')
      const resolved = provided.inspirationLibrary.resolveLocalVideo('@inspiration/insp_1.mp4')
      assert.deepEqual(resolved, { ok: true, path: realpathSync(videoPath), id: 'insp_1' })
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(root, { recursive: true, force: true })
    }
  })
})
