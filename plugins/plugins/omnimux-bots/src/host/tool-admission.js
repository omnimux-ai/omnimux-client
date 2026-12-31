const TOOL_SOURCE_DEFINITIONS = Symbol.for('omnimux.toolSource.definitions')

/**
 * Include Bot tools through a source that evaluates access for the querying
 * Agent. Role, task, and room changes are visible on the next lookup without
 * keeping another set of grants or requiring Agent recreation.
 */
export function registerBotTool(tools, definition, when) {
  if (typeof tools.include === 'function') {
    const admitted = agent => agent !== undefined && when({ agent })
    const source = {
      get: (name, agent) => name === definition.name && admitted(agent) ? definition : undefined,
      getAll: agent => admitted(agent) ? [definition] : [],
    }
    Object.defineProperty(source, TOOL_SOURCE_DEFINITIONS, {
      value: Object.freeze([definition]),
    })
    return tools.include(source)
  }

  // Older host adapters and isolated test contexts still accept the explicit
  // predicate. The published Bots entry requires the scoped registry above.
  return tools.register(definition, { when })
}
