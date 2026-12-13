import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'

interface ViewReference {
  ready: Promise<void>
  release: () => void
}

interface SidebarView {
  reference: ViewReference
  mount(): () => void
  retire(): void
}

function loadInstalledSidebarView() {
  const path = import.meta.resolve('@deepseek-ai/dsh-client-ui-sidebar-right/client')
  const bundle = readFileSync(new URL(path), 'utf8')
  const start = bundle.indexOf('var SidebarSessionView=class')
  const end = bundle.indexOf('var SidebarSessionViews=class', start)
  if (start < 0 || end < 0) throw new Error('Installed DSH Sidebar Session view seam changed')
  // The class is private to the bundled Sidebar module. Evaluate it without
  // starting the unrelated client plugins and slots in the same factory.
  return new Function(`${bundle.slice(start, end)}; return SidebarSessionView`)() as new (
    id: string,
    sessions: { retain: (id: string) => ViewReference },
    onDispose: () => void,
    onTabRelease: () => void,
  ) => SidebarView
}

const sessionId = 'sidebar-session-fixture'

function fixture() {
  const View = loadInstalledSidebarView()
  const ready = Promise.withResolvers<void>()
  const cancelled = new Error(`Session reference "${sessionId}" is released`)
  const reference = { ready: ready.promise, release: vi.fn(() => ready.reject(cancelled)) }
  const onDispose = vi.fn()
  const view = new View(sessionId, { retain: () => reference }, onDispose, vi.fn())
  return { view, reference, ready, cancelled, onDispose }
}

afterEach(() => vi.restoreAllMocks())

it('releases a pending Sidebar view on its last unmount without logging its own cancellation', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { view, reference, cancelled, onDispose } = fixture()
  const unmount = view.mount()
  view.retire()
  expect(reference.release).not.toHaveBeenCalled()
  unmount()
  await expect(view.reference.ready).rejects.toBe(cancelled)
  expect(onDispose).toHaveBeenCalledOnce()
  expect(reference.release).toHaveBeenCalledOnce()
  expect(error).not.toHaveBeenCalled()
})

it('reports genuine opening failures even when teardown occurs before the callback runs', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { view, ready } = fixture()
  const failure = new Error('local session data could not be read')
  ready.reject(failure)
  view.retire()
  await expect(view.reference.ready).rejects.toBe(failure)
  expect(error).toHaveBeenCalledExactlyOnceWith('Sidebar Session opening failed:', failure)
})

it('reports a released reference while the view is still live', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const { view, ready, cancelled } = fixture()
  ready.reject(cancelled)
  await expect(view.reference.ready).rejects.toBe(cancelled)
  expect(error).toHaveBeenCalledExactlyOnceWith('Sidebar Session opening failed:', cancelled)
  view.retire()
})
