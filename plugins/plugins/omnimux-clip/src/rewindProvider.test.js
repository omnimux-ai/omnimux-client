import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { resolveClipPaths } from './paths.js'
import { createProjectStore } from './store/projectStore.js'
import { createNativeProject } from './store/nativeProject.js'
import { createClipRewindProvider } from './rewindProvider.js'

describe('clip rewind provider', () => {
  it('captures session-owned clip projects, diffs revision changes, and restores with backupCurrent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'omx-clip-rewind-'))
    try {
      const store = createProjectStore({ paths: resolveClipPaths({ homeDir: dir }) })
      const emitted = []
      const baseProject = createNativeProject('clip_proj_1', 'Talking Head Cut', 1000)
      store.create('clip_proj_1', baseProject, { ownerSessionId: 'sess-clip-1' })

      const provider = createClipRewindProvider({
        store,
        getHubEvents: () => ({ emit: (ev) => emitted.push(ev) }),
      })

      const captured = provider.capture({ sessionId: 'sess-clip-1' })
      assert.equal(captured.length, 1)
      assert.equal(captured[0].artifactId, 'clip_proj_1')
      assert.equal(captured[0].meta.revision, 1)

      const sameDiff = provider.describeDiff(captured[0])
      assert.equal(sameDiff.available, true)
      assert.equal(sameDiff.changed, false)

      const edited = structuredClone(baseProject)
      edited.name = 'Talking Head Cut v2'
      store.save('clip_proj_1', edited, { expectedRevision: 1, backupCurrent: true })

      const changedDiff = provider.describeDiff(captured[0])
      assert.equal(changedDiff.available, true)
      assert.equal(changedDiff.changed, true)
      assert.equal(changedDiff.fromRevision, 2)
      assert.equal(changedDiff.toRevision, 1)

      const restored = provider.restore(captured[0], { sessionId: 'sess-clip-1', childSessionId: 'sess-clip-2' })
      assert.equal(restored.newRevision, 3)
      const current = store.load('clip_proj_1')
      assert.equal(current.revision, 3)
      assert.equal(current.project.name, 'Talking Head Cut')

      const backups = readdirSync(join(store.paths.projectsDir, '.backups'))
      assert.ok(backups.some((name) => name.includes('revision-2')))
      assert.equal(emitted.length, 1)
      assert.equal(emitted[0].type, 'omnimux:clip:project-restored')
      assert.equal(emitted[0].payload.revision, 3)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
