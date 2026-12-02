import type { CdpClient } from './debugger-session.ts'
import { resolveFrameNode } from './debugger-frame.ts'
import {
  MODIFIER_BITS,
  modifierMask,
  strokeForKey,
  strokeInsertsText,
  type ModifierName,
  type KeyStroke,
} from './keys.ts'
import type { InputState } from './input-state.ts'

export type InputErrorCode = 'input-unavailable' | 'bad-args' | 'action-failed'

export class InputError extends Error {
  constructor(
    readonly code: InputErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'InputError'
  }
}

const INSERT_TEXT_CHUNK = 8_192

export interface KeyRequest {
  key: string
  action?: 'press' | 'down' | 'up'
  modifiers?: ModifierName[]
  repeat?: number
  text?: string
}

const MAC_EDITING_COMMANDS: Readonly<Record<string, string>> = {
  a: 'selectAll',
  c: 'copy',
  v: 'paste',
  x: 'cut',
  z: 'undo',
}

export function editingCommandFor(key: string, modifiers: readonly ModifierName[], agent: string): string | undefined {
  if (!/mac|iphone|ipad|ipod/i.test(agent)) return undefined
  if (!modifiers.includes('Meta')) return undefined
  const lower = key.toLowerCase()
  if (lower === 'z' && modifiers.includes('Shift')) return 'redo'
  return MAC_EDITING_COMMANDS[lower]
}

function defaultAgent(): string {
  return typeof navigator === 'undefined' ? '' : navigator.userAgent
}

function requireStroke(key: string): KeyStroke {
  const stroke = strokeForKey(key)
  if (stroke === undefined) {
    throw new InputError('bad-args', `Unsupported key "${key}".`)
  }
  return stroke
}

function combinedMask(state: InputState, modifiers: readonly ModifierName[] | undefined): number {
  return state.modifiersMask() | modifierMask(modifiers ?? [])
}

const MODIFIER_KEYS = new Set<ModifierName>(['Alt', 'Control', 'Meta', 'Shift'])

export async function dispatchKey(
  client: CdpClient,
  state: InputState,
  request: KeyRequest,
  agent: string = defaultAgent(),
): Promise<void> {
  const stroke = requireStroke(request.key)
  const action = request.action ?? 'press'
  const repeat = request.repeat ?? 1
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 100) {
    throw new InputError('bad-args', 'repeat must be an integer between 1 and 100.')
  }
  const modifiers = request.modifiers ?? []
  const mask = combinedMask(state, modifiers)
  if (MODIFIER_KEYS.has(stroke.key as ModifierName)) {
    state.setModifier(stroke.key as ModifierName, action !== 'up')
  }
  const overridden = (mask & (MODIFIER_BITS.Control | MODIFIER_BITS.Meta | MODIFIER_BITS.Alt)) === 0
    ? request.text
    : undefined
  const text = overridden ?? (strokeInsertsText(stroke, mask) ? stroke.text : undefined)
  const command = action === 'up' ? undefined : editingCommandFor(stroke.key, modifiers, agent)
  for (let count = 0; count < repeat; count += 1) {
    if (action !== 'up') {
      await client.send('Input.dispatchKeyEvent', {
        type: text === undefined ? 'rawKeyDown' : 'keyDown',
        key: stroke.key,
        code: stroke.code,
        windowsVirtualKeyCode: stroke.windowsVirtualKeyCode,
        modifiers: mask,
        ...(text === undefined ? {} : { text }),
        ...(command === undefined ? {} : { commands: [command] }),
        ...(count > 0 ? { autoRepeat: true } : {}),
      })
    }
    if (action !== 'down') {
      await client.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: stroke.key,
        code: stroke.code,
        windowsVirtualKeyCode: stroke.windowsVirtualKeyCode,
        modifiers: mask,
      })
    }
  }
}

export async function typeAsKeystrokes(client: CdpClient, state: InputState, text: string): Promise<void> {
  for (const character of text) {
    const upper = character.length === 1 && character !== character.toLowerCase() && /^[A-Z]$/.test(character)
    const stroke = strokeForKey(character)
    if (stroke === undefined || stroke.text === undefined) {
      await insertTextAtCaret(client, character)
      continue
    }
    if (upper) {
      await dispatchKey(client, state, { key: character.toLowerCase(), modifiers: ['Shift'], text: character })
      continue
    }
    await dispatchKey(client, state, { key: character })
  }
}

export async function insertTextAtCaret(client: CdpClient, text: string): Promise<void> {
  for (let offset = 0; offset < text.length; offset += INSERT_TEXT_CHUNK) {
    await client.send('Input.insertText', { text: text.slice(offset, offset + INSERT_TEXT_CHUNK) })
  }
}

export function pasteShortcutModifier(agent: string): ModifierName {
  return /mac|iphone|ipad|ipod/i.test(agent) ? 'Meta' : 'Control'
}

export async function sendPasteShortcut(client: CdpClient, state: InputState, agent: string): Promise<void> {
  const modifier = pasteShortcutModifier(agent)
  await dispatchKey(client, state, { key: 'v', modifiers: [modifier], repeat: 1 })
}

export async function withFocusEmulation<T>(client: CdpClient, run: () => Promise<T>): Promise<T> {
  await client.send('Emulation.setFocusEmulationEnabled', { enabled: true })
  try {
    return await run()
  } finally {
    await client.send('Emulation.setFocusEmulationEnabled', { enabled: false })
  }
}

export async function setInputFiles(
  client: CdpClient,
  selector: string,
  paths: readonly string[],
  uniqueContextId?: string,
): Promise<void> {
  if (paths.length === 0) throw new InputError('bad-args', 'paths must contain at least one local file path.')
  if (uniqueContextId !== undefined) {
    const nodeId = await resolveFrameNode(client, selector, uniqueContextId)
    await client.send('DOM.setFileInputFiles', { files: [...paths], nodeId })
    return
  }
  const document = await client.send('DOM.getDocument', { depth: -1, pierce: true }) as { root?: { nodeId?: number } }
  const rootNodeId = document.root?.nodeId
  if (rootNodeId === undefined) throw new InputError('action-failed', 'The page document could not be resolved.')
  const found = await client.send('DOM.querySelector', { nodeId: rootNodeId, selector }) as { nodeId?: number }
  if (found.nodeId === undefined || found.nodeId === 0) {
    throw new InputError('action-failed', `No file input matched ${selector}.`)
  }
  await client.send('DOM.setFileInputFiles', { files: [...paths], nodeId: found.nodeId })
}
