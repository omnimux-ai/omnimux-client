import assert from 'node:assert/strict'

export function workspaceRegistryFixture(directories, options = {}) {
  const paths = new Map(Object.entries(directories))
  const workspaces = new Map([...paths.keys()].map(id => [id, { id, defaultEnvironmentId: `env-${id}` }]))
  const workspaceByEnvironment = new Map([...workspaces.values()].map(workspace => [workspace.defaultEnvironmentId, workspace.id]))

  return {
    get: id => workspaces.get(id),
    list: () => [...workspaces.values()],
    environments: {
      mainDirectory(environmentId) {
        assert.ok(workspaceByEnvironment.has(environmentId), 'Unknown test workspace environment')
        return paths.get(workspaceByEnvironment.get(environmentId))
      },
      setMainDirectory(environmentId, directory) {
        assert.ok(workspaceByEnvironment.has(environmentId), 'Unknown test workspace environment')
        paths.set(workspaceByEnvironment.get(environmentId), directory)
      },
    },
    ...options,
  }
}
