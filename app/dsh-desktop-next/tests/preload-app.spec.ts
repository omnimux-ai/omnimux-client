import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DESKTOP_FILE_DROP_CHANNEL, DESKTOP_FILE_PICKER_CHANNEL, type NativeFilePickerBridge } from '../src/native-file-picker-contract.ts'

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn<(name: string, api: unknown) => void>() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), send: vi.fn(), sendSync: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}))

vi.mock('electron', () => electron)

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.stubGlobal('window', { addEventListener: vi.fn() })
  vi.stubGlobal('document', { readyState: 'loading', documentElement: { dataset: {} } })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('exposes the file picker only on the product origin', async () => {
  vi.stubGlobal('location', new URL('dsh-app://shell/'))
  await import('../src/preload-app.ts')
  expect(electron.contextBridge.exposeInMainWorld).not.toHaveBeenCalled()
})

it('opens the shared picker channel only during user activation', async () => {
  const userActivation = { isActive: false }
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  vi.stubGlobal('navigator', { userActivation })
  await import('../src/preload-app.ts')

  const [, api] = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktop')!
  const { filePicker } = api as { filePicker: NativeFilePickerBridge }
  expect(filePicker.version).toBe(1)
  const request = { kind: 'directory' as const, multiple: false }
  await expect(filePicker.open(request)).resolves.toEqual({ ok: false, error: 'picker-gesture-required' })
  expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled()

  userActivation.isActive = true
  const canceled = { ok: true, path: null, paths: [] }
  electron.ipcRenderer.invoke.mockResolvedValueOnce(canceled)
  await expect(filePicker.open(request)).resolves.toEqual(canceled)
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(DESKTOP_FILE_PICKER_CHANNEL, request)
})

it('reports only native file paths from a trusted drop in the active document', async () => {
  vi.stubGlobal('location', new URL('dsh-app://app/'))
  await import('../src/preload-app.ts')

  const onDrop = vi.mocked(window.addEventListener).mock.calls.find(([name]) => name === 'drop')?.[1] as EventListener
  const [native, inMemory] = [{ name: 'native.png' }, { name: 'clipboard.png' }]
  electron.webUtils.getPathForFile.mockImplementation(file => file === native ? '/fixtures/native.png' : '')
  const drop = (isTrusted: boolean) => onDrop({ isTrusted, dataTransfer: { files: [native, inMemory] } } as unknown as Event)
  drop(true)
  expect(electron.ipcRenderer.sendSync).not.toHaveBeenCalled()

  const [, boot] = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktopBoot')!
  electron.ipcRenderer.invoke.mockResolvedValueOnce({ documentId: 'fixture-document' })
  await (boot as { ready(): Promise<unknown> }).ready()
  drop(false)
  expect(electron.webUtils.getPathForFile).not.toHaveBeenCalled()
  drop(true)
  expect(electron.ipcRenderer.sendSync).toHaveBeenCalledExactlyOnceWith(DESKTOP_FILE_DROP_CHANNEL, 'fixture-document', ['/fixtures/native.png'])
})

it('coalesces trusted edits into bounded storage flushes without sending user input', async () => {
  vi.useFakeTimers()
  try {
    vi.stubGlobal('location', new URL('dsh-app://app/'))
    await import('../src/preload-app.ts')
    const listener = vi.mocked(window.addEventListener).mock.calls.find(([name]) => name === 'input')?.[1]
    expect(typeof listener).toBe('function')
    const edit = (isTrusted: boolean) => (listener as EventListener)({ isTrusted } as Event)
    const [, boot] = electron.contextBridge.exposeInMainWorld.mock.calls.find(([name]) => name === 'dshDesktopBoot')!
    electron.ipcRenderer.invoke.mockResolvedValueOnce({ documentId: 'test-document' })
    edit(true)
    await (boot as { ready(): Promise<unknown> }).ready()
    edit(false)
    vi.advanceTimersByTime(3000)
    const requests = () => electron.ipcRenderer.send.mock.calls.filter(([channel]) => channel === 'dsh-next:flush-storage')
    expect(requests()).toHaveLength(0)
    for (let i = 0; i < 30; i++) {
      edit(true)
      vi.advanceTimersByTime(100)
    }
    expect(requests()).toEqual(Array(2).fill(['dsh-next:flush-storage', 'test-document']))
    vi.advanceTimersByTime(30_000)
    expect(requests()).toHaveLength(2)
  } finally {
    vi.useRealTimers()
  }
})
