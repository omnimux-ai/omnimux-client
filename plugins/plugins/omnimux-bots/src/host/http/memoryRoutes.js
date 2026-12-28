import { NOT_HANDLED } from './params.js'

export async function handleMemoryGet({ cleanSubpath, query, services }) {
  const { memory } = services
  if (cleanSubpath === 'memory') {
    return memory.memoryView({
      botId: query.botId,
      roomId: query.roomId,
      summarize: query.summarize === '1' || query.summarize === 'true',
      regenerate: query.regenerate === '1' || query.regenerate === 'true',
    })
  }
  if (cleanSubpath === 'memory/history') {
    return memory.memoryHistory({
      botId: query.botId,
      roomId: query.roomId,
      before: query.before,
    })
  }
  return NOT_HANDLED
}

export async function handleMemoryWrite({ method, cleanSubpath, body, services }) {
  const { memory } = services
  if (method === 'POST' && cleanSubpath === 'memory/ask') return memory.memoryAsk(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/add') return memory.memoryAdd(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/edit') return memory.memoryEdit(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/forget') return memory.memoryForget(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/pin') return memory.memoryPin(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/layer') return memory.memoryLayer(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/move') return memory.memoryMove(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/restore') return memory.memoryRestore(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/tidy-undo') return memory.memoryTidyUndo(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/tidy') return memory.memoryTidyRun(body ?? {})
  if (method === 'POST' && cleanSubpath === 'memory/config') return memory.setMemoryConfig(body ?? {})
  return NOT_HANDLED
}
