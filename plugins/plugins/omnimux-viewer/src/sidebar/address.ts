/**
 * Pure resource-address parser and format classification helpers shared by
 * right-sidebar preview renderers and editor entry points.
 * @module omnimux-viewer/sidebar/address
 */

export interface ParsedSidebarFile {
  readonly sessionId: string
  readonly path: string
  readonly hostId?: string
}

/**
 * Parse a DSH file resource address (`dsh-resource://file/session/<sid>/<path>[?host=<id>]`).
 * Returns `undefined` for non-session or malformed addresses.
 */
export function parseSidebarFileAddress(address: string): ParsedSidebarFile | undefined {
  if (typeof address !== 'string' || !address.startsWith('dsh-resource://file/session/')) {
    return undefined
  }
  const rest = address.slice('dsh-resource://file/session/'.length)
  const queryIdx = rest.indexOf('?')
  const pathPart = queryIdx >= 0 ? rest.slice(0, queryIdx) : rest
  const queryPart = queryIdx >= 0 ? rest.slice(queryIdx + 1) : ''
  const slashIdx = pathPart.indexOf('/')
  if (slashIdx <= 0) return undefined
  let sessionId: string
  let filePath: string
  try {
    sessionId = decodeURIComponent(pathPart.slice(0, slashIdx))
    filePath = decodeURIComponent(pathPart.slice(slashIdx + 1))
  } catch {
    return undefined
  }
  if (!sessionId || !filePath) return undefined
  let hostId: string | undefined
  if (queryPart) {
    const params = new URLSearchParams(queryPart)
    const rawHost = params.get('host')
    if (rawHost !== null && rawHost !== '') hostId = rawHost
  }
  return hostId !== undefined
    ? { sessionId, path: filePath, hostId }
    : { sessionId, path: filePath }
}

export function extensionOfPath(filePath: string): string {
  const clean = filePath.split(/[?#]/, 1)[0] ?? filePath
  const base = clean.split(/[\\/]/).pop() ?? clean
  const lower = base.toLowerCase()
  if (lower.endsWith('.tar.gz')) return 'tar.gz'
  const dot = lower.lastIndexOf('.')
  if (dot <= 0) return ''
  return lower.slice(dot + 1)
}

export function fileNameOfPath(filePath: string): string {
  const clean = filePath.split(/[?#]/, 1)[0] ?? filePath
  return clean.split(/[\\/]/).pop() ?? clean
}

export const SIDEBAR_VIDEO_EXTS = ['mp4', 'mov', 'avi', 'mkv', 'webm', 'flv', 'wmv', 'm4v', 'ogv'] as const
export const SIDEBAR_AUDIO_EXTS = ['mp3', 'wav', 'flac', 'ogg', 'oga', 'm4a', 'aac', 'wma', 'opus'] as const
export const SIDEBAR_EXT_IMAGE_EXTS = ['avif', 'apng', 'heic', 'heif', 'tif', 'tiff', 'psd'] as const
export const SIDEBAR_OPENDOC_EXTS = ['odt', 'ods', 'odp', 'rtf'] as const
export const SIDEBAR_ARCHIVE_EXTS = ['zip', 'jar', 'tar', 'tgz', 'tar.gz', 'gz', 'bz2', 'xz', 'zst', '7z', 'rar'] as const
export const SIDEBAR_SQLITE_EXTS = ['sqlite', 'sqlite3', 'db'] as const
export const SIDEBAR_FONT_EXTS = ['ttf', 'otf', 'woff', 'woff2'] as const

export const SIDEBAR_EDITABLE_EXTS = [
  'txt', 'text', 'log', 'md', 'markdown', 'mdx', 'rst', 'csv', 'tsv',
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'xml', 'svg',
  'html', 'htm', 'css', 'scss', 'sass', 'less',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'graphql', 'gql', 'proto', 'dockerfile', 'makefile',
  'gitignore', 'gitattributes', 'editorconfig', 'diff', 'patch', 'vue', 'svelte', 'astro',
] as const

export const SIDEBAR_SWITCHER_EDITOR_EXTS = [
  'log', 'md', 'markdown', 'mdx', 'rst', 'csv', 'tsv',
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'xml', 'svg',
  'html', 'htm', 'css', 'scss', 'less',
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'mts', 'cts', 'tsx',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'graphql', 'gql', 'proto', 'makefile',
  'diff', 'patch', 'vue', 'svelte',
] as const

const BINARY_EXPLAIN_MAP: Readonly<Record<string, 'executable' | 'diskImage' | 'design' | 'iwork' | 'fontLegacy' | 'archive' | 'database'>> = {
  exe: 'executable',
  dll: 'executable',
  so: 'executable',
  dylib: 'executable',
  bin: 'executable',
  o: 'executable',
  class: 'executable',
  pyc: 'executable',
  wasm: 'executable',
  dmg: 'diskImage',
  iso: 'diskImage',
  img: 'diskImage',
  ai: 'design',
  sketch: 'design',
  pages: 'iwork',
  numbers: 'iwork',
  key: 'iwork',
  eot: 'fontLegacy',
}

export function isEditableTextPath(filePath: string): boolean {
  const ext = extensionOfPath(filePath)
  const name = fileNameOfPath(filePath).toLowerCase()
  if (ext === '') {
    if (['dockerfile', 'makefile', 'readme', 'license', 'changelog', 'notice', 'authors', 'procfile'].includes(name)) {
      return true
    }
    if (name.startsWith('.') && name.length > 1) {
      return (SIDEBAR_EDITABLE_EXTS as readonly string[]).includes(name.slice(1))
    }
    return false
  }
  return (SIDEBAR_EDITABLE_EXTS as readonly string[]).includes(ext)
}

export function isCsvOrTsvPath(filePath: string): 'csv' | 'tsv' | null {
  const ext = extensionOfPath(filePath)
  if (ext === 'csv') return 'csv'
  if (ext === 'tsv') return 'tsv'
  return null
}

export function isMarkdownPath(filePath: string): boolean {
  const ext = extensionOfPath(filePath)
  return ext === 'md' || ext === 'markdown' || ext === 'mdx'
}

export function isJsonPath(filePath: string): boolean {
  return extensionOfPath(filePath) === 'json'
}

export function binaryCategoryOf(filePath: string): string | undefined {
  const ext = extensionOfPath(filePath)
  return BINARY_EXPLAIN_MAP[ext]
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
