/** An immutable browser view over the Host-owned Session and Workspace lists. */

function withoutOwnedIds(ids, owned) {
  return ids.some(id => owned.has(id)) ? ids.filter(id => !owned.has(id)) : ids
}

function withoutOwnedKeys(record, owned) {
  const ownedInRecord = [...owned].filter(id => Object.hasOwn(record, id))
  if (ownedInRecord.length === 0) return record
  const visible = { ...record }
  for (const id of ownedInRecord) delete visible[id]
  return visible
}

export function projectWorkspaces(snapshot, owned) {
  if (owned.size === 0) return snapshot
  const items = snapshot.items.map(workspace => {
    const sessionIds = withoutOwnedIds(workspace.sessionIds, owned)
    return sessionIds === workspace.sessionIds ? workspace : { ...workspace, sessionIds }
  })
  const archivedSessionIds = withoutOwnedIds(snapshot.archivedSessionIds, owned)
  const pinnedSessionIds = withoutOwnedIds(snapshot.pinnedSessionIds, owned)
  const changed = items.some((workspace, index) => workspace !== snapshot.items[index])
  if (!changed && archivedSessionIds === snapshot.archivedSessionIds && pinnedSessionIds === snapshot.pinnedSessionIds) return snapshot
  return {
    ...snapshot,
    items: changed ? items : snapshot.items,
    archivedSessionIds,
    pinnedSessionIds,
  }
}

export function projectSessions(snapshot, owned) {
  if (owned.size === 0) return snapshot
  const ids = withoutOwnedIds(snapshot.ids, owned)
  // Content search resolves the Host's hits through byId, including late responses.
  const byId = withoutOwnedKeys(snapshot.byId, owned)
  const projectionsBySession = withoutOwnedKeys(snapshot.projectionsBySession, owned)
  if (ids === snapshot.ids && byId === snapshot.byId && projectionsBySession === snapshot.projectionsBySession) return snapshot
  return { ...snapshot, ids, byId, projectionsBySession }
}

function projectSource(source, ownership, project) {
  let input
  let owned
  let output
  return {
    getSnapshot() {
      const next = source.getSnapshot()
      const nextOwned = ownership.getSnapshot()
      if (next !== input || nextOwned !== owned) {
        output = project(next, nextOwned)
        input = next
        owned = nextOwned
      }
      return output
    },
    subscribe(listener) {
      const unsubscribeSource = source.subscribe(listener)
      const unsubscribeOwnership = ownership.subscribe(listener)
      return () => {
        unsubscribeSource()
        unsubscribeOwnership()
      }
    },
  }
}

function ownershipSource(bots) {
  let ids
  let phase
  let owned = new Set()
  return {
    getSnapshot() {
      const { ownedSessionIds: next, phase: nextPhase } = bots.getSnapshot()
      // A recovered service must restart search even with an empty roster.
      if (next !== ids || nextPhase !== phase) {
        const nextOwned = new Set(next)
        if (nextPhase !== phase || nextOwned.size !== owned.size || [...nextOwned].some(id => !owned.has(id))) owned = nextOwned
        ids = next
        phase = nextPhase
      }
      return owned
    },
    subscribe: listener => bots.subscribe(listener),
  }
}

// Only row visibility follows the Bot tree. Ownership changes must still
// invalidate in-flight searches while the tree is missing.
export function workspaceBrowserSources(bots, visibleBots, workspaces, sessions) {
  const visible = ownershipSource(visibleBots)
  return {
    workspaces: projectSource(workspaces, visible, projectWorkspaces),
    sessions: projectSource(sessions, visible, projectSessions),
    projectOwnership: ownershipSource(bots),
  }
}
