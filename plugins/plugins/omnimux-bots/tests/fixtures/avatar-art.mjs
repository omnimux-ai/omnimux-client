import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'

const sourceDir = fileURLToPath(new URL('../../src/client/', import.meta.url))

/** Build the actual JSX renderer and its SSR dependencies as one Node module. */
export async function loadBotAvatarFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'omnimux-avatar-art-'))
  const outfile = join(directory, 'avatar-art.cjs')
  const dom = new JSDOM('<!doctype html>')
  try {
    await build({
      stdin: {
        contents: `
export { AvatarPicker, BotAvatar, AVATAR_COMPACT_MAX } from './avatar-art.jsx'
export * as React from 'react'
export { renderToStaticMarkup } from 'react-dom/server'
`,
        resolveDir: sourceDir,
        loader: 'js',
      },
      absWorkingDir: sourceDir,
      outfile,
      bundle: true,
      format: 'cjs',
      platform: 'node',
      jsx: 'automatic',
      loader: { '.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
      plugins: [dshPrimitivesForTest()],
      logLevel: 'silent',
    })
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.assign(globalThis, { window: dom.window, document: dom.window.document })
    try {
      const { default: avatar } = await import(pathToFileURL(outfile))
      return { ...avatar, dispose: () => dom.window.close() }
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
      else delete globalThis.window
      if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
      else delete globalThis.document
    }
  } catch (error) {
    dom.window.close()
    throw error
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
