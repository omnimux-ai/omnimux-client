import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { createArtifactStore } from '../artifacts.js'
import { createAssetsDispatcher, registerAssetsRoutes } from '../http-routes.js'
import { createLibraryStore } from '../library.js'
import { createMappingStore } from '../mappings.js'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..', '..', '..', '..')
const nodeRequire = createRequire(import.meta.url)

function dshKitStub() {
  return `
    const React = require('react')
    export const Badge = ({ children, className }) => React.createElement('span', { className }, children)
    export const Button = ({ children, leadingIcon, loading, disabled, onClick, className, title, ...rest }) =>
      React.createElement('button', {
        type: 'button',
        disabled: Boolean(disabled || loading),
        onClick,
        className,
        title,
        'aria-label': rest['aria-label'],
        'aria-pressed': rest['aria-pressed'],
      }, leadingIcon, children)
    export const IconButton = ({ children, disabled, onClick, className, title, ...rest }) =>
      React.createElement('button', {
        type: 'button',
        disabled: Boolean(disabled),
        onClick,
        className,
        title,
        'aria-label': rest['aria-label'],
      }, children)
    export const DropdownSelect = ({ value, options, onChange, disabled, ...rest }) =>
      React.createElement('select', {
        value,
        disabled,
        'aria-label': rest['aria-label'],
        onChange: (e) => onChange?.(e.target.value),
      }, (options || []).map((o) => React.createElement('option', { key: o.value, value: o.value }, o.label)))
    export const EmptyState = ({ title, description }) =>
      React.createElement('div', { 'data-kit': 'EmptyState' }, title, description)
    export const MediaCard = ({ coverNode, title, subtitle, metaNode, badgeNode, actionsNode, onClick, className = '', ...rest }) =>
      React.createElement('div', {
        className: 'dshUk-MediaCard-card ' + className,
        onClick,
        role: 'button',
        tabIndex: 0,
        'data-type': rest['data-type'],
      }, coverNode, badgeNode, title, subtitle, metaNode, actionsNode)
    export const Table = ({ children, className }) => React.createElement('table', { className }, children)
    export const TableHeader = ({ children }) => React.createElement('thead', null, children)
    export const TableBody = ({ children }) => React.createElement('tbody', null, children)
    export const TableRow = React.forwardRef(({ children, ...props }, ref) =>
      React.createElement('tr', { ref, ...props }, children))
    export const TableHead = ({ children, className }) => React.createElement('th', { className }, children)
    export const TableCell = ({ children, className, onClick }) => React.createElement('td', { className, onClick }, children)
    export const IconEllipsisOutline16 = () => React.createElement('span', null, '...')
    export const IconTrashOutline16 = () => React.createElement('span', null, 'x')
    export const createPortalSafe = (node) => node
  `
}

async function bundleEntry() {
  const entry = `
    export { AssetBrowse } from ${JSON.stringify(join(here, 'AssetBrowse.jsx'))}
    export { AssetGrid } from ${JSON.stringify(join(here, 'AssetGrid.jsx'))}
    export { AssetPreviewModal } from ${JSON.stringify(join(here, 'AssetPreviewModal.jsx'))}
    export { GenerationsView } from ${JSON.stringify(join(here, 'GenerationsView.jsx'))}
    export { buildMediaPayload } from ${JSON.stringify(join(here, 'add-to-chat.js'))}
  `
  const result = await build({
    stdin: { contents: entry, resolveDir: here, loader: 'js' },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    plugins: [{
      name: 'e2e-kit-stubs',
      setup(b) {
        b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'stub' }))
        b.onResolve({ filter: /^dsh-ui-kit\/native-file-picker$/ }, () => ({ path: 'picker', namespace: 'stub' }))
        b.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
          if (args.path === 'dsh-ui-kit') return { contents: dshKitStub(), loader: 'jsx' }
          if (args.path === 'picker') return { contents: 'export async function requestFilePicker() { return { canceled: true } }', loader: 'js' }
          return { contents: 'const React = require("react"); export const Menu = () => null; export const Tooltip = ({ children }) => children;', loader: 'jsx' }
        })
      },
    }],
  })
  const mod = { exports: {} }
  const fn = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  fn(mod.exports, (id) => nodeRequire(id), mod)
  return mod.exports
}

function makeTinyWavBytes() {
  const buf = Buffer.alloc(44 + 64)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + 64, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(22050, 24)
  buf.writeUInt32LE(44100, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(64, 40)
  return buf
}

describe('E2E: local & generated video/audio preview modal workflow', () => {
  let root
  let closeServer
  let baseUrl
  let library
  let artifacts

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'assets-media-e2e-'))
    const storeDir = join(root, 'store')
    const fixturesDir = join(root, 'fixtures')
    mkdirSync(fixturesDir, { recursive: true })

    writeFileSync(join(fixturesDir, 'cover.png'), 'PNG-FAKE-COVER')
    writeFileSync(join(fixturesDir, 'Doomer Girl.wav'), makeTinyWavBytes())
    copyFileSync(
      join(repoRoot, 'plugins/tests/fixtures/qa-workspace-media/assets/imported/fixture-video.mp4'),
      join(fixturesDir, 'clip-a.mp4'),
    )
    copyFileSync(
      join(repoRoot, 'plugins/tests/fixtures/qa-workspace-media/assets/imported/fixture-video.mp4'),
      join(fixturesDir, 'clip-b.mp4'),
    )

    const mappings = createMappingStore({
      paths: { mappingsFile: join(storeDir, 'mappings.json'), scansDir: join(storeDir, 'scans') },
    })
    artifacts = createArtifactStore({
      paths: { artifactsFile: join(storeDir, 'artifacts.json'), artifactsDir: join(storeDir, 'artifacts') },
    })
    library = createLibraryStore({
      paths: { dir: storeDir, libraryFile: join(storeDir, 'library.json'), filesDir: join(storeDir, 'data', 'files') },
    })

    artifacts.report(join(fixturesDir, 'Doomer Girl.wav'), { agent: 'music_gen', run_id: 'r1' }, 'Synth Loop.wav')
    artifacts.report(join(fixturesDir, 'clip-a.mp4'), { agent: 'video_gen', run_id: 'r2' }, 'Gen Clip.mp4')

    const dispatcher = createAssetsDispatcher({
      mappings,
      library,
      artifacts,
      paths: { dir: storeDir, artifactsDir: join(storeDir, 'artifacts') },
    })
    let registered
    const dispose = registerAssetsRoutes(
      {
        register(route) {
          registered = route
          return () => { registered = undefined }
        },
      },
      dispatcher,
      { getConnection: () => ({ requestRejection: () => undefined }) },
    )
    const server = createServer((req, res) => { void registered.handler(req, res) })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    baseUrl = `http://127.0.0.1:${port}`
    closeServer = async () => {
      dispose()
      await new Promise((resolve) => server.close(resolve))
    }
  })

  afterEach(async () => {
    if (closeServer) await closeServer()
    rmSync(root, { recursive: true, force: true })
  })

  it('streams audio/video with 206 Range, opens playable modal on video thumbnail click & audio click, resets on switch/error, and delivers media payloads', async () => {
    const asset = await library.add({
      name: 'Doomer Girl',
      type: 'character',
      files: [
        { real_path: join(root, 'fixtures', 'cover.png') },
        { real_path: join(root, 'fixtures', 'Doomer Girl.wav') },
        { real_path: join(root, 'fixtures', 'clip-a.mp4') },
        { real_path: join(root, 'fixtures', 'clip-b.mp4') },
      ],
    })
    const soloAudio = await library.add({
      name: 'Solo Voice',
      type: 'custom',
      files: [{ real_path: join(root, 'fixtures', 'Doomer Girl.wav') }],
    })

    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: `${baseUrl}/` })
    const origWindow = globalThis.window
    const origDocument = globalThis.document
    const origHTMLElement = globalThis.HTMLElement
    const origFetch = globalThis.fetch
    const origActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    const pausedCalls = []
    const proto = dom.window.HTMLMediaElement.prototype
    const origPauseDesc = Object.getOwnPropertyDescriptor(proto, 'pause')
    const origLoadDesc = Object.getOwnPropertyDescriptor(proto, 'load')
    let reactRoot = null

    function restoreGlobal(key, orig) {
      if (orig === undefined) delete globalThis[key]
      else globalThis[key] = orig
    }

    try {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true
      globalThis.window = dom.window
      globalThis.document = dom.window.document
      globalThis.HTMLElement = dom.window.HTMLElement
      globalThis.fetch = (input, init) => {
        const url = typeof input === 'string' && input.startsWith('/') ? `${baseUrl}${input}` : input
        return origFetch(url, init)
      }

      Object.defineProperty(proto, 'pause', {
        configurable: true,
        value() { pausedCalls.push(this.tagName) },
      })
      Object.defineProperty(proto, 'load', {
        configurable: true,
        value() {},
      })

      const { AssetBrowse, AssetGrid, AssetPreviewModal, GenerationsView, buildMediaPayload } = await bundleEntry()
      const t = (k) => zh[k] ?? k
      const container = dom.window.document.getElementById('root')
      reactRoot = createRoot(container)
      const flush = (ms = 40) => new Promise((r) => setTimeout(r, ms))
      const delivered = []

      function Harness({ mode = 'browse' }) {
        const [previewItem, setPreviewItem] = React.useState(null)
        return React.createElement(
          React.Fragment,
          null,
          mode === 'grid'
            ? React.createElement(AssetGrid, {
                t,
                assets: [soloAudio],
                viewMode: 'grid',
                emptyLabel: 'empty',
                onOpen: () => {},
                onPreview: setPreviewItem,
              })
            : mode === 'generations'
              ? React.createElement(GenerationsView, { t, open: true, onPreview: setPreviewItem })
              : React.createElement(AssetBrowse, { t, asset, onBack: () => {}, onPreview: setPreviewItem }),
          React.createElement(AssetPreviewModal, {
            item: previewItem,
            t,
            onClose: () => setPreviewItem(null),
            onAddToConversation: (item) => {
              delivered.push(buildMediaPayload(item))
            },
          }),
        )
      }
      // 1. AssetGrid single audio card click opens modal with audio artwork & player
      await React.act(async () => {
        reactRoot.render(React.createElement(Harness, { mode: 'grid' }))
        await flush()
      })
      const soloCard = container.querySelector('.dshUk-MediaCard-card')
      assert.ok(soloCard, 'solo audio AssetGridCard should render')
      await React.act(async () => {
        soloCard.click()
        await flush()
      })
      const gridAudioEl = container.querySelector('.omnimux-assets-modal-audio')
      assert.ok(gridAudioEl, 'clicking single-file audio card opens AssetPreviewModal audio player')
      assert.ok(container.querySelector('.omnimux-assets-modal-audio-artwork svg'), 'renders AudioIcon artwork plinth')

      // Close modal via Esc key
      await React.act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }))
        await flush()
      })
      assert.equal(container.querySelector('.omnimux-assets-modal-backdrop'), null)

      // 2. AssetBrowse audio & video cards + clicking <video> thumbnail + Range 206 streaming
      await React.act(async () => {
        reactRoot.render(React.createElement(Harness, { mode: 'browse' }))
        await flush()
      })

      const audioCard = container.querySelector('article[aria-label="Doomer Girl.wav"]')
      assert.equal(audioCard.getAttribute('data-media-kind'), 'audio')
      assert.equal(audioCard.querySelector('.omnimux-assets-badge'), null)
      assert.ok(audioCard.querySelector('.omnimux-assets-card-placeholder svg'))

      await React.act(async () => {
        audioCard.click()
        await flush()
      })
      const browseAudio = container.querySelector('.omnimux-assets-modal-audio')
      const audioSrc = browseAudio?.querySelector('source')?.getAttribute('src') || ''
      assert.match(audioSrc, /\/omnimux\/assets\/library\/preview\?id=/)

      const audioRangeRes = await origFetch(`${baseUrl}${audioSrc}`, { headers: { Range: 'bytes=0-15' } })
      assert.equal(audioRangeRes.status, 206)
      assert.match(audioRangeRes.headers.get('content-range') || '', /^bytes 0-15\/\d+$/)
      assert.equal(audioRangeRes.headers.get('content-type'), 'audio/wav')
      await audioRangeRes.arrayBuffer()

      // Simulate unsupported codec / network failure -> fallback text
      await React.act(async () => {
        browseAudio.dispatchEvent(new dom.window.Event('error'))
        await flush()
      })
      assert.equal(container.querySelector('.omnimux-assets-modal-unsupported-text')?.textContent, '当前文件格式不支持内嵌预览')

      // Click directly on <video> thumbnail in clip-a.mp4 card (no inline controls attribute)
      const videoCardThumb = container.querySelector('article[aria-label="clip-a.mp4"] video.omnimux-assets-card-video')
      assert.ok(videoCardThumb, 'video thumbnail element must render in AssetBrowse')
      assert.equal(videoCardThumb.hasAttribute('controls'), false)

      await React.act(async () => {
        videoCardThumb.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
        await flush()
      })
      const modalVideoA = container.querySelector('.omnimux-assets-modal-video')
      assert.ok(modalVideoA, 'clicking video card thumbnail must open AssetPreviewModal video player')
      const videoSrc = modalVideoA.getAttribute('src') || ''
      const videoRangeRes = await origFetch(`${baseUrl}${videoSrc}`, { headers: { Range: 'bytes=0-31' } })
      assert.equal(videoRangeRes.status, 206)
      assert.equal(videoRangeRes.headers.get('content-type'), 'video/mp4')
      await videoRangeRes.arrayBuffer()

      // Switch to clip-b.mp4 -> previous <video> pauses & key resets DOM element
      const videoCardThumbB = container.querySelector('article[aria-label="clip-b.mp4"] video.omnimux-assets-card-video')
      await React.act(async () => {
        videoCardThumbB.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
        await flush()
      })
      const modalVideoB = container.querySelector('.omnimux-assets-modal-video')
      assert.ok(modalVideoB && modalVideoB !== modalVideoA, 'switching video items must remount <video> via key={itemKey}')
      assert.ok(pausedCalls.includes('VIDEO'), 'detaching previous <video> must pause it')

      // Click "加入对话" -> delivers kind: 'video' payload & closes modal
      const addBtn = Array.from(container.querySelectorAll('.omnimux-assets-modal-footer button')).find((b) =>
        b.textContent?.includes('加入对话'),
      )
      await React.act(async () => {
        addBtn.click()
        await flush()
      })
      assert.equal(container.querySelector('.omnimux-assets-modal-backdrop'), null)
      assert.equal(delivered.at(-1)?.kind, 'video')
      assert.equal(delivered.at(-1)?.extension, 'MP4')

      // 3. GenerationsView audio & video card previews + Range streaming
      await React.act(async () => {
        reactRoot.render(React.createElement(Harness, { mode: 'generations' }))
        await flush(40)
      })
      let genAudioCard = null
      for (let attempt = 0; attempt < 25; attempt += 1) {
        genAudioCard = container.querySelector('.omnimux-generation-card[aria-label="Synth Loop.wav"]')
        if (genAudioCard) break
        await React.act(async () => { await flush(30) })
      }
      assert.ok(genAudioCard, 'GenerationsView must render generated wav card')
      await React.act(async () => {
        genAudioCard.click()
        await flush()
      })
      const genAudioEl = container.querySelector('.omnimux-assets-modal-audio')
      assert.ok(genAudioEl, 'generated wav card must open playable audio modal')
      const genAudioUrl = genAudioEl.querySelector('source')?.getAttribute('src') || ''
      const headGenAudio = await origFetch(`${baseUrl}${genAudioUrl}`, { method: 'HEAD' })
      assert.equal(headGenAudio.status, 200)
      assert.equal(headGenAudio.headers.get('accept-ranges'), 'bytes')

      const genAddBtn = Array.from(container.querySelectorAll('.omnimux-assets-modal-footer button')).find((b) =>
        b.textContent?.includes('加入对话'),
      )
      await React.act(async () => {
        genAddBtn.click()
        await flush()
      })
      assert.equal(delivered.at(-1)?.kind, 'audio')
      assert.equal(delivered.at(-1)?.extension, 'WAV')

      const genVideoCard = container.querySelector('.omnimux-generation-card[aria-label="Gen Clip.mp4"]')
      assert.ok(genVideoCard, 'GenerationsView must render generated mp4 card')
      await React.act(async () => {
        genVideoCard.click()
        await flush()
      })
      assert.ok(container.querySelector('.omnimux-assets-modal-video'), 'generated mp4 card must open playable video modal')
    } finally {
      if (reactRoot) await React.act(async () => { reactRoot.unmount() })
      if (origPauseDesc) Object.defineProperty(proto, 'pause', origPauseDesc)
      else delete proto.pause
      if (origLoadDesc) Object.defineProperty(proto, 'load', origLoadDesc)
      else delete proto.load
      restoreGlobal('window', origWindow)
      restoreGlobal('document', origDocument)
      restoreGlobal('HTMLElement', origHTMLElement)
      restoreGlobal('fetch', origFetch)
      restoreGlobal('IS_REACT_ACT_ENVIRONMENT', origActEnv)
      dom.window.close()
    }
  })
})
