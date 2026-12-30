import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isEditableTextPath, parseSidebarFileAddress } from '../src/sidebar/address.ts'
import {
  registerSidebarDocumentExtensions,
  SIDEBAR_EDITOR_ID,
  SIDEBAR_VIDEO_ID,
  SIDEBAR_ARCHIVE_ID,
  SIDEBAR_SQLITE_ID,
  SIDEBAR_FONT_ID,
  SIDEBAR_EXT_IMAGE_ID,
} from '../src/sidebar/register.ts'

test('parseSidebarFileAddress decodes session, path, and optional hostId', () => {
  const parsed = parseSidebarFileAddress('dsh-resource://file/session/s%201//tmp/a%20b.mp4?host=remote-1')
  assert.deepEqual(parsed, { sessionId: 's 1', path: '/tmp/a b.mp4', hostId: 'remote-1' })
  assert.equal(parseSidebarFileAddress('dsh-resource://file/absolute/tmp/a.mp4'), undefined)
})

test('sidebar document previews keep DSH built-in renderers first and dispose cleanly', () => {
  const defs: { id: string; extensions: readonly string[]; priority?: string }[] = [
    { id: 'dsh/markdown', extensions: ['md'], priority: 'builtin' },
    { id: 'dsh/code', extensions: ['ts', 'js', 'json'], priority: 'builtin' },
  ]
  const slotRegs: string[] = []
  const slotSpecs: Record<string, unknown>[] = []
  let active = 0
  const ctx = {
    documentPreviews: {
      register(def: { id: string; extensions: readonly string[]; priority?: string }) {
        defs.push(def)
        active++
        return () => {
          const idx = defs.indexOf(def)
          if (idx >= 0) defs.splice(idx, 1)
          active--
        }
      },
    },
    slots: {
      inject(name: string, register: () => () => void) {
        slotRegs.push(name)
        const undo = register()
        active++
        return () => {
          undo()
          active--
        }
      },
      register(spec: Record<string, unknown>) {
        slotSpecs.push(spec)
        return () => {}
      },
    },
    locale: { bind: () => (k: string) => k },
  }

  const dispose = registerSidebarDocumentExtensions(ctx, {
    namespace: 'tool.viewer',
    loadStage: async () => ({}),
    getCachedStage: () => null,
    makeLazy: () => () => null,
  })

  // Built-in Markdown stays ahead of our secondary `builtin` Editor renderer
  const mdMatches = defs.filter(d => d.extensions.includes('md'))
  assert.equal(mdMatches[0]?.id, 'dsh/markdown')
  assert.equal(mdMatches[1]?.id, SIDEBAR_EDITOR_ID)

  // Switcher editor excludes extensions unmatched by DSH built-ins so PLAIN_BODY_ID stays default
  const editorDef = defs.find(d => d.id === SIDEBAR_EDITOR_ID)
  assert.ok(editorDef)
  for (const excluded of ['txt', 'text', 'json5', 'sass', 'dockerfile', 'gitignore', 'astro']) {
    assert.equal(editorDef.extensions.includes(excluded), false, `expected ${excluded} excluded from switcher editor`)
  }
  for (const included of ['md', 'ts', 'json', 'csv', 'tsv', 'html', 'log']) {
    assert.equal(editorDef.extensions.includes(included), true, `expected ${included} included in switcher editor`)
  }
  for (const path of ['notes.txt', 'README', 'Makefile', 'Dockerfile', '.gitignore', 'config.json5']) {
    assert.equal(isEditableTextPath(path), true, `expected header edit enabled for ${path}`)
  }

  // Header edit action injects real tab sessionId
  const headerActionSpec = slotSpecs.find(s => s.name === 'sidebar.right.tab.document.actions')
  assert.ok(headerActionSpec)
  assert.equal(typeof headerActionSpec.inject, 'function')
  assert.deepEqual((headerActionSpec.inject as (sid: string) => { sessionId: string })('sess-42'), { sessionId: 'sess-42' })

  // Binary formats are claimed by extension priority
  for (const [ext, expectedId] of [
    ['mp4', SIDEBAR_VIDEO_ID],
    ['zip', SIDEBAR_ARCHIVE_ID],
    ['sqlite', SIDEBAR_SQLITE_ID],
    ['woff2', SIDEBAR_FONT_ID],
    ['psd', SIDEBAR_EXT_IMAGE_ID],
  ] as const) {
    const match = defs.find(d => d.extensions.includes(ext) && d.priority === 'extension')
    assert.equal(match?.id, expectedId, `expected ${ext} -> ${expectedId}`)
  }

  assert.ok(slotRegs.includes('sidebar.right.tab.document'))
  assert.ok(slotRegs.includes('sidebar.right.tab.document.action'))
  assert.ok(slotRegs.includes('sidebar.right.tab.document.actions'))
  assert.ok(slotRegs.includes('sidebar.right.tab.document.unpreviewable'))

  dispose()
  assert.equal(active, 0)
  assert.equal(defs.length, 2)
})
