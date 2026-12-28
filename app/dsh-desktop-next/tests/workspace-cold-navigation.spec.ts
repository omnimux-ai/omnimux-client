import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { Script } from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import * as cordis from '@deepseek-ai/cordis'
import * as store from '@deepseek-ai/dsh-client-store'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/types'
import type { EnvironmentView, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import type { ILayout } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { afterEach, describe, expect, it } from 'vitest'

const requireFromHere = createRequire(import.meta.url)
const sid = (value: string) => value as SessionId
const wid = (value: string) => value as WorkspaceId

// Use the bundled runtime. The test exposes constructors within the loader
// fixture while leaving the installed packages and their service logic intact.
function loadClient<T>(name: string, expose?: string): T {
  const path = requireFromHere.resolve(`@deepseek-ai/${name}/client`)
  let source = readFileSync(path, 'utf8')
  if (expose !== undefined) {
    expect(source).toContain('exports.apply=apply;')
    source = source.replace('exports.apply=apply;', `exports.fixtureService=${expose};exports.apply=apply;`)
  }
  type Factory = (require: (id: string) => unknown) => T
  let factory: Factory | undefined
  new Script(source, { filename: path }).runInNewContext({
    window: { __ModuleLoader__: { load: (mod: { factory: Factory }) => { factory = mod.factory } } },
    document: {},
    console,
    AbortController, AbortSignal, queueMicrotask, WeakRef, Error, Object, Array, Map, Symbol, Promise, performance,
  })
  if (factory === undefined) throw new Error(`Client bundle ${name} did not register`)
  return factory(id => {
    switch (id) {
      case '@deepseek-ai/cordis': return cordis
      case '@deepseek-ai/dsh-client-store': return store
      // History is outside this catalog test. Neither the stream nor UI primitives mount here.
      case '@deepseek-ai/dsh-api-gateway/client': return { isRemoteFailure: () => false, RemoteJournalStream: class {} }
      case '@deepseek-ai/dsh-client-ui-primitives/client': return {}
      default: return requireFromHere(id)
    }
  })
}

type Constructor<T> = new (...args: unknown[]) => T
type SessionsFixture = ISessions & {
  manager: { resolveTarget(id: SessionId): SessionId; handleSessionAdded(summary: SessionSummary): void }
}
const { fixtureService: ClientSessions } = loadClient<{ fixtureService: Constructor<SessionsFixture> }>(
  'dsh-api-session-controller', 'ClientSessions',
)
const { fixtureService: WorkspaceService } = loadClient<{ fixtureService: Constructor<UiWorkspace> }>(
  'dsh-client-ui-workspace', 'UiWorkspaceService',
)
const { LayoutController } = loadClient<{ LayoutController: Constructor<ILayout> }>('dsh-client-ui-layout')

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function summary(sessionId: SessionId, cwd = '/fixture/first'): SessionSummary {
  return { sessionId, cwd, updatedAt: 1, running: false, agentAvailable: false, blank: false }
}

function fixture({ createGate, empty = false }: { createGate?: Promise<void>; empty?: boolean } = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const createPull = () => Promise.withResolvers<{ ok: true; value: { items: SessionSummary[] } }>()
  let catalog = createPull()
  const selected: SessionId[] = []
  const created: WorkspaceId[] = []
  const creationStarted = Promise.withResolvers<void>()
  const initializationStarted = Promise.withResolvers<void>()
  const initializationSignals: AbortSignal[] = []
  const view = store.createSnapshotStore({ activePanelId: null })
  const layout = new LayoutController({ selectPanel: (id: null) => view.set({ activePanelId: id }) }, () => true, view)
  ctx.provide('layout', layout)
  ctx.provide('uiSession', { sessionStatus: store.createSnapshotStore(new Map()) })

  // Keep the real SessionManager refresh, notifier and target resolution.
  // Substitute only transport and the history-owning part of retention.
  const sessions = new ClientSessions(ctx, { session: { list: () => catalog.promise } })
  sessions.retain = (target) => {
    expect(typeof target).toBe('string')
    const sessionId = sessions.manager.resolveTarget(target as SessionId)
    selected.push(sessionId)
    return { sessionId, release() {} } as ReturnType<ISessions['retain']>
  }
  sessions.create = async (options) => {
    const workspaceId = options?.workspaceId
    if (workspaceId === undefined) throw new Error('A Workspace must be selected')
    created.push(workspaceId)
    creationStarted.resolve()
    if (createGate !== undefined) await createGate
    const id = sid(`blank-${workspaceId}`)
    sessions.manager.handleSessionAdded(summary(id, `/fixture/${workspaceId}`))
    return id
  }

  const first: WorkspaceView = {
    workspaceId: wid('first'), defaultEnvironmentId: 'first-environment' as EnvironmentId, title: 'First',
    path: '/fixture/first', sessionIds: [sid('cold')], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
  }
  const second: WorkspaceView = {
    workspaceId: wid('second'), defaultEnvironmentId: 'second-environment' as EnvironmentId, title: 'Second',
    path: '/fixture/second', sessionIds: [sid('later')], createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
  const environmentFor = (workspace: WorkspaceView): EnvironmentView => ({
    environmentId: workspace.defaultEnvironmentId,
    resources: [{ kind: 'dir', path: workspace.path }],
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  })
  const environments = store.createSnapshotStore<EnvironmentView[]>(empty ? [] : [environmentFor(first), environmentFor(second)])
  const workspaceList = store.createSnapshotStore({
    phase: 'ready', items: empty ? [] : [first, second], pinnedSessionIds: [], archivedSessionIds: [],
  })
  const workspaces = {
    list: workspaceList,
    environments,
    async initializeDefault(signal: AbortSignal) {
      initializationSignals.push(signal)
      initializationStarted.resolve()
      if (initializationSignals.length === 1) {
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
        return undefined
      }
      environments.set([environmentFor(first)])
      workspaceList.set({ ...workspaceList.getSnapshot(), items: [first] })
      return first
    },
  }
  const workspace = new WorkspaceService(ctx, {}, workspaces, sessions, {}, () => {}, store.createSnapshotStore(10))
  const publish = (items = [summary(sid('cold')), summary(sid('later'), second.path)]) => {
    catalog.resolve({ ok: true, value: { items } })
    catalog = createPull()
  }
  const fail = (error: Error) => {
    catalog.reject(error)
    catalog = createPull()
  }
  return {
    created, creationStarted: creationStarted.promise,
    initializationSignals, initializationStarted: initializationStarted.promise,
    fail, layout, publish, selected, sessions, workspace,
  }
}

describe('Workspace navigation during the first session catalog refresh', () => {
  it('preserves an explicit session through the real catalog notification', async () => {
    const f = fixture()
    expect(f.sessions.list.getSnapshot().phase).toBe('pending')
    expect(() => f.workspace.openSession(sid('cold'))).toThrow('sessions.retain: unknown session cold')
    const opening = f.workspace.openSessionAfterCatalogRefresh(sid('cold'))
    f.publish()
    await expect(opening).resolves.toBe('opened')
    await setImmediate()
    expect(f.sessions.list.getSnapshot().phase).toBe('ready')
    expect(f.selected).toEqual(['cold'])
    expect(f.created).toEqual([])
  })

  it('restores the normal default once when the requested row is absent', async () => {
    const f = fixture()
    const opening = f.workspace.openSessionAfterCatalogRefresh(sid('removed'))
    f.publish()
    await expect(opening).resolves.toBe('unavailable')
    await setImmediate()
    expect(f.created).toEqual(['first'])
    expect(f.selected).toEqual(['blank-first'])
  })

  it('honors a repeated selection of the same panel', async () => {
    const f = fixture()
    const opening = f.workspace.openSessionAfterCatalogRefresh(sid('cold'))
    f.layout.selectPanel(null)
    f.publish()
    await expect(opening).resolves.toBe('superseded')
    await setImmediate()
    expect(f.selected).toEqual([])
  })

  it('opens only the newest explicitly selected Session', async () => {
    const f = fixture()
    const first = f.workspace.openSessionAfterCatalogRefresh(sid('cold'))
    const latest = f.workspace.openSessionAfterCatalogRefresh(sid('later'))
    f.publish()
    await expect(Promise.all([first, latest])).resolves.toEqual(['superseded', 'opened'])
    await setImmediate()
    expect(f.selected).toEqual(['later'])
    expect(f.created).toEqual([])
  })

  it('keeps a later switch to another Workspace', async () => {
    const f = fixture()
    const first = f.workspace.openSessionAfterCatalogRefresh(sid('cold'))
    const latest = f.workspace.openWorkspace(wid('second'))
    f.publish()
    await latest
    await expect(first).resolves.toBe('superseded')
    await setImmediate()
    expect(f.created).toEqual(['second'])
    expect(f.selected).toEqual(['blank-second'])
  })

  it('reports a failed refresh and allows the next successful catalog to restore normally', async () => {
    const f = fixture()
    const failed = f.workspace.openSessionAfterCatalogRefresh(sid('cold'))
    f.fail(new Error('fixture transport failed'))
    await expect(failed).resolves.toBe('unavailable')
    expect(f.sessions.list.getSnapshot().phase).toBe('pending')
    expect(f.selected).toEqual([])
    const retry = f.sessions.refresh()
    f.publish()
    await retry
    await setImmediate()
    expect(f.created).toEqual(['first'])
    expect(f.selected).toEqual(['blank-first'])
  })

  it.each(['unlisted', 'failed'] as const)('keeps the in-flight default when a late explicit selection is %s', async (result) => {
    const createGate = Promise.withResolvers<void>()
    const f = fixture({ createGate: createGate.promise })
    const ready = f.sessions.refresh()
    f.publish()
    await ready
    await f.creationStarted
    const opening = f.workspace.openSessionAfterCatalogRefresh(sid('removed'))
    if (result === 'failed') {
      f.fail(new Error('fixture transport failed'))
      await expect(opening).resolves.toBe('unavailable')
      createGate.resolve()
    } else {
      createGate.resolve()
      await setImmediate()
      expect(f.selected).toEqual([])
      f.publish()
      await expect(opening).resolves.toBe('unavailable')
    }
    await setImmediate()
    expect(f.created).toEqual(['first'])
    expect(f.selected).toEqual(['blank-first'])
  })

  it('uses the newer explicit target when another selection arrives during default creation', async () => {
    const createGate = Promise.withResolvers<void>()
    const f = fixture({ createGate: createGate.promise })
    const ready = f.sessions.refresh()
    f.publish()
    await ready
    await f.creationStarted
    const first = f.workspace.openSessionAfterCatalogRefresh(sid('removed'))
    const latest = f.workspace.openSessionAfterCatalogRefresh(sid('returning'))
    f.publish([summary(sid('returning'))])
    await expect(Promise.all([first, latest])).resolves.toEqual(['superseded', 'opened'])
    createGate.resolve()
    await setImmediate()
    expect(f.created).toEqual(['first'])
    expect(f.selected).toEqual(['returning'])
  })

  it('does not reopen a prepared default after the user explicitly selects a panel', async () => {
    const createGate = Promise.withResolvers<void>()
    const f = fixture({ createGate: createGate.promise })
    const ready = f.sessions.refresh()
    f.publish()
    await ready
    await f.creationStarted
    const opening = f.workspace.openSessionAfterCatalogRefresh(sid('removed'))
    f.layout.selectPanel(null)
    f.publish()
    createGate.resolve()
    await expect(opening).resolves.toBe('superseded')
    await setImmediate()
    expect(f.created).toEqual(['first'])
    expect(f.selected).toEqual([])
  })

  it('restarts canceled empty Workspace initialization after an unavailable selection', async () => {
    const f = fixture({ empty: true })
    const ready = f.sessions.refresh()
    f.publish([])
    await ready
    await f.initializationStarted
    const opening = f.workspace.openSessionAfterCatalogRefresh(sid('removed'))
    f.publish([])
    await expect(opening).resolves.toBe('unavailable')
    await setImmediate()
    expect(f.initializationSignals.map(signal => signal.aborted)).toEqual([true, false])
    expect(f.created).toEqual(['first'])
    expect(f.selected).toEqual(['blank-first'])
  })
})
