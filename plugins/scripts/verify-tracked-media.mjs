#!/usr/bin/env node
/**
 * Tracked binary & media zero-net-increase gate.
 *
 * Blocks newly added or modified binary/media files in PR diffs or staged index
 * outside explicit offline runtime/packaging allowlists with size caps.
 *
 * Usage:
 *   node scripts/verify-tracked-media.mjs --diff --base <ref> --head <ref> [--root <dir>]
 *   node scripts/verify-tracked-media.mjs --staged [--root <dir>]
 */

import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { dirname, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MEDIA_EXTENSIONS_RE = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|icns|mp4|mov|webm|mkv|mp3|wav|ogg|glb|gltf|pdf|ttf|otf|woff2?)$/i

const KB = 1024
const MB = 1024 * KB

const FORBIDDEN_MEDIA_DIR_RULES = [
  { pattern: /^(?:plugins\/)?docs\/evidence\//, reason: 'PR 验收截图不得进 Git（请传 PR 评论附件或存本地 .workbuddy/evidence/）' },
  { pattern: /^ui-demo\//, reason: '演示截图不得进 Git（请存本地或传 PR 评论附件）' },
  { pattern: /^plugins\/plugins\/omnimux-market\/catalog\/covers\//, reason: '市场封面图须上传官方 R2 CDN，不得入 Git' },
  { pattern: /^plugins\/plugins\/omnimux-browser\/extension\/dist\//, reason: '扩展 dist 构建产物不得重复进 Git' },
]

const RUNTIME_ALLOWLIST_RULES = [
  {
    pattern: /^app\/vendor\/.*\.tgz$/i,
    maxBytes: Infinity,
    label: 'vendored runtime tarball',
  },
  {
    pattern: /^app\/dsh-desktop-next\/build\/.*\.(?:png|icns|ico)$/i,
    maxBytes: 2 * MB,
    label: 'desktop packaging icon',
  },
  {
    pattern: /^app\/dsh-desktop-next\/(?:assets|src)\/.*\.(?:png|jpe?g|webp|ico|icns|woff2?|ttf|otf)$/i,
    maxBytes: 512 * KB,
    label: 'desktop UI asset/font',
  },
  {
    pattern: /^plugins\/plugins\/[^/]+\/(?:assets|src\/.*\/assets|extension\/(?:icons|images|assets))\/.*\.(?:png|jpe?g|webp|ico|woff2?|ttf|otf)$/i,
    exclude: /^plugins\/plugins\/omnimux-viewer\/assets\/screenshot-|^plugins\/plugins\/omnimux-market\/catalog\/covers\//,
    maxBytes: 256 * KB,
    label: 'plugin offline UI asset/font',
  },
  {
    pattern: /^(?:plugins\/tests\/fixtures|plugins\/plugins\/[^/]+\/(?:tests|test-support|extension\/tests)|app\/[^/]+\/tests\/fixtures)\//,
    maxBytes: 256 * KB,
    label: 'test fixture',
  },
]

function cleanGitEnv() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key]
  }
  return env
}

function normalizePath(raw) {
  return String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '')
}

function formatSize(bytes) {
  if (bytes >= MB) return `${(bytes / MB).toFixed(2)} MiB`
  if (bytes >= KB) return `${(bytes / KB).toFixed(1)} KiB`
  return `${bytes} B`
}

/**
 * Parse `git diff --numstat -z` output, including rename/copy two-path NUL records.
 * @param {string} raw
 * @returns {Array<{ path: string, isBinary: boolean }>}
 */
export function parseNumstatZ(raw) {
  const tokens = String(raw ?? '').split('\0')
  const entries = []
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]
    if (!token) continue
    const firstTab = token.indexOf('\t')
    const secondTab = firstTab === -1 ? -1 : token.indexOf('\t', firstTab + 1)
    if (firstTab === -1 || secondTab === -1) continue
    const added = token.slice(0, firstTab)
    const deleted = token.slice(firstTab + 1, secondTab)
    let filePath = token.slice(secondTab + 1)
    if (filePath === '') {
      // Rename/copy entry in -z mode: `added\tdeleted\t\0oldPath\0newPath\0`
      const _oldPath = tokens[i + 1]
      const newPath = tokens[i + 2]
      i += 2
      if (newPath) filePath = newPath
    }
    const norm = normalizePath(filePath)
    if (!norm) continue
    entries.push({
      path: norm,
      isBinary: added === '-' && deleted === '-',
    })
  }
  return entries
}

/**
 * Classify a changed file in diff/staged index against media & binary rules.
 * @param {string} relPath
 * @param {number} sizeBytes
 * @param {boolean} isBinary
 * @returns {{ allowed: boolean, reason?: string }}
 */
export function classifyMediaPath(relPath, sizeBytes, isBinary) {
  const rel = normalizePath(relPath)
  const isMediaExt = MEDIA_EXTENSIONS_RE.test(rel)
  if (!isBinary && !isMediaExt) {
    return { allowed: true }
  }

  for (const rule of FORBIDDEN_MEDIA_DIR_RULES) {
    if (rule.pattern.test(rel)) {
      return { allowed: false, reason: `${rel} (${formatSize(sizeBytes)}): ${rule.reason}` }
    }
  }

  for (const rule of RUNTIME_ALLOWLIST_RULES) {
    if (!rule.pattern.test(rel)) continue
    if (rule.exclude && rule.exclude.test(rel)) continue
    if (sizeBytes <= rule.maxBytes) {
      return { allowed: true }
    }
    return {
      allowed: false,
      reason: `${rel} (${formatSize(sizeBytes)}): 超出白名单「${rule.label}」上限 (${formatSize(rule.maxBytes)})；展示图请传 R2 CDN，必需例外请登记说明`,
    }
  }

  return {
    allowed: false,
    reason:
      `${rel} (${formatSize(sizeBytes)}): 禁止新增/改动非白名单二进制或媒体入 Git。`
      + 'PR 验收截图请传 PR 评论附件或存本地 .workbuddy/evidence/；展示图/动图请用 `node app/scripts/upload-market-assets.mjs --immutable` 传官方 R2 并引用 HTTPS 地址；确属离线运行必需例外请在提交说明写明原因并补充白名单',
  }
}

function runGit(root, args) {
  const res = spawnSync('git', ['-C', root, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    env: cleanGitEnv(),
    maxBuffer: 32 * 1024 * 1024,
  })
  if (res.error || res.status !== 0) {
    const detail = String(res.stderr || res.stdout || res.error?.message || 'git command failed').trim()
    throw new Error(`git ${args[0]} failed: ${detail}`)
  }
  return res.stdout ?? ''
}

function getObjectSize(root, spec, fallbackRelPath) {
  const res = spawnSync('git', ['-C', root, 'cat-file', '-s', spec], {
    encoding: 'utf8',
    env: cleanGitEnv(),
  })
  if (res.status === 0) {
    const parsed = Number.parseInt(String(res.stdout ?? '').trim(), 10)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  const disk = resolve(root, fallbackRelPath)
  if (existsSync(disk)) {
    return statSync(disk).size
  }
  return 0
}

function resolveComparisonBase(root, base, head) {
  const res = spawnSync('git', ['-C', root, 'merge-base', base, head], {
    encoding: 'utf8',
    env: cleanGitEnv(),
  })
  if (res.status === 0) {
    const sha = String(res.stdout ?? '').trim().split('\n').filter(Boolean)[0]
    if (sha) return sha
  }
  return base
}

/**
 * Audit changed binary/media files in either staged index (`mode: 'staged'`) or
 * commit range (`mode: 'diff'`, using merge-base between `base` and `head`).
 * @param {{ root: string, mode: 'diff' | 'staged', base?: string, head?: string }} options
 * @returns {{ ok: boolean, checked: number, violations: string[] }}
 */
export function verifyTrackedMedia({ root, mode, base = 'origin/main', head = 'HEAD' }) {
  const repoRoot = resolve(root)
  const comparisonBase = mode === 'diff' ? resolveComparisonBase(repoRoot, base, head) : base
  const diffArgs = mode === 'staged'
    ? ['diff', '--cached', '--numstat', '-z', '--diff-filter=ACMR']
    : ['diff', '--numstat', '-z', '--diff-filter=ACMR', `${comparisonBase}..${head}`]

  const entries = parseNumstatZ(runGit(repoRoot, diffArgs))
  const violations = []
  let checked = 0

  for (const entry of entries) {
    if (!entry.isBinary && !MEDIA_EXTENSIONS_RE.test(entry.path)) continue
    checked += 1
    const objectSpec = mode === 'staged' ? `:${entry.path}` : `${head}:${entry.path}`
    const sizeBytes = getObjectSize(repoRoot, objectSpec, entry.path)
    const verdict = classifyMediaPath(entry.path, sizeBytes, entry.isBinary)
    if (!verdict.allowed) {
      violations.push(verdict.reason)
    }
  }

  return {
    ok: violations.length === 0,
    checked,
    violations,
  }
}

export function parseArgs(argv) {
  let mode = null
  let base = 'origin/main'
  let head = 'HEAD'
  let root = null
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--diff') {
      mode = 'diff'
      continue
    }
    if (arg === '--staged') {
      mode = 'staged'
      continue
    }
    if (arg === '--base') {
      base = argv[i + 1]
      if (!base) throw new Error('--base 缺少参数')
      i += 1
      continue
    }
    if (arg === '--head') {
      head = argv[i + 1]
      if (!head) throw new Error('--head 缺少参数')
      i += 1
      continue
    }
    if (arg === '--root') {
      root = argv[i + 1]
      if (!root) throw new Error('--root 缺少参数')
      i += 1
      continue
    }
    throw new Error(`未知参数：${arg}`)
  }
  if (!mode) {
    throw new Error('请指定 --diff 或 --staged 模式')
  }
  return { mode, base, head, root }
}

export function main(argv = process.argv.slice(2)) {
  let parsed
  try {
    parsed = parseArgs(argv)
  } catch (error) {
    console.error(`verify-tracked-media: ${error.message}`)
    return 2
  }

  let root = parsed.root
  if (!root) {
    const fallbackRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
    try {
      root = runGit(fallbackRoot, ['rev-parse', '--show-toplevel']).trim() || fallbackRoot
    } catch {
      root = fallbackRoot
    }
  }

  const result = verifyTrackedMedia({
    root,
    mode: parsed.mode,
    base: parsed.base,
    head: parsed.head,
  })
  if (!result.ok) {
    console.error(`verify-tracked-media: 检测到 ${result.violations.length} 项不允许入 Git 的二进制/媒体改动：`)
    for (const msg of result.violations) {
      console.error(`  - ${msg}`)
    }
    return 1
  }
  console.log(`verify-tracked-media: OK（已检 ${result.checked} 个二进制/媒体变更，无违规新增）`)
  return 0
}

const isMain = process.argv[1] && posix.basename(fileURLToPath(import.meta.url)) === posix.basename(resolve(process.argv[1])) && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  process.exitCode = main()
}
