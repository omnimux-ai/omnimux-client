import { AgentBrandIcon } from '../agent-brand-icons.jsx'
import { LOCAL_AGENT_IDS } from './catalog.js'

const LOCAL_SET = new Set(LOCAL_AGENT_IDS)

/**
 * Monochrome brand mark for an agent rail tab or composer trigger.
 * Reuses existing OmniMux `AgentBrandIcon` for the 7 local agents.
 * @param {{ id: string, size?: number, name?: string }} props
 */
export function SwitcherBrandIcon({ id, size = 18, name = '' }) {
  if (LOCAL_SET.has(id)) {
    return (
      <span
        className="omx-cs-brand"
        data-omx-cs-brand={id}
        style={{ '--omnimux-cs-icon-size': `${size}px` }}
        aria-hidden="true"
      >
        <AgentBrandIcon id={id} name={name || id} />
      </span>
    )
  }
  if (id === 'byok') {
    return (
      <svg
        className="omx-cs-icon"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="8" cy="15" r="4" />
        <path d="m10.8 12.2 8.2-8.2" />
        <path d="m16 7 2 2" />
        <path d="m18.5 4.5 2 2" />
      </svg>
    )
  }
  return (
    <svg
      className="omx-cs-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12.9 2.6 19 6a1 1 0 0 1 .5.87v6.26a1 1 0 0 1-.5.87l-6.1 3.4a1.8 1.8 0 0 1-1.8 0L5 14a1 1 0 0 1-.5-.87V6.87A1 1 0 0 1 5 6l6.1-3.4a1.8 1.8 0 0 1 1.8 0Z" />
      <path d="M4.8 6.6 12 10.6l7.2-4" />
      <path d="M12 10.6V17.4" />
    </svg>
  )
}

export function SearchIcon({ size = 14 }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.6 10.6 3.1 3.1" />
    </svg>
  )
}

export function RefreshIcon({ size = 14, spinning = false }) {
  return (
    <svg
      className={spinning ? 'omx-cs-spin' : undefined}
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.65L13.5 6" />
      <path d="M13.5 2.7V6h-3.3" />
    </svg>
  )
}

export function CheckIcon({ size = 14 }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m3 8.2 3.1 3.1L13 4.5" />
    </svg>
  )
}

export function ChevronDownIcon({ size = 12, open = false }) {
  return (
    <svg
      className={open ? 'omx-cs-chevron is-open' : 'omx-cs-chevron'}
      viewBox="0 0 12 12"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m2.5 4.25 3.5 3.5 3.5-3.5" />
    </svg>
  )
}

export function LoginIcon({ size = 13 }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6.5 2.5h5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-5" />
      <path d="M2.5 8h7" />
      <path d="m7 5.2 2.8 2.8L7 10.8" />
    </svg>
  )
}

export function SettingsSlidersIcon({ size = 14 }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <path d="M2.5 4.5h11" />
      <circle cx="5.5" cy="4.5" r="1.5" fill="var(--dsw-alias-bg-layer-2)" />
      <path d="M2.5 11.5h11" />
      <circle cx="10.5" cy="11.5" r="1.5" fill="var(--dsw-alias-bg-layer-2)" />
    </svg>
  )
}
