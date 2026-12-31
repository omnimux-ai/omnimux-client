/**
 * Thin fetch wrappers for `/omnimux/assets/quick-prompts`.
 */
import { assetsRequest } from '../api.js'

const ENDPOINT = '/omnimux/assets/quick-prompts'

export function fetchQuickPrompts() {
  return assetsRequest(ENDPOINT, { cache: 'no-cache' })
}

export function exportQuickPrompts() {
  return assetsRequest(`${ENDPOINT}?format=export`, { cache: 'no-cache' })
}

export function upsertQuickPrompt(input) {
  return assetsRequest(ENDPOINT, {
    method: 'POST',
    body: {
      action: 'upsert',
      ...(input.id ? { id: input.id } : {}),
      title: input.title,
      group: input.group,
      pinned: Boolean(input.pinned),
      content: input.content,
    },
  })
}

export function deleteQuickPrompt(id) {
  return assetsRequest(ENDPOINT, {
    method: 'POST',
    body: { action: 'delete', id, confirm: true },
  })
}

export function toggleQuickPromptPin(id, pinned) {
  return assetsRequest(ENDPOINT, {
    method: 'POST',
    body: {
      action: 'toggle_pin',
      id,
      ...(typeof pinned === 'boolean' ? { pinned } : {}),
    },
  })
}

export function moveQuickPrompt(id, direction) {
  return assetsRequest(ENDPOINT, {
    method: 'POST',
    body: { action: 'move', id, direction },
  })
}

export function setQuickPromptsUi(patch) {
  return assetsRequest(ENDPOINT, {
    method: 'POST',
    body: {
      action: 'set_ui',
      ...(typeof patch?.collapsed === 'boolean' ? { collapsed: patch.collapsed } : {}),
    },
  })
}

export function importQuickPrompts(data, mode = 'merge') {
  const normalizedMode = mode === 'replace' ? 'replace' : 'merge'
  return assetsRequest(ENDPOINT, {
    method: 'POST',
    body: {
      action: 'import',
      mode: normalizedMode,
      ...(normalizedMode === 'replace' ? { confirm: true } : {}),
      data,
    },
  })
}
