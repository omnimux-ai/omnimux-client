import React, { useSyncExternalStore } from 'react'
import { agentPresenceStore } from './agentPresenceStore.js'

const subscribe = (listener: () => void) => agentPresenceStore.subscribe(listener)
const getSnapshot = () => agentPresenceStore.getState()

export function useAgentPresence() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function useAgentClipPresence(primaryId: string | undefined, secondaryId?: string) {
  return useSyncExternalStore(
    subscribe,
    () => agentPresenceStore.getClipPresence(primaryId, secondaryId),
    () => null,
  )
}

interface AgentTimelineOverlayProps {
  pixelsPerSecond: number
  totalHeight: number
  originX?: number
  projectId?: string
}

export const AgentTimelineOverlay: React.FC<AgentTimelineOverlayProps> = ({
  pixelsPerSecond,
  totalHeight,
  originX = 0,
  projectId,
}) => {
  const state = useAgentPresence()
  if (state.phase === 'idle') return null
  if (projectId && state.projectId && state.projectId !== projectId) return null

  const range = state.range
  const hasRange = range !== null && range.endSec > range.startSec
  const rangeLeft = hasRange ? originX + range.startSec * pixelsPerSecond : 0
  const rangeWidth = hasRange ? Math.max(4, (range.endSec - range.startSec) * pixelsPerSecond) : 0
  const cursorLeft = state.playheadSec !== null ? originX + state.playheadSec * pixelsPerSecond : null
  const clampedHeight = Math.max(1, totalHeight)

  if (!hasRange && cursorLeft === null) return null

  return (
    <div
      className="clip-agent-presence-overlay"
      data-agent-presence-phase={state.phase}
      aria-hidden="true"
      style={{ height: `${clampedHeight}px` }}
    >
      {hasRange && (
        <div
          className="clip-agent-presence-range"
          style={{ left: `${rangeLeft}px`, width: `${rangeWidth}px` }}
        />
      )}
      {cursorLeft !== null && (
        <div
          className="clip-agent-presence-cursor"
          style={{ left: `${cursorLeft}px` }}
        />
      )}
    </div>
  )
}
