import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { Readable } from 'node:stream'
import {
  ComposerAttachmentError,
  copyFileIntoImported,
  forbiddenSourcePathCode,
  inferKindFromExtension,
  instantiateAssets,
  libraryPreviewUrl,
  materializePaths,
  uniqueImportedName,
} from './composer-attachments.js'
import { createComposerAttachmentsDispatcher } from './composer-attachments-http.js'

const temps = []

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

afterEach(() => {
  while (temps.length) {
    const dir = temps.pop()
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('composer-attachments path guards', () => {
  it('rejects .. segments as path-denied', () => {
    assert.equal(forbiddenSourcePathCode('/tmp/../etc/passwd'), 'path-denied')
  })

  it('rejects blob urls', () => {
    assert.equal(forbiddenSourcePathCode('blob:https://example/1'), 'blob-url-forbidden')
  })

  it('uniqueImportedName increments without overwrite', () => {
    const dir = tempDir('omx-att-unique-')
    writeFileSync(join(dir, 'a.txt'), 'one')
    assert.equal(uniqueImportedName(dir, 'a.txt'), 'a (1).txt')
    writeFileSync(join(dir, 'a (1).txt'), 'two')
    assert.equal(uniqueImportedName(dir, 'a.txt'), 'a (2).txt')
  })

  it('infers kinds from extension', () => {
    assert.equal(inferKindFromExtension('png'), 'image')
    assert.equal(inferKindFromExtension('mp4'), 'video')
    assert.equal(inferKindFromExtension('wav'), 'audio')
    assert.equal(inferKindFromExtension('htable'), 'table')
    assert.equal(inferKindFromExtension('pdf'), 'document')
  })
})

describe('materializePaths', () => {
  it('rejects directories and application bundles before creating imported files', async () => {
    const cwd = tempDir('omx-att-files-only-cwd-')
    const src = tempDir('omx-att-files-only-src-')
    const paths = [join(src, 'folder'), join(src, 'Example.app')]
    for (const path of paths) {
      mkdirSync(path)
      writeFileSync(join(path, 'keep.txt'), 'original')
    }
    const { results } = await materializePaths({
      sessionId: 'ses_files', paths, resolveCwd: async () => cwd,
      fs: { mkdirSync() { assert.fail('rejected directories must not create destinations') } },
    })
    assert.deepEqual(results.map(({ sourcePath, ok, error }) => ({ sourcePath, ok, error })),
      paths.map((sourcePath) => ({ sourcePath, ok: false, error: 'not-a-file' })))
    assert.equal(existsSync(join(cwd, 'assets')), false)
    for (const path of paths) assert.equal(readFileSync(join(path, 'keep.txt'), 'utf8'), 'original')
  })

  it('copies ordinary files and preserves sourcePath', async () => {
    const cwd = tempDir('omx-att-files-cwd-')
    const src = tempDir('omx-att-files-src-')
    const paths = [join(src, 'one.txt'), join(src, 'two.txt')]
    paths.forEach((path, index) => writeFileSync(path, `file ${index}`))
    const { results } = await materializePaths({
      sessionId: 'ses_files', paths, resolveCwd: async () => cwd,
    })
    assert.deepEqual(results.map((item) => item.sourcePath), paths)
    results.forEach((item, index) => {
      assert.equal(item.ok, true)
      assert.equal(readFileSync(join(cwd, item.relativePath), 'utf8'), `file ${index}`)
      assert.equal(readFileSync(paths[index], 'utf8'), `file ${index}`)
    })
  })

  it('rejects a missing sibling as not-a-file', async () => {
    const cwd = tempDir('omx-att-missing-cwd-')
    const srcDir = tempDir('omx-att-missing-src-')
    const good = join(srcDir, 'note.md')
    writeFileSync(good, '# hi')
    const missing = join(srcDir, 'gone.pdf')
    const { results } = await materializePaths({
      sessionId: 'ses_1',
      paths: [good, missing],
      resolveCwd: async () => cwd,
    })
    assert.equal(results.length, 2)
    assert.equal(results[0].ok, true)
    assert.equal(results[0].relativePath, 'assets/imported/note.md')
    assert.equal(results[0].kind, 'document')
    assert.equal(readFileSync(join(cwd, 'assets/imported/note.md'), 'utf8'), '# hi')
    assert.equal(results[1].ok, false)
    assert.equal(results[1].error, 'not-a-file')
  })

  it('does not overwrite same-name copies', async () => {
    const cwd = tempDir('omx-att-dup-')
    mkdirSync(join(cwd, 'assets', 'imported'), { recursive: true })
    writeFileSync(join(cwd, 'assets/imported/a.txt'), 'keep')
    const srcDir = tempDir('omx-att-dup-src-')
    const src = join(srcDir, 'a.txt')
    writeFileSync(src, 'new')
    const copied = await copyFileIntoImported({ cwd, sourceAbs: src })
    assert.equal(copied.name, 'a (1).txt')
    assert.equal(copied.relativePath, 'assets/imported/a (1).txt')
    assert.equal(readFileSync(join(cwd, 'assets/imported/a.txt'), 'utf8'), 'keep')
    assert.equal(readFileSync(copied.destAbs, 'utf8'), 'new')
  })

  it('publishes simultaneous same-name copies without overwriting either result', async () => {
    const cwd = tempDir('omx-att-concurrent-')
    const a = tempDir('omx-att-a-'); const b = tempDir('omx-att-b-')
    const first = join(a, 'note.md'); const second = join(b, 'note.md')
    writeFileSync(first, 'first'); writeFileSync(second, 'second')
    const copies = await Promise.all([first, second].map(sourceAbs => copyFileIntoImported({ cwd, sourceAbs })))
    assert.notEqual(copies[0].relativePath, copies[1].relativePath)
    assert.deepEqual(copies.map(row => readFileSync(row.destAbs, 'utf8')), ['first', 'second'])
  })

  it('propagates cancellation during streaming and removes the incomplete file', async () => {
    const cwd = tempDir('omx-att-abort-'); const source = join(tempDir('omx-att-abort-src-'), 'large.bin')
    writeFileSync(source, 'source')
    const controller = new AbortController()
    const copy = copyFileIntoImported({ cwd, sourceAbs: source, signal: controller.signal,
      fs: { createReadStream: () => Readable.from((async function* () {
        yield Buffer.alloc(1024)
        controller.abort()
        await new Promise(resolve => setTimeout(resolve, 5))
        yield Buffer.alloc(1024)
      })()) },
    })
    await assert.rejects(copy, { name: 'AbortError' })
    const { readdirSync } = await import('node:fs')
    assert.deepEqual(readdirSync(join(cwd, 'assets', 'imported')), [])
  })

  it('refuses changed source bytes before publishing a file', async () => {
    const cwd = tempDir('omx-att-digest-'); const source = join(tempDir('omx-att-digest-src-'), 'note.md')
    writeFileSync(source, 'changed')
    await assert.rejects(copyFileIntoImported({ cwd, sourceAbs: source, expectedDigest: '0'.repeat(64) }), /attachment-source-changed/)
    const { readdirSync } = await import('node:fs')
    assert.deepEqual(readdirSync(join(cwd, 'assets', 'imported')), [])
  })
})

describe('instantiateAssets', () => {
  it('copies visible library files under assets/imported/<id>/', async () => {
    const cwd = tempDir('omx-att-ast-cwd-')
    const vault = tempDir('omx-att-vault-')
    const hero = join(vault, 'hero.png')
    const extra = join(vault, 'pose.png')
    writeFileSync(hero, 'img')
    writeFileSync(extra, 'img2')
    const { results } = await instantiateAssets({
      sessionId: 'ses_1',
      assetIds: ['ast_1'],
      resolveCwd: async () => cwd,
      fetchAsset: async () => ({
        id: 'ast_1',
        name: '林晓',
        cover_file_id: 'fil_1',
        files: [
          { id: 'fil_1', real_path: hero, original_name: 'hero.png', visible: true },
          { id: 'fil_2', real_path: extra, original_name: 'pose.png', visible: true },
        ],
      }),
    })
    assert.equal(results[0].ok, true)
    assert.equal(results[0].kind, 'asset')
    assert.equal(results[0].relativePath, 'assets/imported/ast_1/hero.png')
    assert.deepEqual(results[0].files, [
      'assets/imported/ast_1/hero.png',
      'assets/imported/ast_1/pose.png',
    ])
    assert.equal(results[0].previewUrl, '/omnimux/assets/library/preview?id=ast_1&file=fil_1')
  })
})

describe('libraryPreviewUrl', () => {
  it('requires both asset id and cover file id', () => {
    assert.equal(libraryPreviewUrl('ast_1', 'fil_1'), '/omnimux/assets/library/preview?id=ast_1&file=fil_1')
    assert.equal(libraryPreviewUrl('ast_1', ''), '')
    assert.equal(libraryPreviewUrl('', 'fil_1'), '')
  })
})

describe('createComposerAttachmentsDispatcher', () => {
  it('returns 404 session-not-found when sessionQuery is missing', async () => {
    const dispatcher = createComposerAttachmentsDispatcher({ sessionQuery: null })
    const result = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/instantiate',
      body: { sessionId: 'ses_missing', assetIds: [] },
    })
    assert.equal(result.status, 404)
    assert.equal(result.body.error, 'session-not-found')
  })

  it('reports a missing library asset as a per-item result', async () => {
    const cwd = tempDir('omx-att-missing-asset-')
    const dispatcher = createComposerAttachmentsDispatcher({
      sessionQuery: {
        observeSession: async () => ({
          header: { cwd },
          [Symbol.dispose]() {},
        }),
      },
      fetchAsset: async () => { throw new ComposerAttachmentError('asset-not-found', 'asset not found') },
    })
    const result = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/instantiate',
      body: { sessionId: 'ses_ok', assetIds: ['ast_gone'] },
    })
    assert.equal(result.status, 200)
    assert.equal(result.body.results[0].ok, false)
    assert.equal(result.body.results[0].error, 'asset-not-found')
  })

  it('refuses cross-origin writes', async () => {
    const dispatcher = createComposerAttachmentsDispatcher({})
    const result = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/instantiate',
      body: { sessionId: 'ses', assetIds: [] },
      origin: 'https://evil.example',
    })
    assert.equal(result.status, 403)
    assert.equal(result.body.error, 'not-local')
  })

  it('reads sessionQuery at request time so a late inject is visible', async () => {
    const cwd = tempDir('omx-att-late-')
    const holder = { sessionQuery: null }
    const dispatcher = createComposerAttachmentsDispatcher({
      getSessionQuery: () => holder.sessionQuery,
      fetchAsset: async (id) => ({
        id,
        name: 'late',
        files: [{ id: 'fil_late', real_path: join(cwd, 'late.md'), original_name: 'late.md', visible: true }],
      }),
    })
    writeFileSync(join(cwd, 'late.md'), 'late')
    const before = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/instantiate',
      body: { sessionId: 'ses_late', assetIds: ['ast_late'] },
    })
    assert.equal(before.status, 404)
    holder.sessionQuery = {
      observeSession: async () => ({ header: { cwd }, [Symbol.dispose]() {} }),
    }
    const after = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/instantiate',
      body: { sessionId: 'ses_late', assetIds: ['ast_late'] },
    })
    assert.equal(after.status, 200)
    assert.equal(after.body.results[0].ok, true)
    assert.equal(after.body.results[0].relativePath, 'assets/imported/ast_late/late.md')
  })
})

describe('ComposerAttachmentError', () => {
  it('is constructible with a code', () => {
    const error = new ComposerAttachmentError('path-denied', 'no')
    assert.equal(error.code, 'path-denied')
  })
})

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
])

describe('composer-attachments /pick and /read-selected security contracts', () => {
  it('returns classified file and directory entries from /pick and maps picker-unsupported to 501', async () => {
    const root = tempDir('omx-att-pick-')
    const folder = join(root, '磁力片小课堂-第1期')
    const file = join(root, 'cover.png')
    mkdirSync(folder)
    writeFileSync(file, VALID_PNG)

    const dispatcher = createComposerAttachmentsDispatcher({
      getNativeFilePicker: () => ({
        async pick(kind, options) {
          assert.equal(kind, 'file-or-directory')
          assert.equal(options.multiple, true)
          return { path: folder, paths: [folder, file] }
        },
      }),
    })
    const ok = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/pick',
      body: { kind: 'file-or-directory', multiple: true },
    })
    assert.equal(ok.status, 200)
    assert.deepEqual(ok.body.entries, [
      { path: folder, kind: 'directory', name: '磁力片小课堂-第1期' },
      { path: file, kind: 'file', name: 'cover.png' },
    ])

    const unsupported = createComposerAttachmentsDispatcher({
      getNativeFilePicker: () => ({
        async pick() {
          throw Object.assign(new Error('not supported'), { code: 'picker-unsupported' })
        },
      }),
    })
    const res501 = await unsupported.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/pick',
      body: { kind: 'file-or-directory' },
    })
    assert.equal(res501.status, 501)
    assert.equal(res501.body.error, 'picker-unsupported')

    // Reading the web-picked PNG succeeds once with security headers, then fails replay.
    const readOnce = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: file },
    })
    assert.equal(readOnce.status, 200)
    assert.equal(readOnce.headers['Content-Type'], 'image/png')
    assert.equal(readOnce.headers['X-Content-Type-Options'], 'nosniff')
    assert.equal(readOnce.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
    assert.equal(readOnce.headers['Cross-Origin-Resource-Policy'], 'same-origin')
    assert.deepEqual(readOnce.rawBody, VALID_PNG)

    const replay = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: file },
    })
    assert.equal(replay.status, 403)
    assert.equal(replay.body.error, 'selection-not-authorized')
  })

  it('rejects unauthorized paths, symlinks, sensitive files, oversized files, and SVG disguised as PNG', async () => {
    const root = tempDir('omx-att-read-sec-')
    const rawPng = join(root, 'plain.png')
    const svgPng = join(root, 'fake.png')
    const bigPng = join(root, 'big.png')
    const realFile = join(root, 'real.png')
    const linkFile = join(root, 'link.png')
    const envDir = join(root, '.ssh')
    const envFile = join(envDir, 'id_rsa')
    const omxCredDir = join(root, '.omnimux', 'credentials')
    const omxCredFile = join(omxCredDir, 'token.png')
    mkdirSync(envDir)
    mkdirSync(omxCredDir, { recursive: true })
    writeFileSync(rawPng, VALID_PNG)
    writeFileSync(svgPng, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    writeFileSync(bigPng, Buffer.concat([VALID_PNG, Buffer.alloc(20 * 1024 * 1024)]))
    writeFileSync(realFile, VALID_PNG)
    symlinkSync(realFile, linkFile)
    writeFileSync(envFile, VALID_PNG)
    writeFileSync(omxCredFile, VALID_PNG)

    const dispatcher = createComposerAttachmentsDispatcher({})

    // Unauthorized bare path
    const unauth = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: rawPng },
    })
    assert.equal(unauth.status, 403)
    assert.equal(unauth.body.error, 'selection-not-authorized')

    // Sensitive path refused even if desktop claimed authorization
    const sensitive = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: envFile },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(sensitive.status, 403)
    assert.equal(sensitive.body.error, 'path-denied')

    // DSH / OmniMux credential store path refused even if desktop claimed authorization
    const omxSensitive = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: omxCredFile },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(omxSensitive.status, 403)
    assert.equal(omxSensitive.body.error, 'path-denied')

    // Symlink refused
    const symlinkRes = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: linkFile },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(symlinkRes.status, 403)
    assert.equal(symlinkRes.body.error, 'path-denied')

    // SVG disguised as PNG refused by magic bytes
    const svgSt = statSync(svgPng)
    const svgRes = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: svgPng },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p, dev: svgSt.dev, ino: svgSt.ino })),
    })
    assert.equal(svgRes.status, 415)
    assert.equal(svgRes.body.error, 'unsupported-media-type')

    // Oversized image > 20 MB refused
    const bigSt = statSync(bigPng)
    const bigRes = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: bigPng },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p, dev: bigSt.dev, ino: bigSt.ino })),
    })
    assert.equal(bigRes.status, 413)
    assert.equal(bigRes.body.error, 'file-too-large')

    // Cross-origin write refused
    const cross = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: rawPng },
      origin: 'https://evil.example',
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(cross.status, 403)
    assert.equal(cross.body.error, 'not-local')
  })

  it('rejects credentials inside suffixed .omnimux-* profile directories', async () => {
    const root = tempDir('omx-att-profile-dir-')
    const customCredDir = join(root, '.omnimux-custom', 'credentials')
    const customCredFile = join(customCredDir, 'token.png')
    mkdirSync(customCredDir, { recursive: true })
    writeFileSync(customCredFile, VALID_PNG)

    const dispatcher = createComposerAttachmentsDispatcher({})
    const res = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/composer/attachments/read-selected',
      body: { path: customCredFile },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(res.status, 403)
    assert.equal(res.body.error, 'path-denied')
  })
})
