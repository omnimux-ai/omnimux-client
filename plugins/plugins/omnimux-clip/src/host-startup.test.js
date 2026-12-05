import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ensureClipDirs, resolveClipPaths } from './paths.js'
import { createNativeProject } from './store/nativeProject.js'
import { createProjectStore } from './store/projectStore.js'

test('Clip loads the headless editor only when a saved project needs an edit', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'omnimux-clip-startup-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  const editorUrl = new URL('../lib/openreel-headless-edit.js', import.meta.url).href
  let editorLoads = 0
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      if (url === editorUrl) editorLoads++
      return nextLoad(url, context)
    },
  })
  t.after(() => hooks.deregister())

  const { createClipTools } = await import('./tools.js')
  const store = createProjectStore({ paths: ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} })) })
  const tools = new Map(createClipTools({ store }).map((tool) => [tool.name, tool]))
  const projectId = 'clip-startup'
  store.create(projectId, createNativeProject(projectId, 'Startup fixture'))
  const snapshot = await tools.get('clip_get').execute({ projectId })
  assert.equal(editorLoads, 0, 'startup and saved-project reads must leave the editor unloaded')

  const result = await tools.get('clip_edit').execute({
    projectId,
    baseRevision: snapshot.revision,
    description: 'Add a video track',
    operations: [{ type: 'add_track', trackType: 'video' }],
  })
  assert.equal(editorLoads, 1)
  assert.equal(result.executionMode, 'headless')
  assert.equal(result.persisted, true)
  const after = await tools.get('clip_get').execute({ projectId })
  assert.equal(after.revision, snapshot.revision + 1)
})
