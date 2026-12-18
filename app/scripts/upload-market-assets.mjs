#!/usr/bin/env node
/**
 * Upload static/market assets to the Cloudflare R2 distribution bucket (omnimux-dist).
 *
 * Default mode (backward compatible with `r2-publish.yml` and `omnimux-market` CDN
 * rewriting): uploads under `market/<relPath>`.
 *
 * Immutable CDN mode (`--immutable`): content-hashes filenames with SHA-256[:12],
 * skips overwriting already-published matching objects, sets `Cache-Control: immutable`,
 * verifies public HTTPS URL readability & Content-Length (`--verify`), and optionally
 * writes a manifest (`--write-manifest`) or rewrites local refs (`--rewrite`).
 *
 * Usage:
 *   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/upload-market-assets.mjs --dir <dir>
 *   CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/upload-market-assets.mjs --dir <dir> --prefix media --immutable --write-manifest out.json --rewrite README.md
 */

import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const BUCKET = 'omnimux-dist'
/** Key prefix the market plugin resolves against; see MARKET_ASSET_CDN in omnimux-market. */
const DEFAULT_PREFIX = 'market'
const DEFAULT_BASE_URL = 'https://dl.omnimux.ai'

export function contentType(path) {
  switch (extname(path).toLowerCase()) {
    case '.png': return 'image/png'
    case '.webp': return 'image/webp'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.gif': return 'image/gif'
    case '.svg': return 'image/svg+xml'
    case '.mp4': return 'video/mp4'
    case '.webm': return 'video/webm'
    case '.json': return 'application/json; charset=utf-8'
    default: return 'application/octet-stream'
  }
}

function walk(root, dir = root) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(root, full))
    else if (entry.isFile()) out.push(full)
  }
  return out.sort()
}

function normalizePosix(relPath) {
  return String(relPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
}

function normalizePrefix(prefix) {
  return String(prefix ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
}

/**
 * Build an immutable content-hashed object key `<prefix>/<dir>/<stem>-<sha256_12><ext>`.
 * Idempotent if the filename already ends with the exact same `-${sha256_12}`.
 * @param {{ prefix?: string, relPath: string, bytes: Buffer | Uint8Array | string }} input
 * @returns {{ key: string, sha256: string, shortHash: string }}
 */
export function buildImmutableAssetKey({ prefix = DEFAULT_PREFIX, relPath, bytes }) {
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const shortHash = sha256.slice(0, 12)
  const cleanRel = normalizePosix(relPath)
  const slashIdx = cleanRel.lastIndexOf('/')
  const dirPart = slashIdx === -1 ? '' : cleanRel.slice(0, slashIdx + 1)
  const baseName = slashIdx === -1 ? cleanRel : cleanRel.slice(slashIdx + 1)
  const dotIdx = baseName.lastIndexOf('.')
  const stem = dotIdx <= 0 ? baseName : baseName.slice(0, dotIdx)
  const ext = dotIdx <= 0 ? '' : baseName.slice(dotIdx)

  const hashedFile = stem.endsWith(`-${shortHash}`)
    ? `${stem}${ext}`
    : `${stem}-${shortHash}${ext}`
  const hashedRel = `${dirPart}${hashedFile}`
  const cleanPrefix = normalizePrefix(prefix)
  const key = cleanPrefix ? `${cleanPrefix}/${hashedRel}` : hashedRel
  return { key, sha256, shortHash }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Rewrite exact relative asset references (with or without leading `./`) in text to HTTPS URLs.
 * @param {string} text
 * @param {Array<{ relPath: string, url: string }>} mappings
 * @returns {{ content: string, replacements: number }}
 */
export function rewriteAssetReferences(text, mappings) {
  let content = String(text ?? '')
  let replacements = 0
  const candidates = []
  for (const item of mappings) {
    const cleanRel = normalizePosix(item.relPath)
    if (!cleanRel || !item.url) continue
    candidates.push({ needle: `./${cleanRel}`, url: item.url })
    candidates.push({ needle: cleanRel, url: item.url })
  }
  candidates.sort((a, b) => b.needle.length - a.needle.length)

  for (const { needle, url } of candidates) {
    const re = new RegExp(`(?<![A-Za-z0-9_./-])${escapeRegExp(needle)}(?![A-Za-z0-9_./-])`, 'g')
    content = content.replace(re, () => {
      replacements += 1
      return url
    })
  }
  return { content, replacements }
}

function parseContentLength(headers) {
  const raw = headers?.get?.('content-length')
  if (raw === null || raw === undefined || raw === '') return null
  const num = Number.parseInt(String(raw), 10)
  return Number.isFinite(num) && num >= 0 ? num : null
}

/**
 * Verify a public HTTPS asset URL returns HTTP 2xx and matches expected byte size.
 * Falls back to GET if HEAD returns 405/501.
 */
export async function verifyPublicAssetUrl({ url, expectedBytes, fetchImpl = fetch, sleep = ms => new Promise(done => setTimeout(done, ms)) }) {
  let lastError = 'unknown'
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      let response = await fetchImpl(url, { method: 'HEAD', headers: { Connection: 'close' } })
      let usedGet = false
      if (response.status === 405 || response.status === 501) {
        response = await fetchImpl(url, { method: 'GET', headers: { Connection: 'close' } })
        usedGet = true
      }
      if (!response.ok) {
        lastError = `HTTP ${String(response.status)}`
      } else {
        const headerLen = parseContentLength(response.headers)
        if (headerLen !== null && headerLen !== expectedBytes) {
          lastError = `Content-Length mismatch: got ${headerLen}, expected ${expectedBytes}`
        } else if (usedGet && typeof response.arrayBuffer === 'function') {
          const buf = await response.arrayBuffer()
          if (buf.byteLength !== expectedBytes) {
            lastError = `body size mismatch: got ${buf.byteLength}, expected ${expectedBytes}`
          } else {
            return { ok: true }
          }
        } else {
          return { ok: true }
        }
      }
    } catch (error) {
      lastError = String(error?.cause?.code ?? error?.message ?? error)
    }
    if (attempt < 3) await sleep(200 * attempt)
  }
  return { ok: false, error: lastError }
}

/**
 * Upload (or dry-run) directory assets to Cloudflare R2 and optionally verify/rewrite refs.
 */
export async function uploadAssets({
  dir,
  only,
  prefix = DEFAULT_PREFIX,
  baseUrl = DEFAULT_BASE_URL,
  immutable = false,
  verify,
  dryRun = false,
  writeManifest,
  rewriteFiles = [],
  token,
  account,
  fetchImpl = fetch,
  sleep = ms => new Promise(done => setTimeout(done, ms)),
  logger = console,
}) {
  const shouldVerify = typeof verify === 'boolean' ? verify : immutable
  if (!dryRun) {
    if (!token) throw new Error('CLOUDFLARE_API_TOKEN is required')
    if (!account) throw new Error('CLOUDFLARE_ACCOUNT_ID is required')
  }

  const rootDir = resolve(dir)
  const cleanPrefix = normalizePrefix(prefix)
  const cleanBaseUrl = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
  const files = walk(rootDir).filter(file => only === undefined || normalizePosix(relative(rootDir, file)).startsWith(only))
  logger.log(`uploading ${String(files.length)} file(s) from ${rootDir}${immutable ? ' (immutable mode)' : ''}${dryRun ? ' [dry-run]' : ''}`)

  let uploaded = 0
  let skippedExisting = 0
  let verified = 0
  let failed = 0
  let dryRunCount = 0
  const entries = []

  for (const file of files) {
    const relPath = normalizePosix(relative(rootDir, file))
    const body = readFileSync(file)
    const sha256 = createHash('sha256').update(body).digest('hex')
    const key = immutable
      ? buildImmutableAssetKey({ prefix: cleanPrefix, relPath, bytes: body }).key
      : (cleanPrefix ? `${cleanPrefix}/${relPath}` : relPath)
    const url = `${cleanBaseUrl}/${key}`

    if (dryRun) {
      dryRunCount += 1
      entries.push({ relPath, key, url, sha256, bytes: body.byteLength, status: 'dry-run' })
      continue
    }

    let status = 'failed'
    let lastError = 'unknown'

    // In immutable mode, check whether the exact content-addressed object already exists on CDN.
    if (immutable) {
      try {
        const probe = await fetchImpl(url, { method: 'HEAD', headers: { Connection: 'close' } })
        const existingLen = parseContentLength(probe.headers)
        if (probe.ok && (existingLen === null || existingLen === body.byteLength)) {
          status = 'skipped-existing'
          skippedExisting += 1
        }
      } catch {
        // Proceed to PUT if probe fails.
      }
    }

    if (status !== 'skipped-existing') {
      let putOk = false
      const headers = {
        Authorization: `Bearer ${token}`,
        'Content-Type': contentType(file),
        Connection: 'close',
      }
      if (immutable) {
        headers['Cache-Control'] = 'public, max-age=31536000, immutable'
      }
      // Uploads in a tight loop reuse a connection the API closes between requests, so a
      // single attempt fails intermittently with UND_ERR_SOCKET. Retry rather than abort.
      for (let attempt = 1; attempt <= 4 && !putOk; attempt += 1) {
        try {
          const response = await fetchImpl(
            `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${BUCKET}/objects/${key}`,
            { method: 'PUT', headers, body },
          )
          if (response.ok) {
            putOk = true
            break
          }
          lastError = `${String(response.status)} ${(await response.text()).slice(0, 160)}`
        } catch (error) {
          lastError = String(error?.cause?.code ?? error?.message ?? error)
        }
        await sleep(250 * attempt)
      }
      if (putOk) {
        status = 'uploaded'
        uploaded += 1
      } else {
        failed += 1
        logger.error(`FAIL ${key}: ${lastError}`)
        entries.push({ relPath, key, url, sha256, bytes: body.byteLength, status: 'failed', error: lastError })
        continue
      }
    }

    if (shouldVerify) {
      const check = await verifyPublicAssetUrl({
        url,
        expectedBytes: body.byteLength,
        fetchImpl,
        sleep,
      })
      if (!check.ok) {
        failed += 1
        status = 'verify-failed'
        logger.error(`VERIFY FAIL ${url}: ${check.error}`)
        entries.push({ relPath, key, url, sha256, bytes: body.byteLength, status, error: check.error })
        continue
      }
      verified += 1
    }

    entries.push({ relPath, key, url, sha256, bytes: body.byteLength, status })
  }

  if (writeManifest && !dryRun) {
    const manifestPath = resolve(writeManifest)
    mkdirSync(dirname(manifestPath), { recursive: true })
    writeFileSync(manifestPath, `${JSON.stringify({ prefix: cleanPrefix, baseUrl: cleanBaseUrl, immutable, entries }, null, 2)}\n`)
  }

  const rewrittenFiles = []
  if (!dryRun && failed === 0 && rewriteFiles.length > 0) {
    const mappings = entries.map(entry => ({ relPath: entry.relPath, url: entry.url }))
    for (const targetFile of rewriteFiles) {
      const absTarget = resolve(targetFile)
      const original = readFileSync(absTarget, 'utf8')
      const { content, replacements } = rewriteAssetReferences(original, mappings)
      if (replacements > 0 && content !== original) {
        writeFileSync(absTarget, content)
        rewrittenFiles.push({ file: absTarget, replacements })
      }
    }
  }

  logger.log(
    `uploaded ${String(uploaded)}, skipped-existing ${String(skippedExisting)}, verified ${String(verified)}, failed ${String(failed)}`,
  )
  return { uploaded, skippedExisting, verified, failed, dryRunCount, entries, rewrittenFiles }
}

export function parseUploadArgs(argv = process.argv.slice(2)) {
  const options = {
    dir: 'catalog',
    only: undefined,
    prefix: DEFAULT_PREFIX,
    baseUrl: DEFAULT_BASE_URL,
    immutable: false,
    verify: undefined,
    dryRun: false,
    writeManifest: undefined,
    rewriteFiles: [],
  }
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--dir' && argv[i + 1]) {
      options.dir = argv[++i]
    } else if (flag === '--only' && argv[i + 1]) {
      options.only = argv[++i]
    } else if (flag === '--prefix' && argv[i + 1]) {
      options.prefix = argv[++i]
    } else if (flag === '--base-url' && argv[i + 1]) {
      options.baseUrl = argv[++i]
    } else if (flag === '--immutable') {
      options.immutable = true
    } else if (flag === '--verify') {
      options.verify = true
    } else if (flag === '--skip-verify') {
      options.verify = false
    } else if (flag === '--dry-run') {
      options.dryRun = true
    } else if (flag === '--write-manifest' && argv[i + 1]) {
      options.writeManifest = argv[++i]
    } else if (flag === '--rewrite' && argv[i + 1]) {
      const parts = argv[++i].split(',').map(s => s.trim()).filter(Boolean)
      options.rewriteFiles.push(...parts)
    } else {
      throw new Error(`Unknown or incomplete argument: ${flag}`)
    }
  }
  return options
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseUploadArgs(argv)
  const result = await uploadAssets({
    ...opts,
    token: process.env.CLOUDFLARE_API_TOKEN,
    account: process.env.CLOUDFLARE_ACCOUNT_ID,
  })
  if (result.failed > 0) process.exitCode = 1
  return result
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  await main()
}
