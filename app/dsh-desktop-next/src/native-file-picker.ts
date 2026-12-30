import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { BrowserWindow, OpenDialogOptions, OpenDialogReturnValue, WebContents } from 'electron'
import type { NativeFilePickerEntry, NativeFilePickerKind, NativeFilePickerRequest, NativeFilePickerResult } from './native-file-picker-contract.ts'

const REQUEST_KEYS = new Set(['kind', 'multiple', 'extensions', 'prompt'])

type ParsedPickerRequest =
  | { ok: true; kind: NativeFilePickerKind; options: OpenDialogOptions }
  | { ok: false; error: 'picker-invalid-request' | 'picker-unsupported' }

function parseOpenDialogOptions(raw: unknown, platform: NodeJS.Platform): ParsedPickerRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !REQUEST_KEYS.has(key))) {
    return { ok: false, error: 'picker-invalid-request' }
  }
  const { kind, multiple, extensions, prompt } = raw as Partial<Record<keyof NativeFilePickerRequest, unknown>>
  if (kind !== 'file' && kind !== 'directory' && kind !== 'file-or-directory') {
    return { ok: false, error: 'picker-invalid-request' }
  }
  if (multiple !== undefined && typeof multiple !== 'boolean') {
    return { ok: false, error: 'picker-invalid-request' }
  }
  if (prompt !== undefined && (typeof prompt !== 'string' || prompt.length > 200 || prompt.includes('\0'))) {
    return { ok: false, error: 'picker-invalid-request' }
  }
  if (extensions !== undefined && (kind !== 'file' || !Array.isArray(extensions) || extensions.length > 64
    || Array.from(extensions).some(extension => typeof extension !== 'string' || !/^[a-z0-9]{1,12}$/.test(extension)))) {
    return { ok: false, error: 'picker-invalid-request' }
  }
  // Windows and Linux open dialogs cannot combine openFile and openDirectory:
  // Electron silently degrades the dialog to directory-only on those platforms.
  if (kind === 'file-or-directory' && platform !== 'darwin') {
    return { ok: false, error: 'picker-unsupported' }
  }

  const properties: NonNullable<OpenDialogOptions['properties']> = kind === 'file-or-directory'
    ? ['openFile', 'openDirectory']
    : [kind === 'directory' ? 'openDirectory' : 'openFile']
  if (multiple !== false) properties.push('multiSelections')
  const options: OpenDialogOptions = { properties }
  if (prompt) {
    if (platform === 'darwin') options.message = prompt
    else options.title = prompt
  }
  if (extensions?.length) options.filters = [{ name: extensions.join(', '), extensions }]
  return { ok: true, kind, options }
}

async function defaultClassifyPath(targetPath: string): Promise<'file' | 'directory'> {
  try {
    return (await stat(targetPath)).isDirectory() ? 'directory' : 'file'
  } catch {
    return 'file'
  }
}

export interface NativeFilePickerDeps {
  platform?: NodeJS.Platform
  classifyPath?: (targetPath: string) => Promise<'file' | 'directory'>
}

/** Each shell authenticates the sender before supplying its product window and renderer. */
export function createNativeFilePicker(
  showOpenDialog: (owner: BrowserWindow, options: OpenDialogOptions) => Promise<OpenDialogReturnValue>,
  deps: NativeFilePickerDeps = {},
): (
  owner: BrowserWindow,
  renderer: WebContents,
  request: unknown,
) => Promise<NativeFilePickerResult> {
  const pending = new WeakSet<BrowserWindow>()
  const platform = deps.platform ?? process.platform
  const classifyPath = deps.classifyPath ?? defaultClassifyPath

  return async (owner, renderer, request) => {
    const parsed = parseOpenDialogOptions(request, platform)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    if (pending.has(owner)) return { ok: false, error: 'picker-busy' }
    if (owner.isDestroyed() || renderer.isDestroyed() || !owner.isFocused() || !renderer.isFocused()) {
      return { ok: false, error: 'picker-unavailable' }
    }

    const frame = renderer.mainFrame
    let invalidated = false
    const invalidate = () => { invalidated = true }
    const onNavigation = (details: Electron.WebContentsDidStartNavigationEventParams): void => {
      if (details.isMainFrame && !details.isSameDocument) invalidate()
    }
    pending.add(owner)
    renderer.on('did-start-navigation', onNavigation)
    renderer.once('render-process-gone', invalidate)
    try {
      const { canceled, filePaths } = await showOpenDialog(owner, parsed.options)
      if (invalidated || owner.isDestroyed() || renderer.isDestroyed() || renderer.mainFrame !== frame || frame.detached) {
        return { ok: false, error: 'picker-unavailable' }
      }
      if (canceled) {
        return parsed.kind === 'file-or-directory'
          ? { ok: true, path: null, paths: [], entries: [] }
          : { ok: true, path: null, paths: [] }
      }
      const path = filePaths[0]
      if (!path || filePaths.some(selected => !isAbsolute(selected))) return { ok: false, error: 'picker-failed' }
      if (parsed.kind === 'file-or-directory') {
        const entries: NativeFilePickerEntry[] = await Promise.all(
          filePaths.map(async (selected) => ({ path: selected, kind: await classifyPath(selected) })),
        )
        if (invalidated || owner.isDestroyed() || renderer.isDestroyed() || renderer.mainFrame !== frame || frame.detached) {
          return { ok: false, error: 'picker-unavailable' }
        }
        return { ok: true, path, paths: filePaths, entries }
      }
      return { ok: true, path, paths: filePaths }
    } catch {
      return { ok: false, error: 'picker-failed' }
    } finally {
      pending.delete(owner)
      if (!renderer.isDestroyed()) {
        renderer.off('did-start-navigation', onNavigation)
        renderer.off('render-process-gone', invalidate)
      }
    }
  }
}
