import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { VideoError } from '../errors.js'
import { resolveExecutableScriptPath } from './python-runtime.js'

test('resolveExecutableScriptPath returns normal filesystem paths untouched', async () => {
  const path = '/opt/plugins/omnimux-video/scripts/depth_engine.py'
  assert.equal(await resolveExecutableScriptPath(path), path)
  const fileUrl = new URL('../../scripts/depth_engine.py', import.meta.url)
  const resolved = await resolveExecutableScriptPath(fileUrl)
  assert.ok(resolved.endsWith('/scripts/depth_engine.py'))
  assert.equal((await stat(resolved)).isFile(), true)
})

test('resolveExecutableScriptPath resolves all three bundled Python scripts on disk', async () => {
  for (const name of ['depth_engine.py', 'matting_engine.py', 'stems_engine.py']) {
    const resolved = await resolveExecutableScriptPath(new URL(`../../scripts/${name}`, import.meta.url))
    assert.equal((await stat(resolved)).isFile(), true, name)
  }
})

test('resolveExecutableScriptPath prefers .asar.unpacked sibling for POSIX and Windows paths', async () => {
  const posixIn = '/Applications/App.app/Contents/Resources/app.asar/node_modules/omnimux-video/scripts/depth_engine.py'
  const posixOut = '/Applications/App.app/Contents/Resources/app.asar.unpacked/node_modules/omnimux-video/scripts/depth_engine.py'
  const checked = []
  assert.equal(
    await resolveExecutableScriptPath(posixIn, {
      statPath: async (p) => {
        checked.push(p)
        return { isFile: () => p === posixOut }
      },
    }),
    posixOut,
  )
  assert.deepEqual(checked, [posixOut])

  const winIn = 'C:\\Apps\\OmniMux\\resources\\app.asar\\node_modules\\omnimux-video\\scripts\\matting_engine.py'
  const winOut = 'C:\\Apps\\OmniMux\\resources\\app.asar.unpacked\\node_modules\\omnimux-video\\scripts\\matting_engine.py'
  assert.equal(
    await resolveExecutableScriptPath(winIn, {
      statPath: async (p) => ({ isFile: () => p === winOut }),
    }),
    winOut,
  )

  // Nested/adjacent .asar segments target the innermost archive boundary and preserve casing.
  const nestedIn = '/outer/foo.asar/app.ASAR/node_modules/omnimux-video/scripts/depth_engine.py'
  const nestedOut = '/outer/foo.asar/app.ASAR.unpacked/node_modules/omnimux-video/scripts/depth_engine.py'
  assert.equal(
    await resolveExecutableScriptPath(nestedIn, {
      statPath: async (p) => ({ isFile: () => p === nestedOut }),
    }),
    nestedOut,
  )
})

test('resolveExecutableScriptPath stages script bytes into tmpDir with mode 0o600 when .asar.unpacked is absent or not a file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'video-script-stage-'))
  try {
    const archivePath = '/Applications/App.app/Contents/Resources/app.asar/node_modules/omnimux-video/scripts/stems_engine.py'
    const payload = Buffer.from('#!/usr/bin/env python3\nprint("ok")\n')
    const staged = await resolveExecutableScriptPath(archivePath, {
      tmpDir: dir,
      statPath: async () => {
        const err = new Error('missing')
        err.code = 'ENOENT'
        throw err
      },
      readScript: async (p) => {
        assert.equal(p, archivePath)
        return payload
      },
    })
    assert.equal(staged, join(dir, 'stems_engine.py'))
    assert.deepEqual(await readFile(staged), payload)
    assert.equal((await stat(staged)).mode & 0o777, 0o600)

    // Directory at unpackedPath must not be treated as a script file.
    const stagedFromDir = await resolveExecutableScriptPath(archivePath, {
      tmpDir: dir,
      statPath: async () => ({ isFile: () => false }),
      readScript: async () => payload,
    })
    assert.equal(stagedFromDir, join(dir, 'stems_engine.py'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolveExecutableScriptPath rethrows unexpected stat errors and fails with video-script-unavailable when unstageable', async () => {
  const archivePath = '/Applications/App.app/Contents/Resources/app.asar/node_modules/omnimux-video/scripts/depth_engine.py'
  await assert.rejects(
    () => resolveExecutableScriptPath(archivePath, {
      statPath: async () => {
        const err = new Error('permission denied')
        err.code = 'EACCES'
        throw err
      },
    }),
    (err) => err?.code === 'EACCES',
  )
  await assert.rejects(
    () => resolveExecutableScriptPath(archivePath, {
      statPath: async () => {
        const err = new Error('missing')
        err.code = 'ENOENT'
        throw err
      },
    }),
    (err) => err instanceof VideoError && err.code === 'video-script-unavailable',
  )
})
