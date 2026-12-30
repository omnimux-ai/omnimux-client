/**
 * Original monochrome/token-safe SVG brand marks for OmniMux Bots agents.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

function monolineProps(size, className) {
  return {
    width: size,
    height: size,
    viewBox: '0 0 20 20',
    fill: 'none',
    'aria-hidden': true,
    focusable: 'false',
    className: ['omx-agent-brand-svg', className].filter(Boolean).join(' '),
  }
}

function baseOf(agentId) {
  if (!agentId) return 'cloud'
  const raw = String(agentId)
  const at = raw.indexOf('@')
  return at > 0 ? raw.slice(0, at) : raw
}

function monogramOf(agentId) {
  const clean = baseOf(agentId)
    .replace(/^local-(?:acp-)?/u, '')
    .trim()
  if (!clean) return '?'
  const parts = clean.split(/[-_\s]+/u).filter(Boolean)
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
  return clean.slice(0, 2).toUpperCase()
}

export function AgentBrandIcon({ agentId = 'cloud', size = 18, className = '' }) {
  const raw = String(agentId ?? 'cloud')
  const isProfile = raw.includes('@')
  const base = baseOf(raw)
  const props = monolineProps(size, className)

  let glyph
  if (base === 'cloud') {
    glyph = (
      <svg {...props}>
        <path d="M5.6 13.8h8.1a2.9 2.9 0 0 0 .4-5.76A4.4 4.4 0 0 0 5.9 6.9a3.1 3.1 0 0 0-.3 6.9Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <circle cx="10" cy="10.4" r="1.4" fill="currentColor" />
      </svg>
    )
  } else if (base === 'local-codex-cli') {
    glyph = (
      <svg {...props}>
        <rect x="3" y="3" width="14" height="14" rx="4" stroke="currentColor" strokeWidth="1.45" />
        <path d="m6.7 8 2.4 2-2.4 2M10.4 12h3" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  } else if (base === 'local-claude-code') {
    glyph = (
      <svg {...props}>
        <path d="M10 2.6v14.8M2.6 10h14.8M4.8 4.8l10.4 10.4M15.2 4.8 4.8 15.2" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      </svg>
    )
  } else if (base === 'local-antigravity') {
    glyph = (
      <svg {...props}>
        <path d="M10 3.2 15.8 16H13l-3-6.6L7 16H4.2L10 3.2Z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
        <path d="M7.6 12.6h4.8" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      </svg>
    )
  } else if (base === 'local-grok-cli') {
    glyph = (
      <svg {...props}>
        <circle cx="10" cy="10" r="5.6" stroke="currentColor" strokeWidth="1.45" />
        <path d="M4.2 15.8 15.8 4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  } else if (base === 'local-dsh-cli') {
    glyph = (
      <svg {...props}>
        <path d="M3.2 10.8c2.1-4 6.6-5.2 10.7-3.3 1.4.6 2.3 1.6 3 2.5-1.1 3.4-4.7 5.2-8.7 4.4-2.1-.4-3.8-1.7-5-3.6Z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
        <circle cx="12.6" cy="9.4" r="1" fill="currentColor" />
      </svg>
    )
  } else if (base === 'local-gemini-cli') {
    glyph = (
      <svg {...props}>
        <path d="M10 2.5c.6 4.1 3.4 6.9 7.5 7.5-4.1.6-6.9 3.4-7.5 7.5-.6-4.1-3.4-6.9-7.5-7.5 4.1-.6 6.9-3.4 7.5-7.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
      </svg>
    )
  } else if (base === 'local-opencode' || base === 'local-opencode2') {
    glyph = (
      <svg {...props}>
        <rect x="3.5" y="3.5" width="13" height="13" rx="3" stroke="currentColor" strokeWidth="1.45" />
        <rect x="7" y="7" width="6" height="6" rx="1.2" stroke="currentColor" strokeWidth="1.4" />
        {base === 'local-opencode2' && <circle cx="15" cy="5" r="2" fill="currentColor" />}
      </svg>
    )
  } else if (base === 'local-omp') {
    glyph = (
      <svg {...props}>
        <polygon points="10,2.8 16.4,6.4 16.4,13.6 10,17.2 3.6,13.6 3.6,6.4" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
        <circle cx="10" cy="10" r="2" fill="currentColor" />
      </svg>
    )
  } else if (base === 'local-hermes') {
    glyph = (
      <svg {...props}>
        <path d="M4.5 14.2 10 4.2l5.5 10" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M6.4 11.4h7.2M4 16h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  } else if (base === 'local-mimo-code') {
    glyph = (
      <svg {...props}>
        <path d="M3.5 14.5V5.5l3.2 4.6L10 5.5l3.3 4.6 3.2-4.6v9" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  } else if (base === 'local-copilot-cli') {
    glyph = (
      <svg {...props}>
        <rect x="3" y="6.2" width="14" height="8.4" rx="4.2" stroke="currentColor" strokeWidth="1.45" />
        <circle cx="7.4" cy="10.4" r="1.2" fill="currentColor" />
        <circle cx="12.6" cy="10.4" r="1.2" fill="currentColor" />
      </svg>
    )
  } else if (base === 'local-cursor-cli') {
    glyph = (
      <svg {...props}>
        <path d="M4.6 3.6 15.8 9.2l-5 1.7-1.7 5L4.6 3.6Z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
      </svg>
    )
  } else if (base === 'local-kimi-cli') {
    glyph = (
      <svg {...props}>
        <path d="M12.8 4.4a6.2 6.2 0 1 0 2.8 9.2A5 5 0 0 1 12.8 4.4Z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
      </svg>
    )
  } else if (base === 'local-kiro-cli') {
    glyph = (
      <svg {...props}>
        <path d="M5.5 15.8V9a4.5 4.5 0 1 1 9 0v6.8l-2.2-1.4-2.3 1.4-2.3-1.4-2.2 1.4Z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
        <circle cx="8.4" cy="9.2" r="0.9" fill="currentColor" />
        <circle cx="11.6" cy="9.2" r="0.9" fill="currentColor" />
      </svg>
    )
  } else if (base === 'local-factory-droid') {
    glyph = (
      <svg {...props}>
        <circle cx="10" cy="10" r="6" stroke="currentColor" strokeWidth="1.45" />
        <path d="M10 6.5v7M6.5 10h7" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      </svg>
    )
  } else if (base === 'local-qoder') {
    glyph = (
      <svg {...props}>
        <circle cx="9.6" cy="9.6" r="5.4" stroke="currentColor" strokeWidth="1.45" />
        <path d="m12.8 12.8 3.2 3.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    )
  } else if (base === 'local-pi') {
    glyph = (
      <svg {...props}>
        <path d="M4.2 5.6h11.6M7.4 5.6v9.8M12.8 5.6v7.4c0 1.4.8 2.4 2 2.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  } else if (base === 'local-muse') {
    glyph = (
      <svg {...props}>
        <path d="M3.4 15V6.2c0-1.1 1.3-1.6 2-.8L10 10.6l4.6-5.2c.7-.8 2-.3 2 .8V15" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="10" cy="14.6" r="1.2" fill="currentColor" />
      </svg>
    )
  } else if (base === 'local-zcode') {
    glyph = (
      <svg {...props}>
        <path d="M4.2 5h8.2L4.2 15h8.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="m14.2 7.4 2.4 2.6-2.4 2.6" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  } else if (base === 'local-qwen-code') {
    glyph = (
      <svg {...props}>
        <polygon points="10,3 16,6.5 16,13.5 10,17 4,13.5 4,6.5" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
        <path d="m11.4 11.4 2.4 2.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
    )
  } else {
    glyph = (
      <span className="omx-agent-brand-mono" aria-hidden="true">
        {monogramOf(base)}
      </span>
    )
  }

  return (
    <span className="omx-agent-brand-wrap" data-profile={isProfile ? 'true' : undefined}>
      {glyph}
      {isProfile && <span className="omx-agent-brand-profile-dot" aria-hidden="true" />}
    </span>
  )
}
