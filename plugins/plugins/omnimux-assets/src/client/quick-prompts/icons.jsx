/**
 * Crisp monochrome SVG icons for Quick Prompts (zero emoji / Unicode glyphs).
 */

export function PromptBubbleIcon({ size = 15 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 3.5h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-4l-2.8 2v-2H3.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z" />
      <path d="M5.5 6.8h5" />
      <path d="M5.5 9.2h3.2" />
    </svg>
  )
}

export function SearchIcon({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7.2 12.2a5 5 0 1 1 0-10 5 5 0 0 1 0 10z" />
      <path d="M14 14l-3.1-3.1" />
    </svg>
  )
}

export function StarIcon({ size = 13, filled = false }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill={filled ? 'currentColor' : 'none'}
      stroke={filled ? 'none' : 'currentColor'}
      strokeWidth="1.4"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.6l1.85 3.75 4.14.6-3 2.92.71 4.12L8 11.04 4.3 12.99l.71-4.12-3-2.92 4.14-.6L8 1.6z" />
    </svg>
  )
}

export function ArrowUpIcon({ size = 13 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 12.5V3.5" />
      <path d="M4.5 7L8 3.5 11.5 7" />
    </svg>
  )
}

export function ArrowDownIcon({ size = 13 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 3.5v9" />
      <path d="M4.5 9L8 12.5 11.5 9" />
    </svg>
  )
}

export function PlusIcon({ size = 12 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M8 3v10" />
      <path d="M3 8h10" />
    </svg>
  )
}
