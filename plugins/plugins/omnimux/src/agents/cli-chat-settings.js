import { KNOWN_AGENTS, getAcpAgent } from './cli-registry.js'

export const ACP_CHAT_AGENTS = Object.freeze(KNOWN_AGENTS.map(({ id }) => getAcpAgent(id)).filter(Boolean))

export function acpAgentForProvider(providerId) {
  return ACP_CHAT_AGENTS.find((agent) => agent.providerId === providerId)
}

export function hasAcpChatAuthorization(spec, auth) {
  return spec.allowUnverifiedAuth === true || auth?.state === 'signed-in'
}

/** A connection is an OmniMux preference. The CLI still owns authorization. */
export function isCliChatEnabled(settings, agentId) {
  if (agentId === 'qwen') return settings?.qwenCliConnected === true
  return Array.isArray(settings?.localCliChatAgents) && settings.localCliChatAgents.includes(agentId)
}

export function cliChatConnectionPatch(settings, agentId, enabled) {
  // Keep the shipped Qwen preference compatible with existing profiles.
  if (agentId === 'qwen') return { qwenCliConnected: enabled }
  const current = Array.isArray(settings?.localCliChatAgents) ? settings.localCliChatAgents : []
  const agents = current.filter((id) => id !== agentId)
  return { localCliChatAgents: enabled ? [...agents, agentId] : agents }
}
