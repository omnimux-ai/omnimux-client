import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { createAttachmentStore } from '@omnimux/client-shared/attachments-store'
import { zh, en } from '../locales.js'
import { COMPOSER_FILES_GLOBAL } from '../attachments/native-files-bridge.js'
import {
  basenameOfLocalPath,
  createLocalPickerController,
  inferLocalMime,
  normalizeLocalPath,
} from './local-picker.js'

const makeT = (dict) => (key, vars) => {
  const raw = dict[key] || key
  return raw.replace(/\{(\w+)\}/g, (match, name) => (vars?.[name] == null ? match : String(vars[name])))
}

function createFixture(overrides = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><html><head></head><body data-dsh-desktop-platform="${overrides.platform || 'darwin'}">
    <div data-composer-card>
      <button aria-haspopup="listbox" aria-expanded="false">+</button>
      <input type="file" hidden />
    </div>
  </body></html>`)
  const doc = dom.window.document
  const win = dom.window
  const store = createAttachmentStore()
  const notices = []
  let revealed = 0
  win.__omnimuxComposerActions = {
    revealAttachments() { revealed += 1 },
  }
  const controller = createLocalPickerController(doc, {
    t: makeT(overrides.dict || zh),
    store,
    getCurrentSessionId: () => overrides.sessionId ?? 'ses_1',
    notify: (msg) => notices.push(msg),
    windowObj: win,
    desktop: overrides.desktop,
    fetchImpl: overrides.fetchImpl,
    now: overrides.now,
  })
  return { dom, doc, win, store, notices, controller, get revealed() { return revealed } }
}

describe('local-picker path helpers', () => {
  it('normalizes POSIX and Windows paths and extracts basenames', () => {
    assert.equal(normalizeLocalPath('/Users/demo/磁力片小课堂/'), '/Users/demo/磁力片小课堂')
    assert.equal(normalizeLocalPath('///'), '/')
    assert.equal(normalizeLocalPath('C:\\work\\shots\\'), 'C:\\work\\shots')
    assert.equal(basenameOfLocalPath('/Users/demo/磁力片小课堂/'), '磁力片小课堂')
    assert.equal(basenameOfLocalPath('/Users/demo/clip.mp4'), 'clip.mp4')
    assert.equal(inferLocalMime('photo.PNG'), 'image/png')
    assert.equal(inferLocalMime('vector.svg'), '')
    assert.equal(inferLocalMime('clip.mp4'), '')
  })
})

describe('createLocalPickerController', () => {
  it('opens combined file-or-directory picker on macOS desktop, routes raster images natively, and adds folder and file cards', async () => {
    const calls = []
    const nativeAdded = []
    const f = createFixture({
      platform: 'darwin',
      desktop: {
        protocolVersion: 1,
        filePicker: {
          version: 1,
          async open(req) {
            calls.push(req)
            return {
              ok: true,
              path: '/Users/demo/磁力片小课堂-第1期',
              paths: [
                '/Users/demo/磁力片小课堂-第1期',
                '/Users/demo/demo.mp4',
                '/Users/demo/cover.png',
              ],
              entries: [
                { path: '/Users/demo/磁力片小课堂-第1期', kind: 'directory' },
                { path: '/Users/demo/demo.mp4', kind: 'file' },
                { path: '/Users/demo/cover.png', kind: 'file' },
              ],
            }
          },
        },
      },
      fetchImpl: async (url, init) => {
        assert.equal(url, '/omnimux/composer/attachments/read-selected')
        const body = JSON.parse(init.body)
        assert.equal(body.path, '/Users/demo/cover.png')
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        })
      },
    })
    f.win[COMPOSER_FILES_GLOBAL] = {
      ses_1: {
        list: () => [],
        async add(files) {
          nativeAdded.push(...files.map((file) => ({ name: file.name, type: file.type })))
          return { ok: true }
        },
      },
    }

    f.controller.openFile('ses_1')
    await new Promise((resolve) => setTimeout(resolve, 25))

    assert.equal(calls.length, 1)
    assert.equal(calls[0].kind, 'file-or-directory')
    assert.equal(calls[0].multiple, true)
    assert.deepEqual(nativeAdded, [{ name: 'cover.png', type: 'image/png' }])
    const rows = f.store.getSnapshot('ses_1')
    assert.equal(rows.length, 2)
    assert.equal(rows[0].kind, 'folder')
    assert.equal(rows[0].title, '磁力片小课堂-第1期')
    assert.equal(rows[0].extension, 'FOLDER')
    assert.equal(rows[1].kind, 'video')
    assert.equal(rows[1].title, 'demo.mp4')
    assert.equal(rows[1].metadata.localFile, true)
    assert.equal(f.notices.length, 0)
    assert.equal(f.revealed, 1)
    f.controller.dispose()
  })

  it('stays silent on cancel and falls back to a local file card when read-selected rejects an image', async () => {
    let mode = 'cancel'
    const f = createFixture({
      platform: 'darwin',
      desktop: {
        protocolVersion: 1,
        filePicker: {
          version: 1,
          async open() {
            if (mode === 'cancel') return { ok: true, path: null, paths: [], entries: [] }
            return {
              ok: true,
              path: '/Users/demo/huge.png',
              paths: ['/Users/demo/huge.png'],
              entries: [{ path: '/Users/demo/huge.png', kind: 'file' }],
            }
          },
        },
      },
      fetchImpl: async () => new Response(JSON.stringify({ error: 'file-too-large' }), { status: 413 }),
    })
    f.win[COMPOSER_FILES_GLOBAL] = {
      ses_1: {
        list: () => [],
        async add() { assert.fail('rejected image must not be sent as empty native upload') },
      },
    }

    let now = 1000
    const ctrl = createLocalPickerController(f.doc, {
      t: makeT(zh),
      store: f.store,
      getCurrentSessionId: () => 'ses_1',
      notify: (msg) => f.notices.push(msg),
      windowObj: f.win,
      desktop: {
        protocolVersion: 1,
        filePicker: {
          version: 1,
          async open() {
            if (mode === 'cancel') return { ok: true, path: null, paths: [], entries: [] }
            return {
              ok: true,
              path: '/Users/demo/huge.png',
              paths: ['/Users/demo/huge.png'],
              entries: [{ path: '/Users/demo/huge.png', kind: 'file' }],
            }
          },
        },
      },
      fetchImpl: async () => new Response(JSON.stringify({ error: 'file-too-large' }), { status: 413 }),
      now: () => now,
    })

    ctrl.openFile('ses_1')
    await new Promise((resolve) => setTimeout(resolve, 15))
    assert.equal(f.store.getSnapshot('ses_1').length, 0)
    assert.equal(f.notices.length, 0)

    mode = 'huge'
    now = 2000
    ctrl.openFile('ses_1')
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(f.store.getSnapshot('ses_1').length, 1)
    assert.equal(f.store.getSnapshot('ses_1')[0].kind, 'image')
    assert.equal(f.store.getSnapshot('ses_1')[0].title, 'huge.png')
    assert.equal(f.store.getSnapshot('ses_1')[0].metadata.localFile, true)
    ctrl.dispose()
    f.controller.dispose()
  })

  it('shows a two-option popover on Windows desktop and when legacy macOS shell rejects file-or-directory', async () => {
    const pickedKinds = []
    const winFixture = createFixture({
      platform: 'win32',
      desktop: {
        protocolVersion: 1,
        filePicker: {
          version: 1,
          async open(req) {
            pickedKinds.push(req.kind)
            return { ok: true, path: 'C:\\素材', paths: ['C:\\素材'] }
          },
        },
      },
    })
    winFixture.controller.openFile('ses_1')
    const popover = winFixture.doc.getElementById('omnimux-local-picker-popover')
    assert.ok(popover)
    assert.equal(popover.getAttribute('role'), 'menu')
    const folderBtn = popover.querySelector('[data-pick-kind="directory"]')
    assert.equal(folderBtn.textContent.trim(), '选择文件夹')
    folderBtn.click()
    await new Promise((resolve) => setTimeout(resolve, 15))
    assert.deepEqual(pickedKinds, ['directory'])
    assert.equal(winFixture.doc.getElementById('omnimux-local-picker-popover'), null)
    const winRows = winFixture.store.getSnapshot('ses_1')
    assert.equal(winRows.length, 1)
    assert.equal(winRows[0].kind, 'folder')
    assert.equal(winRows[0].title, '素材')
    assert.equal(winRows[0].extension, 'FOLDER')
    winFixture.controller.dispose()

    const legacyFixture = createFixture({
      platform: 'darwin',
      dict: en,
      desktop: {
        protocolVersion: 1,
        filePicker: {
          version: 1,
          async open() {
            return { ok: false, error: 'picker-invalid-request' }
          },
        },
      },
    })
    legacyFixture.controller.openFile('ses_1')
    await new Promise((resolve) => setTimeout(resolve, 15))
    const legacyPopover = legacyFixture.doc.getElementById('omnimux-local-picker-popover')
    assert.ok(legacyPopover)
    assert.equal(legacyPopover.querySelector('[data-pick-kind="file"]').textContent.trim(), 'Choose files')
    legacyFixture.controller.dispose()
    assert.equal(legacyFixture.doc.getElementById('omnimux-local-picker-popover'), null)
  })

  it('uses /omnimux/composer/attachments/pick on Web and falls back to native file input on 501', async () => {
    const f = createFixture({
      desktop: {},
      fetchImpl: async (url) => {
        assert.equal(url, '/omnimux/composer/attachments/pick')
        return new Response(JSON.stringify({
          path: '/tmp/web-folder',
          paths: ['/tmp/web-folder'],
          entries: [{ path: '/tmp/web-folder', kind: 'directory', name: 'web-folder' }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      },
    })
    f.controller.openFile('ses_1')
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(f.store.getSnapshot('ses_1')[0].kind, 'folder')
    assert.equal(f.store.getSnapshot('ses_1')[0].title, 'web-folder')
    f.controller.dispose()

    const fallbackFixture = createFixture({
      desktop: {},
      fetchImpl: async () => new Response(JSON.stringify({ error: 'picker-unsupported' }), { status: 501 }),
    })
    let clicked = 0
    fallbackFixture.doc.querySelector('input[type="file"]').click = () => { clicked += 1 }
    fallbackFixture.controller.openFile('ses_1')
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(clicked, 1)
    fallbackFixture.controller.dispose()
  })

  it('reports duplicates and respects MAX_ATTACHMENTS quota', async () => {
    const f = createFixture({
      platform: 'darwin',
      desktop: { protocolVersion: 1, filePicker: { version: 1, async open() { return { ok: true, path: null, paths: [] } } } },
    })
    await f.controller.ingestPickedEntries('ses_1', [
      { path: '/Users/demo/dirA', kind: 'directory' },
      { path: '/Users/demo/dirA/', kind: 'directory' },
    ])
    assert.equal(f.store.getSnapshot('ses_1').length, 1)
    assert.match(f.notices.at(-1), /已在会话中/)

    const many = Array.from({ length: 22 }, (_, i) => ({ path: `/Users/demo/d${i}`, kind: 'directory' }))
    await f.controller.ingestPickedEntries('ses_1', many)
    assert.equal(f.store.getSnapshot('ses_1').length, 20)
    assert.match(f.notices.at(-1), /上限/)
    f.controller.dispose()
  })

  it('places two-option popover below the composer card when composer sits at top and above at bottom', () => {
    let now = 1000
    const f = createFixture({
      platform: 'win32',
      now: () => now,
      desktop: { protocolVersion: 1, filePicker: { version: 1, async open() { return { ok: true, path: null, paths: [] } } } },
    })
    f.win.innerHeight = 900
    const card = f.doc.querySelector('[data-composer-card]')
    const plusBtn = card.querySelector('button[aria-haspopup="listbox"]')

    card.getBoundingClientRect = () => ({ top: 200, bottom: 320, left: 300, right: 980, width: 680, height: 120 })
    plusBtn.getBoundingClientRect = () => ({ top: 280, bottom: 308, left: 312, right: 340, width: 28, height: 28 })
    f.controller.openFile('ses_1')
    const topPop = f.doc.getElementById('omnimux-local-picker-popover')
    assert.equal(topPop.getAttribute('data-placement'), 'bottom')
    assert.equal(topPop.style.top, '326px')

    now = 3000
    card.getBoundingClientRect = () => ({ top: 760, bottom: 880, left: 300, right: 980, width: 680, height: 120 })
    plusBtn.getBoundingClientRect = () => ({ top: 840, bottom: 868, left: 312, right: 340, width: 28, height: 28 })
    f.controller.openFile('ses_1')
    const botPop = f.doc.getElementById('omnimux-local-picker-popover')
    assert.equal(botPop.getAttribute('data-placement'), 'top')
    assert.equal(botPop.style.top, '666px')
    f.controller.dispose()
  })
})
