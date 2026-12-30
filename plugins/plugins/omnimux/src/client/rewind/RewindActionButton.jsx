import { IconButton } from 'dsh-ui-kit'
import { getGlobalRewindStore } from './store.js'

function RewindArrowIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6.5 3.5L3 7l3.5 3.5" />
      <path d="M3 7h6.5a3.5 3.5 0 0 1 0 7H7" />
    </svg>
  )
}

/**
 * Action button rendered inside `conversation.chat.user-actions` for durable
 * user messages so creators can rewind the session back to before that turn.
 */
export function RewindActionButton(props) {
  const { sessionId, messageId, t, useSession, store } = props ?? {}
  const origin = typeof useSession === 'function' ? useSession((s) => s?.origin) : undefined
  if (!sessionId || !messageId) return null
  if (origin === 'subagent' || origin === 'side') return null

  const label = typeof t === 'function' ? t('rewind.action') : '回退到此步'
  const activeStore = store ?? getGlobalRewindStore()

  return (
    <IconButton
      variant="ghost"
      size="sm"
      className="omx-rewind-action-btn"
      aria-label={label}
      title={label}
      data-omx-rewind-action=""
      onClick={() => activeStore.open({ sessionId, messageId })}
    >
      <RewindArrowIcon />
    </IconButton>
  )
}
