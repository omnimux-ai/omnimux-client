export interface GuideState {
  selectedId: string | null
  prompt: string | null
}

export interface GuideSessionLike {
  id?: string
  sessionId?: string
  blank?: boolean
  awaitingFirstTurn?: boolean
  running?: boolean
}

export interface SelectStarterResult {
  status: 'unchanged' | 'applied'
  state: GuideState
  draft: string
}

export interface GuideStore {
  get(id: string): GuideState
  set(id: string, state: GuideState): void
  subscribe(fn: () => void): () => void
  dispose(): void
}

export declare const BOT_ROOM_RELAY_SESSION_PREFIX: 'bot-room-relay-'
export declare function emptyGuideState(): GuideState
export declare function selectStarter(
  state: GuideState,
  draft: string,
  starter: { id: string; prompt: string },
): SelectStarterResult
export declare function isBotRoomRelaySession(session?: GuideSessionLike | null, sessionId?: string): boolean
export declare function isBlankConversation(
  session?: GuideSessionLike | null,
  hasActiveTargets?: boolean,
  sessionId?: string,
): boolean
export declare function createGuideStore(): GuideStore
