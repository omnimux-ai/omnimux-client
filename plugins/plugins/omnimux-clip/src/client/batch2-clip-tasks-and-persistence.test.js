import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (rel) => readFileSync(join(HERE, rel), 'utf8')

async function loadTsModule(entryRel, plugins = []) {
  const result = await build({
    entryPoints: [join(HERE, entryRel)],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
    plugins,
  })
  const code = result.outputFiles[0].text
  const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  return import(url)
}

test('batch2 export-queue: canvas metadata shape, no serialized uploadToken, retry resets stale exportJobId', async () => {
  const queueMod = await loadTsModule('openreel/core/export/export-queue.ts')
  const storageMod = await loadTsModule('openreel/web/services/export-queue/export-queue-storage.ts', [
    {
      name: 'stub-media-storage',
      setup(b) {
        b.onResolve({ filter: /^\.\.\/media-storage$/ }, () => ({ path: 'media-storage', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const loadMediaBlob = async () => null;' }))
      },
    },
  ])

  const baseState = queueMod.enqueueExportJob(queueMod.EMPTY_EXPORT_QUEUE, {
    id: 'job-canvas-1',
    delivery: 'canvas',
    canvas: {
      workspaceId: 'ws_demo',
      nodeId: 'node_1',
      projectId: 'proj_1',
      exportJobId: 7,
      status: 'reserved',
    },
    sequenceName: 'Main',
    presetLabel: '1080p 30fps H.264 MP4',
    outputName: 'demo.mp4',
    settings: { format: 'mp4', codec: 'h264', width: 1920, height: 1080, frameRate: 30, bitrate: 8000000, quality: 'high', audioSettings: { codec: 'aac', bitrate: 192000, sampleRate: 48000, channels: 2 } },
    usePreviews: false,
    createdAt: 1000,
  })

  const job = baseState.jobs[0]
  assert.equal(job.delivery, 'canvas')
  assert.deepEqual(job.canvas, {
    workspaceId: 'ws_demo',
    nodeId: 'node_1',
    projectId: 'proj_1',
    exportJobId: 7,
    status: 'reserved',
  })
  assert.equal('uploadToken' in job, false)
  assert.equal('uploadToken' in job.canvas, false)

  // Defense-in-depth sanitizer strips any accidentally attached uploadToken before IDB write.
  const poisoned = {
    paused: false,
    jobs: [{ ...job, uploadToken: 'secret-token-must-never-persist', canvas: { ...job.canvas, uploadToken: 'nested-secret' } }],
  }
  const clean = storageMod.stripTransientQueueFields(poisoned)
  assert.equal(JSON.stringify(clean).includes('secret-token-must-never-persist'), false)
  assert.equal(JSON.stringify(clean).includes('nested-secret'), false)
  assert.equal(clean.jobs[0].canvas.exportJobId, 7)

  const running = queueMod.startExportJob(baseState, 'job-canvas-1', 1001)
  const uploading = queueMod.updateExportJobCanvas(running, 'job-canvas-1', {
    ...job.canvas,
    exportJobId: 7,
    status: 'uploading',
    uploadToken: 'must-be-dropped',
  })
  assert.equal(uploading.jobs[0].canvas.status, 'uploading')
  assert.equal('uploadToken' in uploading.jobs[0].canvas, false)

  const failed = queueMod.failExportJob(uploading, 'job-canvas-1', 1002, 'network error')
  // Retrying without a new reservation drops stale exportJobId/status.
  const retriedClean = queueMod.retryExportJob(failed, 'job-canvas-1')
  assert.equal(retriedClean.jobs[0].status, 'queued')
  assert.deepEqual(retriedClean.jobs[0].canvas, {
    workspaceId: 'ws_demo',
    nodeId: 'node_1',
    projectId: 'proj_1',
  })

  // Retrying with a fresh reservation attaches the new exportJobId and reserved status.
  const retriedReserved = queueMod.retryExportJob(failed, 'job-canvas-1', {
    workspaceId: 'ws_demo',
    nodeId: 'node_1',
    projectId: 'proj_1',
    exportJobId: 8,
    status: 'reserved',
  })
  assert.equal(retriedReserved.jobs[0].canvas.exportJobId, 8)
  assert.equal(retriedReserved.jobs[0].canvas.status, 'reserved')
})

test('batch2 background-removal: URL scheme rejection and per-clip bitmap lifecycle', async () => {
  const closed = []
  let bitmapSeq = 0
  const origCreateImageBitmap = globalThis.createImageBitmap
  globalThis.createImageBitmap = async (blob) => {
    const id = ++bitmapSeq
    return {
      id,
      size: blob?.size ?? 0,
      close() { closed.push(id) },
    }
  }
  try {
    const bgMod = await loadTsModule('openreel/core/ai/background-removal-engine.ts', [
      {
        name: 'stub-seg',
        setup(b) {
          b.onResolve({ filter: /\.\/person-segmentation-engine$/ }, () => ({ path: 'seg', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const getPersonSegmentationEngine = () => ({ initialize: async () => { throw new Error("seg-fail"); } });',
          }))
        },
      },
    ])

    const validUrl = '/omnimux-clip/api/projects/proj_1/media/bg_1/bytes'
    assert.equal(bgMod.sanitizeClipBackgroundImageUrl(validUrl), validUrl)
    for (const bad of [
      'javascript:alert(1)',
      'data:image/png;base64,iVBORw0KGgo=',
      'file:///tmp/secret.png',
      'blob:https://example.invalid/uuid',
      'https://evil.example/bg.png',
      '//evil.example/bg.png',
      '/omnimux-clip/api/projects/proj_1/media/bg_1/bytes?redirect=1',
      '/omnimux-clip/api/projects/../media/bg_1/bytes',
    ]) {
      assert.equal(bgMod.sanitizeClipBackgroundImageUrl(bad), undefined, `Expected rejection for ${bad}`)
    }

    const engine = bgMod.initializeBackgroundRemovalEngine()
    // Per-clip bitmap map replaces clip A without closing clip B.
    await engine.setBackgroundImageBlob('clip-a', validUrl, new Blob([new Uint8Array([1])]))
    await engine.setBackgroundImageBlob('clip-b', '/omnimux-clip/api/projects/proj_1/media/bg_2/bytes', new Blob([new Uint8Array([2])]))
    assert.deepEqual(closed, [])

    await engine.setBackgroundImageBlob('clip-a', '/omnimux-clip/api/projects/proj_1/media/bg_3/bytes', new Blob([new Uint8Array([3])]))
    assert.deepEqual(closed, [1], 'Replacing clip-a bitmap must close old bitmap #1 without touching clip-b #2')

    await assert.rejects(
      () => engine.setBackgroundImage('clip-a', 'javascript:alert(1)'),
      /canonical same-origin/i,
    )
    await assert.rejects(
      () => engine.setBackgroundImage('clip-a', 'data:image/png;base64,AAAA'),
      /canonical same-origin/i,
    )

    // Hydrate strips disallowed schemes and drops stale clips.
    engine.hydrateFromClips([
      { id: 'clip-b', metadata: { backgroundRemoval: { enabled: true, mode: 'image', backgroundImageUrl: 'blob:https://evil/1' } } },
    ])
    assert.equal(engine.getSettings('clip-b').backgroundImageUrl, undefined)
    assert.deepEqual(closed.sort((a, b) => a - b), [1, 2, 3])

    engine.clearAll()
  } finally {
    globalThis.createImageBitmap = origCreateImageBitmap
  }
})

test('batch2 project-task-guard: aborts and fires onProjectSwitch when project.id or actionExecutor changes', async () => {
  const listeners = new Set()
  let state = { project: { id: 'proj_a' }, actionExecutor: { tag: 1 } }
  const stubStoreCode = `
    export const useProjectStore = {
      getState: () => globalThis.__testProjectStore.getState(),
      subscribe: (fn) => globalThis.__testProjectStore.subscribe(fn),
    };
  `
  globalThis.__testProjectStore = {
    getState: () => state,
    subscribe: (fn) => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    set(next) {
      state = next
      for (const fn of [...listeners]) fn(state)
    },
  }
  try {
    const guardMod = await loadTsModule('openreel/web/services/project-task-guard.ts', [
      {
        name: 'stub-project-store',
        setup(b) {
          b.onResolve({ filter: /^\.\.\/stores\/project-store$/ }, () => ({ path: 'project-store', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: stubStoreCode }))
        },
      },
    ])

    let switched = 0
    const g1 = guardMod.createProjectTaskGuard({ onProjectSwitch: () => { switched += 1 } })
    assert.equal(g1.isSameProject(), true)
    assert.doesNotThrow(() => g1.assertSameProject())

    globalThis.__testProjectStore.set({ project: { id: 'proj_b' }, actionExecutor: state.actionExecutor })
    assert.equal(g1.isSameProject(), false)
    assert.equal(g1.signal.aborted, true)
    assert.equal(switched, 1)
    assert.throws(() => g1.assertSameProject(), (err) => err.name === 'AbortError')
    g1.dispose()

    // Executor swap on same project.id also triggers guard abort.
    const g2 = guardMod.createProjectTaskGuard()
    globalThis.__testProjectStore.set({ project: { id: 'proj_b' }, actionExecutor: { tag: 2 } })
    assert.equal(g2.signal.aborted, true)
    g2.dispose()

    // Parent AbortSignal propagates cleanly.
    const parent = new AbortController()
    const g3 = guardMod.createProjectTaskGuard({ signal: parent.signal })
    parent.abort()
    assert.equal(g3.signal.aborted, true)
    g3.dispose()
  } finally {
    delete globalThis.__testProjectStore
  }
})

test('batch2 UI & concurrency contracts: Canvas queue toolbar, BackgroundRemoval, controls, and CanvasRelinkDialog per-row locks', () => {
  const toolbar = read('openreel/web/components/editor/Toolbar.tsx')
  const rightIdx = toolbar.indexOf('data-toolbar-section="right"')
  const queueBtnInRight = toolbar.indexOf('<ExportQueueButton', rightIdx)
  const exportCtrlIdx = toolbar.indexOf('<EditorExportControl', rightIdx)
  assert.ok(rightIdx > -1 && queueBtnInRight > rightIdx && queueBtnInRight < exportCtrlIdx, 'Canvas ExportQueueButton must sit in right section before EditorExportControl')
  assert.match(toolbar, /delivery:\s*isCanvasMode\s*\?\s*"canvas"\s*:\s*undefined/)
  assert.doesNotMatch(toolbar, /onAddToQueue=\{isCanvasMode\s*\?\s*undefined/)
  assert.match(toolbar, /if\s*\(isExportQueueBusy\(\)\)/)

  const bgSection = read('openreel/web/components/editor/inspector/BackgroundRemovalSection.tsx')
  assert.doesNotMatch(bgSection, /useProcessingStore/)
  assert.doesNotMatch(bgSection, /setTimeout\(resolve,\s*(?:300|400|500)\)/)
  assert.match(bgSection, /backgroundTasks\.track/)
  assert.match(bgSection, /x-clip-media-purpose":\s*"background-image"/)
  assert.match(bgSection, /createProjectTaskGuard/)

  const overlay = read('openreel/web/components/editor/ExportProgressOverlay.tsx')
  assert.match(overlay, /onCancel/)
  assert.match(overlay, /export-overlay-cancel/)
  assert.doesNotMatch(overlay, /·/)

  const exportCtrl = read('openreel/web/components/editor/EditorExportControl.tsx')
  assert.match(exportCtrl, /t\("Retry"\)/)
  assert.match(exportCtrl, /t\("Retry export"\)/)

  const queuePanel = read('openreel/web/components/editor/ExportQueuePanel.tsx')
  assert.match(queuePanel, /CANVAS_STATUS_LABEL/)
  assert.match(queuePanel, /retryCanvasCommit/)
  assert.match(queuePanel, /job\.delivery !== "canvas"/)

  const taskSources = read('openreel/web/services/background-task-sources.ts')
  assert.match(taskSources, /registerDirectExportControls/)
  assert.match(taskSources, /audioSyncState\.isProcessing/)
  assert.match(taskSources, /getAudioTextBeatSyncBridge\(\)\.cancel\(\)/)
  assert.match(taskSources, /function syncLoudness\(\)/)

  const relink = read('live/CanvasRelinkDialog.tsx')
  assert.match(relink, /busyKeysRef\s*=\s*useRef<Set<string>>/)
  assert.match(relink, /reportAbortRef\s*=\s*useRef<AbortController \| null>/)
  assert.match(relink, /opsAbortRef\s*=\s*useRef<AbortController \| null>/)
  assert.match(relink, /pendingRefreshRef/)
  assert.match(relink, /busyKeysRef\.current\.size > 0/)
  assert.match(relink, /busyKeys\.has\("__auto__"\)\s*\|\|\s*isRowBusy/)
  assert.doesNotMatch(relink, /const\s+\[busyKey,\s*setBusyKey\]/)
  // Preserve all 4 reconcile wire actions.
  for (const act of ['auto_upgrade_legacy', 'sync_from_upstream', 'rebind_handle', 'import_upstream']) {
    assert.ok(relink.includes(`action: "${act}"`), `Missing wire action ${act}`)
  }
  assert.ok(pathToFileURL(join(HERE, 'live/CanvasRelinkDialog.tsx')).href.length > 0)
})
