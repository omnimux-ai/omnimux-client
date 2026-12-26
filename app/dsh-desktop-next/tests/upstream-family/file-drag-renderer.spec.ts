import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import type { FileDragActions, FileDragSource } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DesktopFileDrag, FileDragHandle } from '@deepseek-ai/dsh-util-file-drag'

const resolveFromWebApp = createRequire(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-web-app/package.json'))
const shippedModule = readFileSync(resolveFromWebApp.resolve('@deepseek-ai/dsh-client-ui-file-drag/client'), 'utf8')

const address = 'dsh-resource://file/session/demo//workspace/report.png'
const handle = 'drag-handle' as FileDragHandle
const urlSource: FileDragSource = { kind: 'url', url: '/resource/preview', resourceAddress: address, name: 'report.png', mediaType: 'image/png' }
const blobSource: FileDragSource = { kind: 'blob', blob: new Blob(['image'], { type: 'image/png' }), name: 'image.png', mediaType: 'image/png' }

function nativeBridge() {
  return {
    prepare: vi.fn<DesktopFileDrag['prepare']>().mockResolvedValue(handle),
    cancel: vi.fn<DesktopFileDrag['cancel']>(),
    start: vi.fn<DesktopFileDrag['start']>().mockResolvedValue(true),
    release: vi.fn<DesktopFileDrag['release']>(),
  }
}

function loadRenderer(desktop: DesktopFileDrag | undefined) {
  let actions: FileDragActions | undefined
  const fetchFile = vi.fn<typeof fetch>(async () => new Response('pixels', { headers: { 'Content-Type': 'image/png' } }))
  const getModule = (id: string): unknown => {
    if (id === '@deepseek-ai/dsh-client-store') return { createSnapshotStore: () => ({ set: vi.fn() }) }
    if (id === '@deepseek-ai/dsh-client-ui-primitives/client' || id === 'react/jsx-runtime') return {}
    throw new Error(`Unexpected file-drag module ${id}`)
  }
  // Execute the shipped client module. The bridge and UI registrations are the only host fixtures.
  const disposable = new EventTarget()
  Object.assign(disposable, {
    __ModuleLoader__: {
      load({ factory }: { readonly factory: (getModule: (id: string) => unknown) => { apply(context: unknown): void } }) {
        factory(getModule).apply({
          effect: vi.fn(),
          provide: (_key: string, service: { readonly actions: FileDragActions }) => { actions = service.actions },
          locale: { bind: () => (key: string) => key },
          slots: { inject: vi.fn() },
        })
      },
    },
  })
  runInNewContext(shippedModule, {
    window: disposable, dshDesktop: desktop === undefined ? undefined : { protocolVersion: 1, fileDrag: desktop },
    AbortController, AbortSignal, Blob, File, fetch: fetchFile, crypto, URL, TextEncoder, Uint8Array, queueMicrotask,
  })
  if (actions === undefined) throw new Error('File drag renderer did not register its actions')
  return { actions, fetchFile }
}

it.each(['absent', 'rejected'] as const)('ends an addressed URL drag when the native handle is %s', async (result) => {
  const desktop = nativeBridge()
  if (result === 'absent') desktop.prepare.mockResolvedValueOnce(undefined)
  else desktop.prepare.mockRejectedValueOnce(new Error('Resource unavailable'))
  const { actions, fetchFile } = loadRenderer(desktop)
  await expect(actions.prepare(urlSource, new AbortController().signal)).rejects.toThrow()
  expect(desktop.prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'resource', address }), expect.any(String))
  expect(fetchFile).not.toHaveBeenCalled()
  expect(desktop.start).not.toHaveBeenCalled()
})

it('never resends an addressed Blob as bytes after the native resource does not match', async () => {
  const desktop = nativeBridge()
  desktop.prepare.mockResolvedValueOnce(undefined)
  const { actions, fetchFile } = loadRenderer(desktop)
  await expect(actions.prepare({ ...blobSource, resourceAddress: address }, new AbortController().signal)).rejects.toThrow()
  expect(desktop.prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: 'resource', address, size: 5, sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
  }), expect.any(String))
  expect(fetchFile).not.toHaveBeenCalled()
})

it('starts an authorized resource without fetching its URL and releases it after dragging', async () => {
  const desktop = nativeBridge()
  const { actions, fetchFile } = loadRenderer(desktop)
  const prepared = await actions.prepare(urlSource, new AbortController().signal)
  expect(desktop.prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'resource', address }), expect.any(String))
  expect(fetchFile).not.toHaveBeenCalled()
  // A native start suppresses the browser's parallel drag.
  expect(prepared.start({} as DataTransfer, {} as HTMLElement)).toBe(false)
  expect(desktop.start).toHaveBeenCalledExactlyOnceWith(handle)
  prepared.release()
  await vi.waitFor(() => { expect(desktop.release).toHaveBeenCalledExactlyOnceWith(handle) })
})

it('keeps the native bytes path for a standalone Blob', async () => {
  const desktop = nativeBridge()
  const { actions, fetchFile } = loadRenderer(desktop)
  const prepared = await actions.prepare(blobSource, new AbortController().signal)
  expect(desktop.prepare).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    kind: 'bytes', bytes: expect.any(Uint8Array), name: 'image.png',
  }), expect.any(String))
  expect(fetchFile).not.toHaveBeenCalled()
  prepared.release()
})

it.each([
  'https://images.example.invalid/report.png',
  'http://images.example.invalid/report.png',
  '//images.example.invalid/report.png',
  '/resource/preview',
  './report.png',
  'blob:https://images.example.invalid/generated',
  'data:image/png;base64,YQ==',
  'file:///fixture/report.png',
])('does not fetch or export an unaddressed desktop URL: %s', async (url) => {
  const desktop = nativeBridge()
  const { actions, fetchFile } = loadRenderer(desktop)
  await expect(actions.prepare({ ...urlSource, url, resourceAddress: undefined }, new AbortController().signal))
    .rejects.toThrow('File preparation unavailable')
  expect(fetchFile).not.toHaveBeenCalled()
  expect(desktop.prepare).not.toHaveBeenCalled()
  expect(desktop.start).not.toHaveBeenCalled()
})

it.each([
  urlSource,
  { ...urlSource, url: 'https://images.example.invalid/report.png', resourceAddress: undefined },
])('keeps browser transfers for $url when there is no native bridge', async (source) => {
  const { actions, fetchFile } = loadRenderer(undefined)
  const prepared = await actions.prepare(source, new AbortController().signal)
  expect(fetchFile).toHaveBeenCalledExactlyOnceWith(source.url, expect.objectContaining({ referrerPolicy: 'no-referrer' }))
  prepared.release()
})

it('keeps a cancelled resource drag from starting when the handle arrives late', async () => {
  const desktop = nativeBridge()
  const pending = Promise.withResolvers<FileDragHandle | undefined>()
  desktop.prepare.mockReturnValue(pending.promise)
  const { actions, fetchFile } = loadRenderer(desktop)
  const controller = new AbortController()
  const preparation = actions.prepare(urlSource, controller.signal)
  const rejection = expect(preparation).rejects.toThrow()
  const request = desktop.prepare.mock.calls[0]!
  controller.abort()
  expect(desktop.cancel).toHaveBeenCalledExactlyOnceWith(request[1])
  pending.resolve(handle)
  await rejection
  expect(desktop.release).toHaveBeenCalledExactlyOnceWith(handle)
  expect(desktop.start).not.toHaveBeenCalled()
  expect(fetchFile).not.toHaveBeenCalled()
})
