import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorkflowMediaSupport } from '../media/workflowMediaProviders.ts'
import { mediaUrlToPath } from './agentToolShared.ts'
import { resolveMediaSource } from './mediaSourceResolver.ts'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])

test('resolveMediaSource handles @product/... via resolveMediaReference and @/abs/path unwrap', async (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wf-vref-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const img = join(dir, 'prod.png')
  writeFileSync(img, PNG)

  const byProduct = await resolveMediaSource('@product/prd_1', {
    workspaceId: 'ws_1',
    materialType: 'image',
    resolveMediaReference: async (ref) => ref === '@product/prd_1' ? { ok: true, path: img } : { ok: false, reason: 'not-found' },
  })
  assert.equal(byProduct.ok, true)

  const byAtAbs = await resolveMediaSource(`@"${img}"`, {
    workspaceId: 'ws_1',
    materialType: 'image',
  })
  assert.equal(byAtAbs.ok, true)

  // Keep workflow_run mediaAssets[].path project-relative to avoid leaking host paths.
  const relPath = mediaUrlToPath(
    '/omnimux-workflow/api/workspaces/ws_1/file?rel=artifacts/out.png',
    join(dir, 'media'),
  )
  assert.equal(relPath, 'artifacts/out.png')
})

test('projectAssetProvider.resolvePath resolves workspace files and blocks traversal and symlink escapes', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wf-proj-resolve-')))
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'wf-proj-outside-')))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const artifactsDir = join(root, 'artifacts')
  mkdirSync(artifactsDir, { recursive: true })
  const outImg = join(artifactsDir, 'out.png')
  writeFileSync(outImg, PNG)

  const secretImg = join(outside, 'secret.png')
  writeFileSync(secretImg, PNG)
  symlinkSync(secretImg, join(artifactsDir, 'escape.png'))

  const { projectAssetProvider } = createWorkflowMediaSupport({
    store: { get: () => { throw new Error('unused') }, workspacesDir: root },
    assetsStore: { get: () => ({ items: [] }) },
    resolveAssetsRoot: (wsId) => wsId === 'ws_1' ? { path: root } : null,
    mediaDir: join(root, 'media'),
  })

  const ok = await projectAssetProvider.resolvePath('/omnimux-workflow/api/workspaces/ws_1/file?rel=artifacts/out.png')
  assert.equal(ok.ok, true)
  assert.equal(ok.path, outImg)

  const traversal = await projectAssetProvider.resolvePath('/omnimux-workflow/api/workspaces/ws_1/file?rel=../outside/secret.png')
  assert.equal(traversal.ok, false)
  assert.equal(traversal.reason, 'path-denied')

  const escaped = await projectAssetProvider.resolvePath('/omnimux-workflow/api/workspaces/ws_1/file?rel=artifacts/escape.png')
  assert.equal(escaped.ok, false)
  assert.equal(escaped.reason, 'path-denied')

  const nonWorkspace = await projectAssetProvider.resolvePath('/other/api/file?rel=artifacts/out.png')
  assert.equal(nonWorkspace.ok, false)
  assert.equal(nonWorkspace.reason, 'not-managed')
})
