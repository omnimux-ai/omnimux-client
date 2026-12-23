import { lstat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { MAX_DESKTOP_SELECTED_FILES } from './native-file-picker-contract.ts'

const SELECTION_LIFETIME_MS = 15 * 60_000

export interface DesktopSelectedFile {
  readonly path: string
  readonly dev: number
  readonly ino: number
}

interface Selection {
  readonly expires: number
  readonly file: Promise<DesktopSelectedFile | null>
}

export function isDesktopSelection(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_DESKTOP_SELECTED_FILES
    && Array.from(value).every(path => typeof path === 'string' && path.length <= 4096 && !path.includes('\0') && isAbsolute(path))
}

/** Files chosen in one Desktop generation. The consumer must check the identity when opening a file. */
export class DesktopSelectedFiles {
  private readonly selections = new Map<string, Selection>()

  async remember(paths: readonly string[]): Promise<void> {
    const now = performance.now()
    for (const [path, selection] of this.selections) {
      if (selection.expires <= now) this.selections.delete(path)
    }
    const pending: Selection[] = []
    for (const path of new Set(paths.map(path => resolve(path)))) {
      const file = lstat(path).then(info => (
        (info.isFile() || info.isDirectory()) && Number.isSafeInteger(info.dev) && Number.isSafeInteger(info.ino)
          ? { path, dev: info.dev, ino: info.ino }
          : null
      ), () => null)
      const selection = { expires: now + SELECTION_LIFETIME_MS, file }
      // Insert before stat settles so an import immediately following a drop can await its identity.
      this.selections.delete(path)
      this.selections.set(path, selection)
      pending.push(selection)
    }
    for (const path of this.selections.keys()) {
      if (this.selections.size <= MAX_DESKTOP_SELECTED_FILES) break
      this.selections.delete(path)
    }
    await Promise.all(pending.map(selection => selection.file))
  }

  async take(paths: readonly string[]): Promise<readonly DesktopSelectedFile[] | null> {
    const keys = paths.map(path => resolve(path))
    if (new Set(keys).size !== keys.length) return null
    const now = performance.now()
    const selections = keys.map(path => this.selections.get(path))
    if (selections.some(selection => !selection || selection.expires <= now)) return null
    const files = await Promise.all(selections.map(selection => selection?.file))
    const acceptedAt = performance.now()
    if (!files.every(file => file !== null && file !== undefined)) return null
    if (selections.some((selection, index) =>
      !selection || selection.expires <= acceptedAt || selection !== this.selections.get(keys[index]!))) return null
    for (const path of keys) this.selections.delete(path)
    return files
  }
}
