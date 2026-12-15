/**
 * Trusted input routing, modifier state ownership, and CDP/clipboard/upload
 * execution for background browser tools.
 *
 * @module
 */

import type { ToolErrorCode } from 'omnimux-browser/src/protocol.ts'
import type { TabFrame } from './frames.ts'
import type { ClipboardWriteOutcome } from '../shared/clipboard.ts'
import type { InputSetupRequest, InputSetupResult } from '../shared/input-setup.ts'
import { writeClipboard } from './clipboard-write.ts'
import { resolveDebuggerFrame } from './debugger-frame.ts'
import {
  dispatchKey,
  InputError,
  insertTextAtCaret,
  sendPasteShortcut,
  setInputFiles,
  typeAsKeystrokes,
  withFocusEmulation,
} from './input-actions.ts'
import { InputStateStore } from './input-state.ts'
import { isModifierName, type ModifierName } from './keys.ts'
import {
  answerPageContent,
  isToolAnswer,
  wrapActionDelta,
  type ContentBudget,
  type InputRuntime,
  type ToolAnswer,
  type ToolCall,
} from './tool-protocol.ts'

const inputStates = new InputStateStore()

/** Forget held modifiers for a tab that navigated, detached, or closed. */
export function resetInputState(tabId: number): void {
  inputStates.reset(tabId)
}

/** Forget held modifiers across all tabs (e.g. bridge disconnect). */
export function clearAllInputStates(): void {
  inputStates.clear()
}

class InputSetupError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'InputSetupError'
  }
}

interface InputSetupEnvelope {
  ok?: boolean
  result?: InputSetupResult
  error?: { code?: string; message?: string }
}

async function sendInputSetup(tabId: number, frame: TabFrame, request: InputSetupRequest): Promise<InputSetupResult> {
  const response = await chrome.tabs.sendMessage(
    tabId,
    { type: 'DSH_INPUT_SETUP', request },
    frame.documentId === undefined ? { frameId: frame.frameId } : { documentId: frame.documentId },
  ) as InputSetupEnvelope | undefined
  if (typeof response !== 'object' || response === null || response.ok !== true || response.result === undefined) {
    const code = response?.error?.code
    const stable: ToolErrorCode = code === 'bad-args' || code === 'input-unavailable' || code === 'action-failed'
      ? code
      : 'action-failed'
    throw new InputSetupError(stable, response?.error?.message ?? 'The page did not answer the input setup request.')
  }
  return response.result
}

function requestedModifiers(args: Record<string, unknown>): ModifierName[] {
  if (args.modifiers === undefined) return []
  if (!Array.isArray(args.modifiers)) {
    throw new InputError('bad-args', 'modifiers must be a list of Alt, Control, Meta, or Shift.')
  }
  const modifiers: ModifierName[] = []
  for (const value of args.modifiers) {
    if (typeof value !== 'string' || !isModifierName(value)) {
      throw new InputError('bad-args', 'modifiers must be a list of Alt, Control, Meta, or Shift.')
    }
    modifiers.push(value)
  }
  return modifiers
}

function describeClipboardWrite(outcome: ClipboardWriteOutcome): string {
  if (!outcome.rich) return `Wrote ${outcome.plainText.length} character(s) to the system clipboard.`
  if (outcome.plainDerived) {
    return `Wrote rich HTML to the system clipboard; the plain-text flavor is derived from the HTML (${outcome.plainText.length} characters).`
  }
  return `Wrote rich HTML and ${outcome.plainText.length} plain-text character(s) to the system clipboard.`
}

function describeTarget(args: Record<string, unknown>): string {
  if (args.index !== undefined) return `element [${String(args.index)}]`
  if (typeof args.selector === 'string') return `element (${args.selector})`
  return 'the focused element'
}

async function settleAfterInput(
  tabId: number,
  frame: TabFrame,
  status: string,
  budget: ContentBudget,
  includePageDelta: boolean,
): Promise<ToolAnswer> {
  try {
    const response = await chrome.tabs.sendMessage(
      tabId,
      { type: 'DSH_ACTION', action: 'browser_wait', args: {}, budget, includePageDelta },
      frame.documentId === undefined ? { frameId: frame.frameId } : { documentId: frame.documentId },
    )
    if (isToolAnswer(response)) {
      const pageContent = answerPageContent(response)
      if (includePageDelta && pageContent !== undefined) {
        return { ok: true, result: { text: wrapActionDelta(`${status} (trusted)`, pageContent, frame, budget.maxChars) } }
      }
    }
  } catch {
    // Page may have started navigating after trusted input succeeded.
  }
  return { ok: true, result: { text: `${status} (trusted)` } }
}

export function inputRoute(call: ToolCall): 'content' | 'trusted' | 'required' | 'host' {
  switch (call.name) {
    case 'browser_press':
      if (call.args.trusted === true) return 'required'
      if (call.args.trusted === false) return 'content'
      if (Array.isArray(call.args.modifiers) || call.args.action !== undefined) return 'trusted'
      return 'content'
    case 'browser_type':
      if (call.args.trusted === true) return 'required'
      if (call.args.trusted === false) return 'content'
      if (call.args.mode === 'insert' || call.args.mode === 'keystrokes') return 'trusted'
      return 'content'
    case 'browser_clipboard':
      if (call.args.action === 'write') return 'host'
      return call.args.method === 'system' ? 'required' : 'content'
    case 'browser_upload':
      return 'required'
    default:
      return 'content'
  }
}

function trustedFailure(error: unknown): ToolAnswer | undefined {
  if (error instanceof InputError) return { ok: false, error: { code: error.code, message: error.message } }
  if (error instanceof InputSetupError) return { ok: false, error: { code: error.code, message: error.message } }
  return undefined
}

export function inputUnavailable(message: string): ToolAnswer {
  return { ok: false, error: { code: 'input-unavailable', message } }
}

function usableInput(runtime: InputRuntime | undefined): runtime is InputRuntime {
  return runtime !== undefined && runtime.supported
}

function requireInput(runtime: InputRuntime | undefined): InputRuntime {
  if (!usableInput(runtime)) {
    throw new InputError(
      'input-unavailable',
      'This browser has no trusted input channel (it needs the Chrome debugger). Target elements by index or selector instead.',
    )
  }
  return runtime
}

async function prepareInputTarget(
  tabId: number,
  frame: TabFrame,
  args: Record<string, unknown>,
  select: 'none' | 'contents' | 'end',
): Promise<void> {
  if (args.index === undefined && typeof args.selector !== 'string') return
  await sendInputSetup(tabId, frame, {
    op: 'prepare',
    ...(args.index === undefined ? {} : { index: args.index as number }),
    ...(typeof args.selector === 'string' ? { selector: args.selector } : {}),
    select,
  })
}

function requestedPaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new InputError('bad-args', 'paths must be a non-empty list of local file paths.')
  }
  const paths: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new InputError('bad-args', 'paths must be a non-empty list of local file paths.')
    }
    paths.push(entry)
  }
  return paths
}

async function trustedPress(
  tabId: number,
  frame: TabFrame,
  call: ToolCall,
  budget: ContentBudget,
  runtime: InputRuntime | undefined,
  includePageDelta: boolean,
): Promise<ToolAnswer | undefined> {
  const args = call.args
  const key = typeof args.key === 'string' && args.key !== '' ? args.key : ''
  if (key === '') throw new InputError('bad-args', 'key must not be empty.')
  if (args.action !== undefined && args.action !== 'press' && args.action !== 'down' && args.action !== 'up') {
    throw new InputError('bad-args', 'action must be press, down, or up.')
  }
  const action = args.action === 'down' || args.action === 'up' ? args.action : 'press'
  const modifiers = requestedModifiers(args)
  const repeat = args.repeat === undefined ? 1 : args.repeat
  if (typeof repeat !== 'number' || !Number.isInteger(repeat) || repeat < 1 || repeat > 100) {
    throw new InputError('bad-args', 'repeat must be an integer between 1 and 100.')
  }
  const input = requireInput(runtime)
  await prepareInputTarget(tabId, frame, args, 'none')
  await input.run(tabId, async (client) => {
    await withFocusEmulation(client, async () => {
      await dispatchKey(client, inputStates.get(tabId), { key, action, modifiers, repeat })
    })
  })
  const chord = modifiers.length === 0 ? key : `${modifiers.join('+')}+${key}`
  return settleAfterInput(tabId, frame, `sent key "${chord}"${repeat > 1 ? ` x${repeat}` : ''}`, budget, includePageDelta)
}

async function trustedType(
  tabId: number,
  frame: TabFrame,
  call: ToolCall,
  budget: ContentBudget,
  runtime: InputRuntime | undefined,
  includePageDelta: boolean,
): Promise<ToolAnswer | undefined> {
  const args = call.args
  const text = typeof args.text === 'string' ? args.text : ''
  if (text === '') throw new InputError('bad-args', 'text must not be empty.')
  const mode = args.mode === 'keystrokes' ? 'keystrokes' : 'insert'
  const input = requireInput(runtime)
  const selection = args.replace === true ? 'contents' : args.mode === 'insert' || args.mode === 'keystrokes' ? 'none' : 'end'
  await prepareInputTarget(tabId, frame, args, selection)
  await input.run(tabId, async (client) => {
    await withFocusEmulation(client, async () => {
      if (mode === 'keystrokes') await typeAsKeystrokes(client, inputStates.get(tabId), text)
      else await insertTextAtCaret(client, text)
    })
  })
  return settleAfterInput(
    tabId,
    frame,
    `entered ${text.length} characters into ${describeTarget(args)} (${mode})`,
    budget,
    includePageDelta,
  )
}

async function trustedClipboard(
  tabId: number,
  frame: TabFrame,
  call: ToolCall,
  budget: ContentBudget,
  runtime: InputRuntime | undefined,
  includePageDelta: boolean,
): Promise<ToolAnswer | undefined> {
  const args = call.args
  const text = typeof args.text === 'string' ? args.text : ''
  const html = typeof args.html === 'string' && args.html !== '' ? args.html : undefined
  if (args.action === 'write') {
    if (text === '' && html === undefined) throw new InputError('bad-args', 'text or html is required for a clipboard write.')
    const outcome = await writeClipboard({ text, ...(html === undefined ? {} : { html }) })
    return { ok: true, result: { text: describeClipboardWrite(outcome) } }
  }
  const input = requireInput(runtime)
  if (text !== '' || html !== undefined) {
    await writeClipboard({ text, ...(html === undefined ? {} : { html }) })
  }
  await prepareInputTarget(tabId, frame, args, 'none')
  await input.run(tabId, async (client) => {
    await withFocusEmulation(client, async () => {
      await sendPasteShortcut(client, inputStates.get(tabId), typeof navigator === 'undefined' ? '' : navigator.userAgent)
    })
  })
  return settleAfterInput(tabId, frame, `pasted the system clipboard into ${describeTarget(args)}`, budget, includePageDelta)
}

async function trustedUpload(
  tabId: number,
  frame: TabFrame,
  call: ToolCall,
  runtime: InputRuntime | undefined,
): Promise<ToolAnswer | undefined> {
  const args = call.args
  if (args.index === undefined && typeof args.selector !== 'string') {
    throw new InputError('bad-args', 'browser_upload needs index or selector for the file input.')
  }
  const paths = requestedPaths(args.paths)
  const input = requireInput(runtime)
  const token = crypto.randomUUID()
  const mark = await sendInputSetup(tabId, frame, {
    op: 'upload-mark',
    token,
    ...(args.index === undefined ? {} : { index: args.index as number }),
    ...(typeof args.selector === 'string' ? { selector: args.selector } : {}),
  })
  if (mark.op !== 'upload-mark') {
    throw new InputSetupError('action-failed', 'The page returned an unexpected upload result.')
  }
  try {
    await input.run(tabId, async (client) => {
      if (frame.frameId === 0) {
        await setInputFiles(client, mark.selector, paths)
        return
      }
      const target = await resolveDebuggerFrame(client, tabId, frame)
      await setInputFiles(target.client, mark.selector, paths, target.uniqueId)
    })
  } finally {
    void sendInputSetup(tabId, frame, { op: 'upload-clear', token }).catch(() => undefined)
  }
  return {
    ok: true,
    result: { text: `Attached ${paths.length} file(s) to ${describeTarget(args)}.` },
  }
}

export async function dispatchTrustedInput(
  tabId: number,
  frame: TabFrame,
  call: ToolCall,
  budget: ContentBudget,
  runtime: InputRuntime | undefined,
  includePageDelta: boolean,
): Promise<ToolAnswer | undefined> {
  const route = inputRoute(call)
  if (route === 'content') return undefined
  if (route === 'trusted' && !usableInput(runtime)) return undefined
  try {
    switch (call.name) {
      case 'browser_clipboard':
        return await trustedClipboard(tabId, frame, call, budget, runtime, includePageDelta)
      case 'browser_upload':
        return await trustedUpload(tabId, frame, call, runtime)
      case 'browser_press':
        return await trustedPress(tabId, frame, call, budget, runtime, includePageDelta)
      case 'browser_type':
        return await trustedType(tabId, frame, call, budget, runtime, includePageDelta)
      default:
        return undefined
    }
  } catch (error: unknown) {
    const mapped = trustedFailure(error)
    if (mapped !== undefined) return mapped
    throw error
  }
}
