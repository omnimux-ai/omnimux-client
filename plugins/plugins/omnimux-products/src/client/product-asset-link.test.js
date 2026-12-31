import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { runInNewContext } from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const formPageJsx = readFileSync(join(here, 'ProductFormPage.jsx'), 'utf8')
const localesJs = readFileSync(join(here, 'locales.js'), 'utf8')

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./ProductMediaSection.jsx', import.meta.url))],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'dsh-ui-kit'],
  logLevel: 'silent',
})

function loadExports() {
  const context = {
    module: { exports: {} },
    require(name) {
      if (name === 'react') return React
      if (name === 'react/jsx-runtime') {
        return {
          jsx: (type, props) => React.createElement(type, props),
          jsxs: (type, props) => React.createElement(type, props),
          Fragment: React.Fragment,
        }
      }
      if (name === 'dsh-ui-kit') {
        return {
          Button: (props) => React.createElement('button', props),
          IconButton: (props) => React.createElement('button', props),
          InputField: (props) => React.createElement('input', props),
        }
      }
      throw new Error(`unexpected dependency ${name}`)
    },
  }
  runInNewContext(bundle.outputFiles[0].text, context)
  return context.module.exports
}

const { CoverDropzone, MediaItem } = loadExports()
const t = (k) => k

describe('Product media multi-format & asset-link UI contract', () => {
  it('CoverDropzone exposes file, folder, and asset library link actions', () => {
    const html = renderToString(React.createElement(CoverDropzone, {
      t,
      onAddPaths: () => {},
      onPick: async () => [],
      onOpenAssetPicker: () => {},
    }))
    assert.match(html, /add\.pickFiles/)
    assert.match(html, /add\.pickFolders/)
    assert.match(html, /add\.linkAsset/)
  })

  it('MediaItem shows asset badge for linked items, warning badge for missing links, and restricts cover action to live images', () => {
    const imgHtml = renderToString(React.createElement(MediaItem, {
      t,
      file: { id: 'm1', source: 'asset-ref', status: 'linked', kind: 'image', original_name: 'hero.png', asset_ref: { asset_id: 'ast_1', asset_cite: '@角色/林晓' } },
      index: 0,
      coverId: 'm1',
      previewOf: () => '/preview/m1',
      actions: { onSetCover: () => {}, onRemove: () => {}, onPreview: () => {} },
    }))
    assert.match(imgHtml, /media\.sourceAsset/)
    assert.match(imgHtml, /add\.shots\.isCover/)
    assert.match(imgHtml, /media\.unlinkMedia/)

    const missingHtml = renderToString(React.createElement(MediaItem, {
      t,
      file: { id: 'm2', source: 'asset-ref', status: 'missing', kind: 'image', original_name: 'gone.png', asset_ref: { asset_id: 'ast_gone' } },
      index: 1,
      coverId: null,
      previewOf: () => '/preview/m2',
      actions: { onSetCover: () => {}, onRemove: () => {}, onPreview: () => {} },
    }))
    assert.match(missingHtml, /media\.assetMissing/)
    assert.match(missingHtml, /is-missing/)
    assert.doesNotMatch(missingHtml, /detail\.primary/)
    assert.doesNotMatch(missingHtml, /media\.previewItem/)

    for (const [kind, name] of [['directory', 'pack'], ['video', 'clip.mp4'], ['audio', 'voice.wav'], ['text', 'notes.md']]) {
      const html = renderToString(React.createElement(MediaItem, {
        t,
        file: { id: `m_${kind}`, source: 'managed', status: 'ok', kind, is_dir: kind === 'directory', original_name: name, size: 128, entries_count: 3 },
        index: 0,
        coverId: null,
        previewOf: () => '',
        actions: { onSetCover: () => {}, onRemove: () => {}, onPreview: () => {} },
      }))
      assert.match(html, /media\.previewItem/, kind)
      assert.doesNotMatch(html, /detail\.primary/, kind)
      assert.doesNotMatch(html, /add\.shots\.isCover/, kind)
    }
  })

  it('ProductFormPage guards Escape when any modal dialog is open and locales define zero middots', () => {
    assert.match(formPageJsx, /if \(event\.key !== 'Escape' \|\| pendingLeave\) return/)
    assert.match(formPageJsx, /document\.querySelector\?\.\('\[role="dialog"\]'\)/)
    assert.equal(localesJs.includes('·'), false)
  })

  it('highlights unsaved index-0 asset-ref image as cover and hides preview for unsaved multi-file whole-asset refs', () => {
    const unsavedCoverHtml = renderToString(React.createElement(MediaItem, {
      t,
      file: { source: 'asset-ref', status: 'linked', kind: 'image', original_name: 'new.png', asset_ref: { asset_id: 'ast_new' } },
      index: 0,
      coverId: null,
      previewOf: () => '/preview/new',
      actions: { onSetCover: () => {}, onRemove: () => {}, onPreview: () => {} },
    }))
    assert.match(unsavedCoverHtml, /is-cover/)
    assert.match(unsavedCoverHtml, /add\.shots\.isCover/)

    const unsavedMultiHtml = renderToString(React.createElement(MediaItem, {
      t,
      file: { source: 'asset-ref', status: 'linked', kind: 'directory', is_dir: true, original_name: 'pack', asset_ref: { asset_id: 'ast_pack' } },
      index: 1,
      coverId: null,
      previewOf: () => '',
      actions: { onSetCover: () => {}, onRemove: () => {}, onPreview: () => {} },
    }))
    assert.doesNotMatch(unsavedMultiHtml, /media\.previewItem/)

    const previewModalJsx = readFileSync(join(here, 'ProductMaterialPreviewModal.jsx'), 'utf8')
    assert.match(previewModalJsx, /const useDirectAsset = isAssetRef && \(!productId \|\| !file\?\.id\)/)
  })
})
