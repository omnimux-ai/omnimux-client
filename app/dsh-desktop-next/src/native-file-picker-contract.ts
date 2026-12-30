/** Versioned file and folder selection on the OmniMux application's own window. */
export const DESKTOP_FILE_PICKER_CHANNEL = 'dsh-desktop:native-file-picker'
export const DESKTOP_FILE_DROP_CHANNEL = 'dsh-desktop:native-file-drop'
export const MAX_DESKTOP_SELECTED_FILES = 256

export type NativeFilePickerKind = 'file' | 'directory' | 'file-or-directory'

export interface NativeFilePickerEntry {
  path: string
  kind: 'file' | 'directory'
}

export interface NativeFilePickerRequest {
  kind: NativeFilePickerKind
  multiple?: boolean
  extensions?: string[]
  prompt?: string
}

export type NativeFilePickerResult =
  | { ok: true; path: string | null; paths: string[]; entries?: NativeFilePickerEntry[] }
  | {
    ok: false
    error:
      | 'picker-gesture-required'
      | 'picker-invalid-request'
      | 'picker-unsupported'
      | 'picker-busy'
      | 'picker-unavailable'
      | 'picker-failed'
  }

export interface NativeFilePickerBridge {
  version: 1
  open(request: NativeFilePickerRequest): Promise<NativeFilePickerResult>
}

/** Keep the user-activation check in the context-isolated preload world. */
export function createNativeFilePickerBridge(
  invoke: (channel: string, request: NativeFilePickerRequest) => Promise<NativeFilePickerResult>,
): NativeFilePickerBridge {
  return {
    version: 1,
    open(request) {
      if (!navigator.userActivation?.isActive) {
        return Promise.resolve({ ok: false, error: 'picker-gesture-required' })
      }
      return invoke(DESKTOP_FILE_PICKER_CHANNEL, request)
        .catch(() => ({ ok: false, error: 'picker-unavailable' }))
    },
  }
}
