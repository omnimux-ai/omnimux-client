import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bindBotConversationPresentation } from './conversation-presentation.js'

const bot = {
  id: 'bot-1', sessionId: 'foreground', segments: [], tasks: [
    { id: 'task-1', sessionId: 'task-current', status: 'done', segments: [{ sessionId: 'task-old' }] },
  ],
}
const ownership = { bots: [bot], ownedSessionIds: ['foreground', 'task-current', 'task-old', 'reserved'] }

function observable(value) {
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      value = next
      for (const listener of [...listeners]) listener()
    },
    listeners,
  }
}

function fixture(initialOwnership = ownership, initiallyMounted) {
  const client = observable(initialOwnership)
  const mounted = observable(initiallyMounted)
  const list = observable({ phase: 'ready', ids: [], byId: {}, projectionsBySession: {} })
  const bindings = new Map()
  const activations = []
  const definitions = new Map([['chat', {}]])
  const sources = {
    sidebarRight: { mounted },
    sessions: { list, binding: id => bindings.get(id) },
    uiConversation: {
      views: {
        register(definition) {
          assert.ok(!definitions.has(definition.target))
          definitions.set(definition.target, definition)
          return () => definitions.delete(definition.target)
        },
      },
      binding(binding) {
        assert.equal(binding, bindings.get(binding.sessionId))
        return {
          activate(target) {
            assert.ok(definitions.has(target))
            activations.push({ binding, target })
          },
        }
      },
    },
  }
  function retain(sessionId) {
    const binding = { sessionId }
    bindings.set(sessionId, binding)
    list.set({ ...list.getSnapshot() })
    return binding
  }
  return { bind: () => bindBotConversationPresentation(client, sources), client, mounted, list, retain, activations, definitions }
}

test('activates a restored Bot conversation once its exact native session is retained', () => {
  const { bind, client, mounted, list, retain, activations, definitions } = fixture({ bots: [], ownedSessionIds: [] }, 'foreground')
  const dispose = bind()
  client.set(ownership)
  assert.deepEqual(activations, [])
  const binding = retain('foreground')
  assert.deepEqual(activations.map(entry => entry.binding), [binding])
  const definition = definitions.get(activations[0].target)
  const view = definition.create()
  assert.equal(definition.isActive(view.replace({ nodes: [] })), true)
  client.set(ownership)
  list.set({ ...list.getSnapshot() })
  mounted.set(undefined)
  mounted.set('foreground')
  assert.equal(activations.length, 1)
  const restored = retain('foreground')
  assert.deepEqual(activations.map(entry => entry.binding), [binding, restored])
  dispose()
})

test('does not activate project sessions, unselected Bot sessions or provisioning reservations', () => {
  const { bind, mounted, retain, activations } = fixture(ownership, 'project')
  retain('project')
  retain('reserved')
  const oldTask = retain('task-old')
  const currentTask = retain('task-current')
  const dispose = bind()
  mounted.set('reserved')
  assert.deepEqual(activations, [])
  mounted.set('task-old')
  mounted.set('task-current')
  assert.deepEqual(activations.map(entry => entry.binding), [oldTask, currentTask])
  dispose()
})

test('unregisters the Bot view and releases its listeners on unload', () => {
  const { bind, client, mounted, list, retain, definitions, activations } = fixture(ownership, 'foreground')
  const binding = retain('foreground')
  const dispose = bind()
  assert.deepEqual(activations.map(entry => entry.binding), [binding])
  const staleCallback = [...mounted.listeners][0]
  dispose()
  dispose()
  assert.deepEqual([...definitions.keys()], ['chat'])
  for (const source of [client, mounted, list]) assert.equal(source.listeners.size, 0)
  retain('task-current')
  mounted.set('task-current')
  client.set(ownership)
  staleCallback()
  assert.equal(activations.length, 1)
})

test('unlocks blank group room parts and custom-directory threads on late binding and open settling', () => {
  const roomOwnership = {
    bots: [bot],
    rooms: [{ id: 'room-1', sessionId: 'room-part-1', parts: [{ sessionId: 'room-part-old' }], sessions: { 'bot-1': 'room-mem-1' } }],
    ownedSessionIds: ['foreground', 'room-part-1', 'room-part-old', 'room-mem-1'],
  }
  const client = observable(roomOwnership)
  const mounted = observable(undefined)
  const list = observable({ phase: 'ready', ids: [], byId: {}, projectionsBySession: {} })
  const uiCurrent = observable(undefined)
  const bindings = new Map()
  const retainInfos = new Map()
  const sessionStores = new Map()
  const activations = []
  const definitions = new Map([['chat', {}]])

  const getRetain = (id) => {
    if (!retainInfos.has(id)) retainInfos.set(id, observable(undefined))
    return retainInfos.get(id)
  }
  const bindSession = (sessionId, initialSnap) => {
    const store = observable(initialSnap)
    sessionStores.set(sessionId, store)
    const binding = { sessionId, session: store }
    bindings.set(sessionId, binding)
    return binding
  }

  const dispose = bindBotConversationPresentation(client, {
    sidebarRight: { mounted },
    uiSession: { adapter: { current: uiCurrent } },
    sessions: {
      list,
      binding: id => bindings.get(id),
      retainInfo: id => getRetain(id),
    },
    uiConversation: {
      views: {
        register(definition) {
          definitions.set(definition.target, definition)
          return () => definitions.delete(definition.target)
        },
      },
      binding(binding) {
        return {
          activate(target) {
            activations.push({ sessionId: binding.sessionId, target })
          },
        }
      },
    },
  })

  // Late binding: session starts unbound, then retainInfo fires once DSH retains it
  assert.equal(activations.length, 0)
  assert.equal(getRetain('room-part-1').listeners.size, 1)
  bindSession('room-part-1', { blank: true, openState: 'open' })
  getRetain('room-part-1').set({ retained: true })
  assert.deepEqual(activations, [{ sessionId: 'room-part-1', target: 'omnimux-bot-conversation' }])
  assert.equal(getRetain('room-part-1').listeners.size, 0)

  // Settling watch: cold -> loading -> open on a blank custom-dir Bot session activates once open
  bindSession('foreground', { blank: false, openState: 'cold' })
  uiCurrent.set('foreground')
  assert.equal(activations.length, 1)
  sessionStores.get('foreground').set({ blank: false, openState: 'loading' })
  assert.equal(activations.length, 1)
  sessionStores.get('foreground').set({ blank: true, openState: 'open' })
  assert.deepEqual(activations.map(a => a.sessionId), ['room-part-1', 'foreground'])
  assert.equal(sessionStores.get('foreground').listeners.size, 0)

  // Non-blank settling does NOT activate an unmounted member session
  bindSession('room-mem-1', { blank: false, openState: 'cold' })
  list.set({ ...list.getSnapshot() })
  sessionStores.get('room-mem-1').set({ blank: false, openState: 'open' })
  assert.deepEqual(activations.map(a => a.sessionId), ['room-part-1', 'foreground'])
  assert.equal(sessionStores.get('room-mem-1').listeners.size, 0)

  // Unload clears retainInfo, session, and uiSession listeners
  dispose()
  assert.equal(uiCurrent.listeners.size, 0)
  for (const store of retainInfos.values()) assert.equal(store.listeners.size, 0)
  for (const store of sessionStores.values()) assert.equal(store.listeners.size, 0)
})
