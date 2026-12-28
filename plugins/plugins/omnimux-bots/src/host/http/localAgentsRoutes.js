import { NOT_HANDLED, decodePathParam } from './params.js'

export async function handleLocalAgentsGet({ cleanSubpath, query, signal, services }) {
  const { localAgents } = services
  if (cleanSubpath === 'local-agents') {
    return localAgents.localAgentsEndpoint('list', {
      probe: query.probe === '1' || query.probe === 'true',
      signal,
    })
  }
  if (cleanSubpath === 'local-agents/models') {
    return localAgents.localAgentsEndpoint('models', {
      route: query.route,
      cwd: query.cwd,
      fresh: query.fresh === '1' || query.fresh === 'true',
    })
  }
  return NOT_HANDLED
}

export async function handleLocalAgentsWrite({ method, cleanSubpath, body, signal, services }) {
  const { localAgents } = services
  if (method === 'POST' && cleanSubpath === 'local-agents/refresh') {
    return localAgents.localAgentsEndpoint('refresh', { signal })
  }
  if (method === 'POST' && cleanSubpath === 'local-agents/custom') {
    return localAgents.localAgentsEndpoint('add-custom', body ?? {})
  }
  const localCustomMatch = /^local-agents\/custom\/([^/]+)$/.exec(cleanSubpath)
  if (localCustomMatch && method === 'DELETE') {
    return localAgents.localAgentsEndpoint('remove-custom', { id: decodePathParam(localCustomMatch[1]) })
  }
  if (method === 'POST' && cleanSubpath === 'local-agents/profiles') {
    return localAgents.localAgentsEndpoint('add-profile', body ?? {})
  }
  const localProfileMatch = /^local-agents\/profiles\/([^/]+)$/.exec(cleanSubpath)
  if (localProfileMatch && method === 'DELETE') {
    return localAgents.localAgentsEndpoint('remove-profile', { route: decodePathParam(localProfileMatch[1]) })
  }
  return NOT_HANDLED
}
