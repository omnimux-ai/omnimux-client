/**
 * Clip project rewind checkpoint provider.
 *
 * Captures clip projects owned by the active session and restores them by
 * saving with `backupCurrent: true` so the pre-rollback state stays preserved
 * inside `.backups/` with a monotonically incremented revision number.
 */

function countClips(project) {
  const tracks = Array.isArray(project?.timeline?.tracks) ? project.timeline.tracks : []
  let count = 0
  for (const track of tracks) {
    if (Array.isArray(track?.clips)) count += track.clips.length
  }
  return count
}

/**
 * Create the clip project rewind checkpoint provider.
 * @param {{
 *   store: { list: Function, load: Function, save: Function },
 *   getHubEvents?: () => { emit?: Function } | undefined,
 * }} deps
 */
export function createClipRewindProvider(deps) {
  const store = deps.store

  return {
    id: 'omnimux-clip',
    kind: 'clip-project',

    capture({ sessionId }) {
      const listed = store.list({ sessionId, scope: 'session', limit: 20 })
      const projects = Array.isArray(listed?.projects) ? listed.projects : []
      const captured = []

      for (const row of projects) {
        if (!row?.id) continue
        let envelope
        try {
          envelope = store.load(row.id)
        } catch {
          continue
        }
        captured.push({
          artifactId: row.id,
          title: row.projectName || envelope.project?.name || row.id,
          meta: {
            revision: envelope.revision,
            clipCount: row.clipCount ?? countClips(envelope.project),
            trackCount: row.trackCount ?? (envelope.project?.timeline?.tracks?.length ?? 0),
          },
          payload: {
            project: structuredClone(envelope.project),
            ...(envelope.binding ? { binding: structuredClone(envelope.binding) } : {}),
            ...(envelope.ownerSessionId ? { ownerSessionId: envelope.ownerSessionId } : {}),
          },
        })
      }
      return captured
    },

    describeDiff(entry) {
      let current
      try {
        current = store.load(entry.artifactId)
      } catch {
        return {
          kind: 'clip-project',
          id: entry.artifactId,
          title: entry.title,
          available: false,
          changed: false,
        }
      }
      const targetRevision = Number(entry.meta?.revision ?? 0)
      const currentClipCount = countClips(current.project)
      const targetClipCount = Number(entry.meta?.clipCount ?? 0)
      return {
        kind: 'clip-project',
        id: entry.artifactId,
        title: current.project?.name || entry.title,
        available: true,
        changed: current.revision !== targetRevision,
        fromRevision: current.revision,
        toRevision: targetRevision,
        currentClipCount,
        targetClipCount,
      }
    },

    restore(entry, ctx = {}) {
      const current = store.load(entry.artifactId)
      const saved = store.save(entry.artifactId, structuredClone(entry.payload.project), {
        expectedRevision: current.revision,
        ...(entry.payload.binding ? { binding: entry.payload.binding } : {}),
        ...(entry.payload.ownerSessionId ? { ownerSessionId: entry.payload.ownerSessionId } : {}),
        backupCurrent: true,
      })
      deps.getHubEvents?.()?.emit?.({
        type: 'omnimux:clip:project-restored',
        payload: {
          projectId: entry.artifactId,
          revision: saved.revision,
          sessionId: ctx.childSessionId || ctx.sessionId,
        },
      })
      return {
        kind: 'clip-project',
        id: entry.artifactId,
        title: saved.project?.name || entry.title,
        newRevision: saved.revision,
      }
    },
  }
}
