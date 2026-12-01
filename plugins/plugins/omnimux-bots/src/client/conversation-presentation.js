import { ownSession } from './store.js'

const botThreadView = {
  target: 'omnimux-bot-conversation',
  create: () => ({ empty: false, replace: () => true, apply: () => true }),
  isActive: visible => visible === true,
}

/** Keep the native composer on-screen for a provisioned Bot thread, including before its first prompt. */
export function bindBotConversationPresentation(client, { uiConversation, sessions, sidebarRight }) {
  const { mounted } = sidebarRight
  const unregisterView = uiConversation.views.register(botThreadView)
  const activated = new WeakSet()
  let disposed = false

  function sync() {
    if (disposed) return
    const id = mounted.getSnapshot()
    if (id === undefined || !ownSession(client.getSnapshot().bots, id)) return
    const binding = sessions.binding(id)
    if (binding?.sessionId !== id || activated.has(binding)) return
    activated.add(binding)
    try {
      uiConversation.binding(binding).activate(botThreadView.target)
    } catch (error) {
      activated.delete(binding)
      throw error
    }
  }

  const subscriptions = []
  function dispose() {
    if (disposed) return
    disposed = true
    for (const unsubscribe of subscriptions) unsubscribe()
    unregisterView()
  }
  try {
    for (const source of [client, mounted, sessions.list]) subscriptions.push(source.subscribe(sync))
    sync()
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
