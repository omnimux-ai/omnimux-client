import { MCP_SERVER_NAME, MCP_TOOL_PREFIX, UPSTREAM_MCP_TOOL_NAMES } from '../constants.js'
import { redactLogLine } from '../redact.js'
import { resolveAgentBinary, resolveCoreExecutable } from './platform.js'

/**
 * Bridge fury-agent's 19 native MCP tools via DSH's ctx.mcpManager stdio lifecycle.
 */
export function createMcpBridge({
  paths,
  configStore,
  platform = process.platform,
  logger,
  getMcpManager,
  getToolsService,
  mcpArgs = ['mcp'],
}) {
  let registered = false
  let lastError = null
  let managerStatus = 'unknown'

  function getStatus() {
    const toolsSvc = getToolsService?.()
    const liveTools = typeof toolsSvc?.list === 'function'
      ? toolsSvc.list().filter((t) => String(t?.name || '').startsWith(MCP_TOOL_PREFIX)).map((t) => t.name)
      : []
    return {
      serverName: MCP_SERVER_NAME,
      toolPrefix: MCP_TOOL_PREFIX,
      expectedToolsCount: UPSTREAM_MCP_TOOL_NAMES.length,
      registered,
      managerStatus,
      liveToolsCount: liveTools.length,
      lastError,
    }
  }

  function handleManagerStatusEvent(serverName, status) {
    if (serverName !== MCP_SERVER_NAME) return
    managerStatus = String(status?.state || status || 'unknown')
    if (status?.error) {
      lastError = redactLogLine(String(status.error))
    }
  }

  async function sync({ force = false } = {}) {
    const manager = getMcpManager?.()
    if (!manager || typeof manager.register !== 'function') {
      return getStatus()
    }
    if (registered && !force) return getStatus()

    const config = await configStore.load()
    const agent = await resolveAgentBinary({ paths, config, platform })
    if (!agent.installed || !agent.path) {
      return getStatus()
    }

    const resolvedCorePath = config.corePath
      ? await resolveCoreExecutable(config.corePath, platform)
      : null
    try {
      await manager.register(MCP_SERVER_NAME, {
        transport: 'stdio',
        command: agent.path,
        args: mcpArgs,
        env: {
          FURY_SOCKET: paths.socketPath,
          FURY_HOME: paths.dataDir,
          ...(resolvedCorePath ? { FURY_CORE: resolvedCorePath } : {}),
        },
      })
      registered = true
      lastError = null
    } catch (err) {
      lastError = redactLogLine(err instanceof Error ? err.message : String(err))
      logger?.warn?.('omnimux-social: MCP registration failed', { error: lastError })
    }
    return getStatus()
  }

  async function reconnect() {
    registered = false
    return sync({ force: true })
  }

  function dispose() {
    const manager = getMcpManager?.()
    if (registered && typeof manager?.unregister === 'function') {
      try {
        manager.unregister(MCP_SERVER_NAME)
      } catch (err) {
        logger?.warn?.('omnimux-social: MCP unregister failed during dispose', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    registered = false
  }

  return {
    getStatus,
    handleManagerStatusEvent,
    sync,
    reconnect,
    dispose,
  }
}
