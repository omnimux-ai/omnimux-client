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
