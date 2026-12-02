import type { InputSetupRequest, InputSetupResult } from '../shared/input-setup.ts'
import { ActionError, resolveActionTarget } from './actions.ts'
import type { ElementIds } from './ids.ts'

const UPLOAD_ATTRIBUTE = 'data-dsh-upload'

function prepare(
  args: { index?: number; selector?: string; select?: 'none' | 'contents' | 'end' },
  ids: ElementIds,
): { focused: boolean; selected: boolean } {
  const focusedOnly = args.index === undefined && args.selector === undefined
  const element = focusedOnly ? document.activeElement : resolveActionTarget(args, ids)
  if (!(element instanceof Element)) {
    throw new ActionError('action-failed', 'No element has focus; click the target first or pass index or selector.')
  }
  if (element instanceof HTMLElement) element.focus()
  let selected = false
  const selectAll = args.select === 'contents'
  const selectEnd = args.select === 'end'
  if (selectAll || selectEnd) {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      if (selectAll) {
        element.select()
        selected = element.selectionStart === 0 && element.selectionEnd === element.value.length
      } else {
        const end = element.value.length
        element.setSelectionRange(end, end)
      }
    } else if (element instanceof HTMLElement && element.isContentEditable) {
      const host = element.closest('[contenteditable]')
      const target = host instanceof HTMLElement ? host : element
      const selection = target.ownerDocument.getSelection()
      if (selection !== null) {
        const range = target.ownerDocument.createRange()
        range.selectNodeContents(target)
        if (selectEnd) range.collapse(false)
        selection.removeAllRanges()
        selection.addRange(range)
        selected = selectAll
      }
    }
  }
  const active = document.activeElement
  return {
    focused: active === element || (active !== null && (element.contains(active) || active.contains(element))),
    selected,
  }
}

function markUpload(args: { token: string; index?: number; selector?: string }, ids: ElementIds): string {
  const element = resolveActionTarget(args, ids)
  if (!(element instanceof HTMLInputElement) || element.type !== 'file') {
    throw new ActionError('action-failed', 'browser_upload needs an input element with type="file".')
  }
  const token = args.token.replace(/[^a-zA-Z0-9-]/g, '')
  if (token === '') throw new ActionError('bad-args', 'upload token must not be empty.')
  element.setAttribute(UPLOAD_ATTRIBUTE, token)
  return `input[${UPLOAD_ATTRIBUTE}="${token}"]`
}

function clearUpload(token: string): boolean {
  const safe = token.replace(/"/g, '\\"')
  const element = document.querySelector(`input[${UPLOAD_ATTRIBUTE}="${safe}"]`)
  if (element === null) return false
  element.removeAttribute(UPLOAD_ATTRIBUTE)
  return true
}

export function handleInputSetup(request: InputSetupRequest, ids: ElementIds): InputSetupResult {
  switch (request.op) {
    case 'prepare':
      return { op: 'prepare', ...prepare(request, ids) }
    case 'upload-mark':
      return { op: 'upload-mark', selector: markUpload(request, ids) }
    case 'upload-clear':
      return { op: 'upload-clear', cleared: clearUpload(request.token) }
    default: {
      const unknown = request as { op?: unknown }
      throw new ActionError('bad-args', `Unknown input setup operation: ${String(unknown.op)}.`)
    }
  }
}
