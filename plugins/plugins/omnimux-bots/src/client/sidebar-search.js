/**
 * Accent-insensitive (NFD/NFC) and unspaced CJK/Latin search helpers for the Bots sidebar.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

// Preserve semantic vowel signs (Indic/Thai) while folding optional accents, Arabic/Hebrew points,
// and Devanagari nasal signs (माँ vs मां).
const OPTIONAL_MARKS = /(?=[\p{Diacritic}\p{Script=Inherited}\p{Script=Arabic}\p{Script=Hebrew}\u0901\u0902])\p{M}/gu

export function foldSearchText(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(OPTIONAL_MARKS, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .normalize('NFC')
}

export function tokenizeSearchQuery(query) {
  const folded = foldSearchText(query).trim()
  return folded ? folded.split(/\s+/u).filter(Boolean) : []
}

export function matchesBotSearch(text, query) {
  const tokens = tokenizeSearchQuery(query)
  if (tokens.length === 0) return true
  const haystack = foldSearchText(text)
  return tokens.every(token => haystack.includes(token))
}
