/**
 * Crisp monochrome SVG icons for Quick Prompts (zero emoji / Unicode glyphs).
 */

export function PromptBubbleIcon({ size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20.25 10.5V7.75a4 4 0 0 0-4-4h-8.5a4 4 0 0 0-4 4v8.5a4 4 0 0 0 4 4h2.75" />
      <path d="M8 8h8" />
      <path d="M12 8v7" />
      <path d="M18.65 13.75a1.65 1.65 0 0 1 2.33 2.33l-3.9 3.9a.75.75 0 0 1-.53.22h-2.3a.5.5 0 0 1-.5-.5v-2.3a.75.75 0 0 1 .22-.53z" />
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
