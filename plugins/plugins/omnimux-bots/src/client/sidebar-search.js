/**
 * Accent-insensitive (NFD/NFC) and unspaced CJK/Latin search helpers for the Bots sidebar.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

export function foldSearchText(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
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
