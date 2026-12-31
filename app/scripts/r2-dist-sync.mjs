#!/usr/bin/env node
/**
 * scripts/r2-dist-sync.mjs — OmniMux 官方发布产物 Cloudflare R2 同步与分发自动化工具。
 *
 * 功能：
 *   1. 自动提取 Cloudflare 凭证（环境变量 或 本地 Wrangler OAuth 配置）。
 *   2. 支持 Windows（.exe）与 macOS（.dmg）产物批量上传到亚太 R2 存储桶 `omnimux-dist`。
 *   3. 自动生成标准化的版本路径（releases/vX.Y.Z/...）与 latest 别名路径（releases/latest/...）。
 *   4. 智能比对：相同大小产物自动秒级跳过，支持 --force 强制覆盖。
 *   5. 上传后自动对 CDN 自定义域名（https://dl.omnimux.ai）执行 HTTP 巡检与 Content-Length 校验。
 *   6. 提供 list、upload、verify 等标准化子命令，供 Agent 与 CI/CD 快速调用。
 *
 * 用法：
 *   node scripts/r2-dist-sync.mjs list
 *   node scripts/r2-dist-sync.mjs upload --version 2.0.4 --dir ./dist/release-download
 *   node scripts/r2-dist-sync.mjs verify --version 2.0.4
 */

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  assertChannelVersionCompatible,
  assertMonotonicRollout,
  assertRemoteVersionAdvances,
  assertStopBleedRollback,
  channelForVersion,
  compareVersions,
  fetchLiveManifest,
  parseRolloutPercentage,
  parseVersion,
} from './verify-version-advance.mjs'
import { resolveCloudflareApiBaseUrl } from './cf-purge-cache.mjs'
import { parseSignatureEnvelope, signManifestBytes, verifyManifestBytes } from './sign-release-manifest.mjs'

export { resolveCloudflareApiBaseUrl }

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID
const BUCKET_NAME = process.env.CLOUDFLARE_R2_BUCKET || 'omnimux-dist'
const CDN_BASE_URL = process.env.OMNIMUX_DIST_BASE_URL || 'https://dl.omnimux.ai'

/**
 * Resolve the Cloudflare account ID from the environment.
 *
 * The ID is deliberately not baked in as a fallback: this repository is public,
 * and a committed account identifier leaks the deployment's Cloudflare account.
 */
function resolveAccountId() {
  if (!ACCOUNT_ID) throw new Error('CLOUDFLARE_ACCOUNT_ID is required for R2 distribution commands')
  return ACCOUNT_ID
}

/**
 * 读取 Cloudflare 鉴权 Token
 */
function resolveCloudflareToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN
  if (process.env.CF_TOKEN) return process.env.CF_TOKEN

  const candidatePaths = [
    join(process.env.HOME || '', '.wrangler/config/default.toml'),
    join(process.env.HOME || '', 'Library/Preferences/.wrangler/config/default.toml'),
  ]

  for (const configPath of candidatePaths) {
    if (existsSync(configPath)) {
      const content = readFileSync(configPath, 'utf8')
      const match = content.match(/oauth_token\s*=\s*"([^"]+)"/)
      if (match && match[1]) {
        return match[1]
      }
    }
  }

  throw new Error('未找到 Cloudflare API Token。请设置 CLOUDFLARE_API_TOKEN 环境变量或通过 wrangler 登录。')
}

/**
 * 列出 R2 存储桶中的所有对象
 */
async function listBucketObjects(token) {
  const url = `${resolveCloudflareApiBaseUrl()}/accounts/${resolveAccountId()}/r2/buckets/${BUCKET_NAME}/objects`
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  })
  if (!res.ok) {
    throw new Error(`获取 R2 对象列表失败: HTTP ${res.status} ${res.statusText}`)
  }
  const data = await res.json()
  return data.result || []
}

/**
 * 解析当前 Cloudflare API Token 对应的 S3 Access Key ID（即 Token ID）。
 */
let cachedS3Creds = null
async function resolveR2S3Credentials(token) {
  if (cachedS3Creds) return cachedS3Creds
  const secretAccessKey = createHash('sha256').update(token).digest('hex')
  if (process.env.R2_ACCESS_KEY_ID) {
    cachedS3Creds = { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey }
    return cachedS3Creds
  }
  const apiBase = resolveCloudflareApiBaseUrl()
  const verifyUrls = [
    `${apiBase}/accounts/${resolveAccountId()}/tokens/verify`,
    `${apiBase}/user/tokens/verify`,
  ]
  for (const url of verifyUrls) {
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      const data = await res.json()
      if (data?.result?.id) {
        cachedS3Creds = { accessKeyId: data.result.id, secretAccessKey }
        return cachedS3Creds
      }
    } catch {
      // ignore and try next endpoint
    }
  }
  return null
}

function contentTypeForKey(key) {
  if (key.endsWith('.exe')) return 'application/x-msdownload'
  if (key.endsWith('.dmg')) return 'application/x-apple-diskimage'
  if (key.endsWith('.zip')) return 'application/zip'
  // The desktop updaters parse these, so they must not arrive as octet-stream.
  if (key.endsWith('.json') || key.endsWith('.sig')) return 'application/json; charset=utf-8'
  if (key.endsWith('.txt') || key.endsWith('.yml')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}

/**
 * 上传单个文件到 R2 存储桶（大文件优先走 S3 分片上传以绕过 REST API 100MB 限制，带重试机制）
 */
async function uploadObjectToR2(token, key, filePath, maxRetries = 3, { logStream = process.stdout } = {}) {
  const stat = statSync(filePath)
  const sizeMB = (stat.size / (1024 * 1024)).toFixed(2)
  const contentType = contentTypeForKey(key)
  const s3Creds = stat.size > 50 * 1024 * 1024 ? await resolveR2S3Credentials(token) : null

  let lastError = null
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      logStream.write(`  ⏳ [${attempt}/${maxRetries}] 正在上传 ${key} (${sizeMB} MB)... `)

      if (s3Creds) {
        const endpoint = `https://${resolveAccountId()}.r2.cloudflarestorage.com`
        const proc = spawnSync(
          'aws',
          ['s3', 'cp', filePath, `s3://${BUCKET_NAME}/${key}`, '--endpoint-url', endpoint, '--content-type', contentType, '--only-show-errors'],
          {
            env: {
              ...process.env,
              AWS_ACCESS_KEY_ID: s3Creds.accessKeyId,
              AWS_SECRET_ACCESS_KEY: s3Creds.secretAccessKey,
              AWS_DEFAULT_REGION: 'auto',
            },
            encoding: 'utf8',
            timeout: 15 * 60_000,
          },
        )
        if (proc.status !== 0) {
          throw new Error(`aws s3 cp failed (exit ${proc.status}): ${(proc.stderr || proc.stdout || '').trim()}`)
        }
        logStream.write(`✅ 成功 (S3 Multipart)\n`)
        return { etag: 's3-multipart' }
      }

      const buffer = readFileSync(filePath)
      const encodedKey = encodeURIComponent(key).replace(/%2F/g, '/')
      const url = `${resolveCloudflareApiBaseUrl()}/accounts/${resolveAccountId()}/r2/buckets/${BUCKET_NAME}/objects/${encodedKey}`

      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Length': String(stat.size),
          'Content-Type': contentType,
        },
        body: buffer,
      })

      if (!res.ok) {
        const text = await res.text()
        throw new Error(`HTTP ${res.status}: ${text}`)
      }

      const json = await res.json()
      if (!json.success) {
        throw new Error(`Cloudflare API 报错: ${JSON.stringify(json.errors)}`)
      }

      logStream.write(`✅ 成功 (ETag: ${json.result?.etag || 'ok'})\n`)
      return json.result
    } catch (err) {
      lastError = err
      logStream.write(`❌ 失败: ${err.message}\n`)
      if (attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 2000 * attempt))
      }
    }
  }

  throw new Error(`上传 ${key} 超过最大重试次数: ${lastError?.message}`)
}

/**
 * 校验 CDN 端直链是否正常可下载
 */
async function verifyEndpoint(key, expectedSize) {
  const url = `${CDN_BASE_URL}/${key}`
  try {
    const res = await fetch(url, { method: 'HEAD' })
    if (!res.ok) {
      return { key, url, ok: false, error: `HTTP ${res.status} ${res.statusText}` }
    }
    const contentLength = res.headers.get('content-length')
    if (expectedSize !== undefined && contentLength && Number(contentLength) !== expectedSize) {
      return {
        key,
        url,
        ok: false,
        error: `大小不匹配: 期望 ${expectedSize}，实际 CDN 返回 ${contentLength}`,
      }
    }
    return {
      key,
      url,
      ok: true,
      size: Number(contentLength || 0),
      contentType: res.headers.get('content-type'),
    }
  } catch (err) {
    return { key, url, ok: false, error: err.message }
  }
}

/** Platform token → v1/v2 metadata keys and latest alias used by the desktop updaters. */
const VERIFY_PLATFORMS = {
  'mac-arm64': { metadataKey: 'macArm64', v2Key: 'darwin-arm64', latestKey: 'releases/latest/OmniMux-arm64.dmg' },
  'mac-x64': { metadataKey: 'macX64', v2Key: 'darwin-x64', latestKey: 'releases/latest/OmniMux-x64.dmg' },
  windows: { metadataKey: 'windows', v2Key: 'win32-x64', latestKey: 'releases/latest/OmniMux-x64-Setup.exe' },
}

/** Fetch raw bytes without relying on a stale CDN edge entry. */
async function fetchRawBytes(url) {
  const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}verify=${String(Date.now())}`, {
    headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
  })
  return res
}

/** Fetch JSON without relying on a stale CDN edge entry. */
async function fetchJson(url) {
  const res = await fetchRawBytes(url)
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status} ${res.statusText}`)
  return res.json()
}

/** Download one artifact and return its sha256 and byte length without buffering the whole file. */
async function downloadSha256(url) {
  const res = await fetchRawBytes(url)
  if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status} ${res.statusText}`)
  if (res.body === null) throw new Error(`GET ${url} returned an empty body`)
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of Readable.fromWeb(res.body)) {
    bytes += chunk.byteLength
    hash.update(chunk)
  }
  return { sha256: hash.digest('hex'), bytes }
}

/**
 * Plan a monotonic same-version rollout update (`10 -> 30 -> 100`).
 * Never modifies binary artifacts or `publishedAt`; re-signs when a private key
 * is configured (or fails closed when `requireSignature` is true).
 */
export async function planRolloutUpdate({
  version,
  channel,
  rolloutPercentage,
  baseUrl = CDN_BASE_URL,
  fetchImpl = fetch,
  signingPrivateKey = process.env.OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY,
  keyId = process.env.OMNIMUX_UPDATE_SIGNING_KEY_ID || 'k1',
  requireSignature = false,
  minSupportedVersion,
  urgency,
  candidateArtifacts,
  liveManifest: providedLiveManifest,
  now = new Date(),
}) {
  if (!version) throw new Error('--version is required for rollout')
  const resolvedChannel = channel ?? channelForVersion(version)
  assertChannelVersionCompatible(version, resolvedChannel)
  const liveManifest = providedLiveManifest ?? await fetchLiveManifest({
    channel: resolvedChannel,
    baseUrl,
    fetchImpl,
  })
  const verdict = assertMonotonicRollout({
    candidateVersion: version,
    candidateRollout: rolloutPercentage,
    candidateArtifacts,
    liveManifest,
  })
  const updatedManifest = { ...liveManifest.manifest }
  updatedManifest.rollout = {
    ...(liveManifest.manifest.rollout ?? {}),
    percentage: verdict.afterPercentage,
    salt: liveManifest.manifest.rollout?.salt ?? `${version}-${resolvedChannel}`,
    ...(verdict.changed
      ? { stageUpdatedAt: (now instanceof Date ? now : new Date(now)).toISOString() }
      : {}),
  }
  if (urgency !== undefined) {
    if (urgency !== 'normal' && urgency !== 'critical') {
      throw new Error(`invalid urgency ${JSON.stringify(urgency)}; use normal or critical`)
    }
    updatedManifest.urgency = urgency
  }
  if (minSupportedVersion !== undefined && minSupportedVersion !== '') {
    parseVersion(minSupportedVersion)
    if (compareVersions(minSupportedVersion, version) > 0) {
      throw new Error(`minSupportedVersion (${minSupportedVersion}) cannot be newer than release version (${version})`)
    }
    updatedManifest.minSupportedVersion = minSupportedVersion
  }
  const serializedV2 = `${JSON.stringify(updatedManifest, null, 2)}\n`
  const hasKey = typeof signingPrivateKey === 'string' && signingPrivateKey.trim().length > 0
  if (requireSignature && !hasKey) {
    throw new Error('OMNIMUX_UPDATE_SIGNING_PRIVATE_KEY is required when --require-signature is set')
  }
  const signatureEnvelope = hasKey
    ? signManifestBytes(Buffer.from(serializedV2, 'utf8'), { privateKey: signingPrivateKey, keyId })
    : null
  const serializedSig = signatureEnvelope ? `${JSON.stringify(signatureEnvelope, null, 2)}\n` : null
  const metadataChanged = JSON.stringify(updatedManifest) !== JSON.stringify(liveManifest.manifest)
  return {
    ok: true,
    mode: 'rollout',
    version,
    channel: resolvedChannel,
    beforePercentage: verdict.beforePercentage,
    afterPercentage: verdict.afterPercentage,
    changed: verdict.changed || metadataChanged,
    signed: signatureEnvelope !== null,
    keyId: signatureEnvelope?.keyId ?? null,
    v2Key: `api/desktop/v2/${resolvedChannel}.json`,
    sigKey: signatureEnvelope ? `api/desktop/v2/${resolvedChannel}.json.sig` : null,
    serializedV2,
    serializedSig,
    manifest: updatedManifest,
    signatureEnvelope,
  }
}

function resolveSnapshotFiles(snapshotDir, channel) {
  const nestedV2 = join(snapshotDir, 'api', 'desktop', 'v2', `${channel}.json`)
  const flatV2 = join(snapshotDir, `${channel}.json`)
  const v2Path = existsSync(nestedV2) ? nestedV2 : existsSync(flatV2) ? flatV2 : null
  if (!v2Path) {
    throw new Error(`stop-bleed snapshot missing ${channel}.json under ${snapshotDir}`)
  }
  const sigPath = existsSync(`${v2Path}.sig`) ? `${v2Path}.sig` : null
  const nestedV1 = join(snapshotDir, 'api', 'desktop', `version-${channel}.json`)
  const flatV1 = join(snapshotDir, `version-${channel}.json`)
  const v1Path = existsSync(nestedV1) ? nestedV1 : existsSync(flatV1) ? flatV1 : null
  return { v1Path, v2Path, sigPath }
}

/** Immutable R2 prefix holding archived channel manifests for cloud `stop-bleed`. */
export function snapshotKeyPrefix(channel, version) {
  return `api/desktop/snapshots/${channel}/v${version}`
}

/** R2 object key storing automated rollout halt state per channel. */
export function rolloutStateKey(channel) {
  return `api/desktop/rollout-state/${channel}.json`
}

/** Build the persisted rollout-state JSON payload read by `r2-auto-rollout.mjs`. */
export function buildRolloutStatePayload({
  channel,
  halted,
  version,
  rolledBackFrom,
  rolledBackTo,
  reason,
  now = new Date(),
}) {
  if (channel !== 'stable' && channel !== 'beta' && channel !== 'next') {
    throw new Error(`invalid channel ${JSON.stringify(channel)}; expected stable, beta, or next`)
  }
  return {
    schemaVersion: 1,
    channel,
    halted: Boolean(halted),
    ...(version ? { version } : {}),
    ...(rolledBackFrom ? { rolledBackFrom } : {}),
    ...(rolledBackTo ? { rolledBackTo } : {}),
    ...(reason ? { reason } : {}),
    updatedAt: (now instanceof Date ? now : new Date(now)).toISOString(),
  }
}

/**
 * Fetch and validate the current live channel manifest + signature bytes so
 * they can be archived under `api/desktop/snapshots/<channel>/v<version>/`.
 */
export async function planSnapshotArchive({ channel, baseUrl = CDN_BASE_URL, fetchImpl = fetch }) {
  if (!channel) throw new Error('--channel is required for snapshot-archive')
  if (channel !== 'stable' && channel !== 'beta' && channel !== 'next') {
    throw new Error(`invalid channel ${JSON.stringify(channel)}; expected stable, beta, or next`)
  }
  const live = await fetchLiveManifest({ channel, baseUrl, fetchImpl })
  if (!live || !live.version) {
    return {
      ok: true,
      mode: 'snapshot-archive',
      channel,
      skipped: true,
      reason: 'no live manifest published yet',
      uploadKeys: [],
      files: [],
    }
  }
  const origin = baseUrl.replace(/\/$/u, '')
  const bust = String(Date.now())
  const fetchRaw = async (urlPath) => {
    const res = await fetchImpl(`${origin}/${urlPath}?verify=${bust}`, {
      headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`snapshot GET ${origin}/${urlPath} failed: HTTP ${String(res.status)}`)
    return Buffer.from(await res.arrayBuffer())
  }
  const [rawV2, rawSig, rawV1] = await Promise.all([
    fetchRaw(`api/desktop/v2/${channel}.json`),
    fetchRaw(`api/desktop/v2/${channel}.json.sig`),
    fetchRaw(`api/desktop/version-${channel}.json`),
  ])
  if (rawV2) {
    let parsedV2
    try {
      parsedV2 = JSON.parse(rawV2.toString('utf8'))
    } catch (cause) {
      throw new Error(`snapshot v2 for ${channel} is invalid JSON`, { cause })
    }
    if (parsedV2?.schemaVersion !== 2 || parsedV2?.product !== 'omnimux'
      || parsedV2?.version !== live.version || parsedV2?.channel !== channel) {
      throw new Error(
        `snapshot v2 version/channel drift for ${channel}: expected ${live.version}/${channel}, got ${String(parsedV2?.version)}/${String(parsedV2?.channel)}`,
      )
    }
    if (rawSig) {
      let parsedSig
      try {
        parsedSig = JSON.parse(rawSig.toString('utf8'))
      } catch (cause) {
        throw new Error(`snapshot signature for ${channel} is invalid JSON`, { cause })
      }
      parseSignatureEnvelope(parsedSig)
    }
  }
  if (rawV1) {
    let parsedV1
    try {
      parsedV1 = JSON.parse(rawV1.toString('utf8'))
    } catch (cause) {
      throw new Error(`snapshot v1 for ${channel} is invalid JSON`, { cause })
    }
    if (parsedV1?.version !== live.version || (parsedV1?.channel !== undefined && parsedV1.channel !== channel)) {
      throw new Error(
        `snapshot v1 version/channel drift for ${channel}: expected ${live.version}/${channel}, got ${String(parsedV1?.version)}/${String(parsedV1?.channel)}`,
      )
    }
  }
  if (!rawV2 && !rawV1) {
    return {
      ok: true,
      mode: 'snapshot-archive',
      channel,
      skipped: true,
      reason: 'live manifest vanished before snapshot fetch',
      uploadKeys: [],
      files: [],
    }
  }
  const prefix = snapshotKeyPrefix(channel, live.version)
  const files = []
  if (rawV2 && rawSig) {
    files.push({ key: `${prefix}/${channel}.json.sig`, name: `${channel}.json.sig`, bytes: rawSig })
  }
  if (rawV2) {
    files.push({ key: `${prefix}/${channel}.json`, name: `${channel}.json`, bytes: rawV2 })
  }
  if (rawV1) {
    files.push({ key: `${prefix}/version-${channel}.json`, name: `version-${channel}.json`, bytes: rawV1 })
  }
  return {
    ok: true,
    mode: 'snapshot-archive',
    channel,
    version: live.version,
    skipped: false,
    prefix,
    uploadKeys: files.map(item => item.key),
    files,
  }
}

/**
 * Download an archived channel snapshot from R2/CDN into a temporary directory
 * for cloud `stop-bleed` dispatches when `--snapshot-dir` is omitted.
 */
export async function downloadRemoteChannelSnapshot({ channel, targetVersion, baseUrl = CDN_BASE_URL, fetchImpl = fetch }) {
  if (!channel) throw new Error('--channel is required for remote snapshot download')
  if (channel !== 'stable' && channel !== 'beta' && channel !== 'next') {
    throw new Error(`invalid channel ${JSON.stringify(channel)}; expected stable, beta, or next`)
  }
  if (!targetVersion) throw new Error('--target-version is required for remote snapshot download')
  const normalizedTarget = targetVersion.replace(/^v/u, '')
  parseVersion(normalizedTarget)
  const origin = baseUrl.replace(/\/$/u, '')
  const prefix = snapshotKeyPrefix(channel, normalizedTarget)
  const bust = String(Date.now())
  const fetchRaw = async (name) => {
    const url = `${origin}/${prefix}/${name}`
    const res = await fetchImpl(`${url}?verify=${bust}`, {
      headers: { 'cache-control': 'no-cache', pragma: 'no-cache' },
    })
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${String(res.status)}`)
    return Buffer.from(await res.arrayBuffer())
  }
  const [rawV2, rawSig, rawV1] = await Promise.all([
    fetchRaw(`${channel}.json`),
    fetchRaw(`${channel}.json.sig`),
    fetchRaw(`version-${channel}.json`),
  ])
  if (!rawV2) {
    throw new Error(`archived snapshot not found at ${origin}/${prefix}/${channel}.json`)
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'omnimux-remote-snap-'))
  try {
    writeFileSync(join(tempDir, `${channel}.json`), rawV2)
    if (rawSig) writeFileSync(join(tempDir, `${channel}.json.sig`), rawSig)
    if (rawV1) writeFileSync(join(tempDir, `version-${channel}.json`), rawV1)
  } catch (error) {
    rmSync(tempDir, { recursive: true, force: true })
    throw error
  }
  return {
    snapshotDir: tempDir,
    prefix,
    cleanup: () => { rmSync(tempDir, { recursive: true, force: true }) },
  }
}

/**
 * Plan an audited emergency feed stop-bleed rollback using an archived channel
 * snapshot. Verifies live version expectation, rollback reason, signature (when
 * key or `--require-signature` is provided), and HEAD reachability/size of every
 * archived artifact URL unless `skipReachability` is set for offline planning.
 */
export async function planStopBleedRollback({
  channel,
  expectedLiveVersion,
  targetVersion,
  snapshotDir,
  reason,
  baseUrl = CDN_BASE_URL,
  fetchImpl = fetch,
  publicKey = process.env.OMNIMUX_UPDATE_PUBLIC_KEY,
  requireSignature = false,
  skipReachability = false,
  liveManifest: providedLiveManifest,
}) {
  if (!channel) throw new Error('--channel is required for stop-bleed')
  if (!expectedLiveVersion) throw new Error('--expected-live-version is required for stop-bleed')
  if (!targetVersion) throw new Error('--target-version is required for stop-bleed')
  if (!snapshotDir) throw new Error('--snapshot-dir is required for stop-bleed')
  assertChannelVersionCompatible(targetVersion, channel)
  const liveManifest = providedLiveManifest ?? await fetchLiveManifest({ channel, baseUrl, fetchImpl })
  const verdict = assertStopBleedRollback({
    targetVersion,
    expectedLiveVersion,
    liveManifest,
    reason,
  })
  const files = resolveSnapshotFiles(resolve(snapshotDir), channel)
  const rawV2 = readFileSync(files.v2Path)
  let snapshotV2
  try {
    snapshotV2 = JSON.parse(rawV2.toString('utf8'))
  } catch (cause) {
    throw new Error(`stop-bleed snapshot ${files.v2Path} is invalid JSON`, { cause })
  }
  if (snapshotV2?.schemaVersion !== 2 || snapshotV2?.product !== 'omnimux') {
    throw new Error(`stop-bleed snapshot ${files.v2Path} is not a valid Manifest v2`)
  }
  if (snapshotV2.version !== targetVersion || snapshotV2.channel !== channel) {
    throw new Error(
      `stop-bleed snapshot mismatch: expected ${targetVersion}/${channel}, got ${String(snapshotV2.version)}/${String(snapshotV2.channel)}`,
    )
  }
  let signatureVerified = false
  if (files.sigPath) {
    const envelope = parseSignatureEnvelope(JSON.parse(readFileSync(files.sigPath, 'utf8')))
    if (publicKey) {
      const sigVerdict = verifyManifestBytes(rawV2, envelope, publicKey)
      if (!sigVerdict.ok) {
        throw new Error(`stop-bleed snapshot signature verification failed: ${sigVerdict.reason}`)
      }
      signatureVerified = true
    } else if (requireSignature) {
      throw new Error('stop-bleed requires --public-key (or OMNIMUX_UPDATE_PUBLIC_KEY) when --require-signature is set')
    }
  } else if (requireSignature || publicKey) {
    throw new Error(`stop-bleed snapshot signature missing: ${files.v2Path}.sig`)
  }
  if (files.v1Path) {
    const v1 = JSON.parse(readFileSync(files.v1Path, 'utf8'))
    if (v1?.version !== targetVersion || v1?.channel !== channel) {
      throw new Error(
        `stop-bleed v1 snapshot mismatch: expected ${targetVersion}/${channel}, got ${String(v1?.version)}/${String(v1?.channel)}`,
      )
    }
  }
  const artifactEntries = Object.entries(snapshotV2.artifacts ?? {})
  if (artifactEntries.length === 0) {
    throw new Error('stop-bleed snapshot contains no artifacts')
  }
  const versionPrefix = `${baseUrl.replace(/\/$/u, '')}/releases/v${targetVersion}/`
  for (const [target, entry] of artifactEntries) {
    if (!entry || typeof entry.url !== 'string' || !entry.url.startsWith(versionPrefix)) {
      throw new Error(`stop-bleed snapshot artifact ${target} url (${String(entry?.url)}) must point under ${versionPrefix}`)
    }
  }
  const reachableArtifacts = []
  if (!skipReachability) {
    for (const [target, entry] of artifactEntries) {
      const response = await fetchImpl(entry.url, { method: 'HEAD' })
      if (!response.ok) {
        throw new Error(`stop-bleed target artifact unreachable for ${target}: ${entry.url} returned HTTP ${String(response.status)}`)
      }
      const lengthHeader = response.headers.get('content-length')
      const remoteSize = lengthHeader === null ? NaN : Number(lengthHeader)
      if (Number.isFinite(entry.size) && entry.size > 0 && Number.isFinite(remoteSize) && remoteSize !== entry.size) {
        throw new Error(`stop-bleed target artifact size mismatch for ${target}: expected ${String(entry.size)}, got ${String(remoteSize)}`)
      }
      reachableArtifacts.push({ target, url: entry.url, size: entry.size, sha256: entry.sha256, status: response.status })
    }
  }
  const warning = channel === 'stable'
    ? 'Stop-bleed only blocks un-updated clients; already-updated clients will not auto-downgrade and require a higher forward-fix version. Note: website releases/latest/* aliases remain pointing at the prior latest installer until replaced by a forward-fix.'
    : 'Stop-bleed only blocks un-updated clients; already-updated clients will not auto-downgrade and require a higher forward-fix version.'
  return {
    ok: true,
    mode: 'stop-bleed',
    channel,
    expectedLiveVersion: verdict.expectedLiveVersion,
    targetVersion: verdict.targetVersion,
    reason: verdict.reason,
    signatureVerified,
    warning,
    files: {
      v1: files.v1Path,
      v2: files.v2Path,
      sig: files.sigPath,
    },
    // Upload .sig before .json so polling clients never observe a new manifest paired with a stale signature.
    uploadKeys: [
      ...(files.v1Path ? [`api/desktop/version-${channel}.json`] : []),
      ...(files.sigPath ? [`api/desktop/v2/${channel}.json.sig`] : []),
      `api/desktop/v2/${channel}.json`,
    ],
    reachableArtifacts,
  }
}

/**
 * 打印使用帮助
 */
function printHelp() {
  console.log(`
OmniMux R2 产物同步与分发工具

命令：
  list                              列出 R2 桶中所有现有产物
  upload [选项]                     上传本地构建产物至 R2 亚太存储桶
  verify [选项]                     巡检 CDN (https://dl.omnimux.ai) 直链可用性
  rollout [选项]                    对已发布版本执行单调灰度比例调整（10 -> 30 -> 100）
  snapshot-archive [选项]           将线上当前渠道清单与签名归档至 R2 snapshots 目录
  stop-bleed [选项]                 使用已归档快照执行受审计的紧急清单止血回切

选项：
  --version <vX.Y.Z>                指定发布版本（默认读取 package.json#version）
  --channel <stable|beta|next>      显式指定目标更新渠道（支持同一 x.y.z 包先晋升 beta 再升 stable）
  --dir <path>                      指定产物源目录（默认查找 dist/ 与 release-download/）
  --metadata-dir <path>             upload 可选：显式指定 api/desktop 元数据目录（不存在即失败）
  --win-exe <path>                  直接指定 Windows .exe 安装包路径
  --mac-dmg <path>                  直接指定 macOS Universal .dmg 镜像包路径
  --rollout-percentage <0..100>     rollout 目标灰度比例（只增不减）
  --min-supported-version <ver>     rollout 可选最低支持版本下限
  --urgency <normal|critical>       rollout 可选紧急级别
  --expected-live-version <ver>     stop-bleed 必填：预期线上当前版本（防并发覆盖）
  --target-version <ver>            stop-bleed 必填：回切目标已归档旧版本
  --snapshot-dir <path>             stop-bleed 可选：本地归档快照目录（缺省自动从 R2 snapshots 拉取）
  --reason <text>                   stop-bleed 必填：止血原因（至少 10 个非空白字符）
  --key-id <id>                     Ed25519 签名密钥 ID（默认 k1）
  --public-key <base64>             Ed25519 验证公钥（Base64）
  --require-signature               强制要求 Ed25519 签名/验签
  --expected-rollout-percentage <n> verify 可选：校验线上 Manifest v2 当前放量百分比
  --dry-run                         仅生成并校验计划，不读取 Cloudflare 凭据、不写远端
  --json                            输出结构化 JSON
  --force                           强制重新上传已存在的同大小文件
  --skip-verify                     上传后跳过 CDN 巡检
  --verify-hashes                   verify 时下载产物并核对 sha256
  --required-platforms <list>       verify 时要求 metadata 必须包含的平台（mac-arm64,mac-x64,windows）
  --partial                         upload 时只上传 releases/v<version>/ 归档，不更新 latest、不写 version-*.json
`)
}

function readFlag(args, flag) {
  const index = args.indexOf(flag)
  if (index === -1) return undefined
  const value = args[index + 1]
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`${flag} requires a value`)
  }
  return value
}

async function main() {
  const args = process.argv.slice(2)
  const command = args[0] || 'help'

  if (command === 'help' || args.includes('-h') || args.includes('--help')) {
    printHelp()
    return
  }

  const isDryRun = args.includes('--dry-run')
  const isJson = args.includes('--json')
  const uploadOpts = { logStream: isJson ? process.stderr : process.stdout }
  const needsToken = command === 'list' || command === 'upload'
    || ((command === 'rollout' || command === 'stop-bleed' || command === 'snapshot-archive') && !isDryRun)
  const token = needsToken ? resolveCloudflareToken() : null

  if (command === 'list') {
    console.log(`📦 查询 Cloudflare R2 存储桶 '${BUCKET_NAME}' 产物清单...`)
    const objects = await listBucketObjects(token)
    if (objects.length === 0) {
      console.log('（存储桶当前为空）')
      return
    }
    console.log(`共 ${objects.length} 个对象：`)
    for (const obj of objects) {
      const sizeMB = (Number(obj.size) / (1024 * 1024)).toFixed(2)
      console.log(`  • ${obj.key.padEnd(50)} ${sizeMB.padStart(8)} MB   (${obj.uploaded || 'ok'})`)
    }
    return
  }

  // 解析 version
  //
  // The archive directory must be named after the version the ARTIFACT carries,
  // not the shell's package.json: this repo's root manifest is the old shell
  // (2.0.18) while the shipping Next build is 2.0.20-next, so reading the
  // manifest filed every archive under a version no user would look for
  // (issue #126). `--version` still wins when a caller states it explicitly.
  let version = null
  const versionIdx = args.indexOf('--version')
  if (versionIdx !== -1 && args[versionIdx + 1]) {
    version = args[versionIdx + 1].replace(/^v/, '')
  } else {
    try {
      const pkg = JSON.parse(readFileSync(join(ROOT_DIR, 'package.json'), 'utf8'))
      version = pkg.version
    } catch {
      version = '2.0.4'
    }
  }

  /** The `x.y.z[-tag]` embedded in one installer filename, or null. */
  function versionOfInstallerName(name) {
    const match = /^OmniMux-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(?:x64-Setup\.exe|arm64\.dmg|x64\.dmg|universal\.dmg)$/u.exec(name)
    return match?.[1] ?? null
  }

  if (command === 'snapshot-archive') {
    const channel = readFlag(args, '--channel')
    const plan = await planSnapshotArchive({ channel, baseUrl: CDN_BASE_URL })
    if (!isDryRun && !plan.skipped) {
      const stageDir = mkdtempSync(join(tmpdir(), 'omnimux-r2-snapshot-'))
      try {
        for (const item of plan.files) {
          const stagedPath = join(stageDir, item.name)
          writeFileSync(stagedPath, item.bytes)
          await uploadObjectToR2(token, item.key, stagedPath, 3, uploadOpts)
        }
      } finally {
        rmSync(stageDir, { recursive: true, force: true })
      }
    }
    const output = {
      ok: plan.ok,
      mode: 'snapshot-archive',
      dryRun: isDryRun,
      channel: plan.channel,
      version: plan.version ?? null,
      skipped: plan.skipped,
      reason: plan.reason ?? null,
      prefix: plan.prefix ?? null,
      uploadKeys: plan.uploadKeys,
    }
    if (isJson) {
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`)
    } else if (plan.skipped) {
      console.log(`snapshot-archive (${plan.channel}): skipped (${plan.reason})`)
    } else {
      console.log(`snapshot-archive ${isDryRun ? '(dry-run) ' : ''}${plan.channel} ${plan.version}: ${String(plan.uploadKeys.length)} objects -> ${plan.prefix}`)
    }
    return
  }

  if (command === 'rollout') {
    const requestedVersion = readFlag(args, '--version')?.replace(/^v/, '') ?? version
    const channel = readFlag(args, '--channel') ?? channelForVersion(requestedVersion)
    const rolloutPercentage = readFlag(args, '--rollout-percentage')
    if (rolloutPercentage === undefined) throw new Error('--rollout-percentage is required for rollout')
    const plan = await planRolloutUpdate({
      version: requestedVersion,
      channel,
      rolloutPercentage,
      baseUrl: CDN_BASE_URL,
      keyId: readFlag(args, '--key-id') ?? process.env.OMNIMUX_UPDATE_SIGNING_KEY_ID ?? 'k1',
      requireSignature: args.includes('--require-signature'),
      minSupportedVersion: readFlag(args, '--min-supported-version')?.replace(/^v/, ''),
      urgency: readFlag(args, '--urgency'),
    })
    const snapPrefix = snapshotKeyPrefix(plan.channel, plan.version)
    const snapSigKey = plan.sigKey ? `${snapPrefix}/${channel}.json.sig` : null
    const snapV2Key = `${snapPrefix}/${channel}.json`
    const uploadKeys = plan.changed
      ? [...(snapSigKey ? [snapSigKey] : []), snapV2Key, ...(plan.sigKey ? [plan.sigKey] : []), plan.v2Key]
      : []
    if (!isDryRun && plan.changed) {
      const stageDir = mkdtempSync(join(tmpdir(), 'omnimux-r2-rollout-'))
      try {
        const sigPath = plan.serializedSig && plan.sigKey ? join(stageDir, `${channel}.json.sig`) : null
        const v2Path = join(stageDir, `${channel}.json`)
        if (sigPath) writeFileSync(sigPath, plan.serializedSig)
        writeFileSync(v2Path, plan.serializedV2)
        // Archive snapshot and upload .sig before .json so polling clients never observe a stale signature.
        if (sigPath && snapSigKey) await uploadObjectToR2(token, snapSigKey, sigPath, 3, uploadOpts)
        await uploadObjectToR2(token, snapV2Key, v2Path, 3, uploadOpts)
        if (sigPath && plan.sigKey) await uploadObjectToR2(token, plan.sigKey, sigPath, 3, uploadOpts)
        await uploadObjectToR2(token, plan.v2Key, v2Path, 3, uploadOpts)
      } finally {
        rmSync(stageDir, { recursive: true, force: true })
      }
    }
    const output = {
      ok: true,
      mode: 'rollout',
      dryRun: isDryRun,
      version: plan.version,
      channel: plan.channel,
      beforePercentage: plan.beforePercentage,
      afterPercentage: plan.afterPercentage,
      changed: plan.changed,
      signed: plan.signed,
      keyId: plan.keyId,
      uploadKeys,
    }
    if (isJson) {
      process.stdout.write(`${JSON.stringify(output, null, 2)}\n`)
    } else {
      console.log(`rollout ${isDryRun ? '(dry-run) ' : ''}${plan.channel} ${plan.version}: ${plan.beforePercentage}% -> ${plan.afterPercentage}% (changed=${String(plan.changed)}, signed=${String(plan.signed)})`)
    }
    return
  }

  if (command === 'stop-bleed') {
    const channel = readFlag(args, '--channel')
    const expectedLiveVersion = readFlag(args, '--expected-live-version')?.replace(/^v/, '')
    const targetVersion = (readFlag(args, '--target-version') ?? readFlag(args, '--version'))?.replace(/^v/, '')
    const explicitSnapshotDir = readFlag(args, '--snapshot-dir')
    const reason = readFlag(args, '--reason')
    const publicKey = readFlag(args, '--public-key') ?? process.env.OMNIMUX_UPDATE_PUBLIC_KEY
    let remoteSnapshot = null
    try {
      const snapshotDir = explicitSnapshotDir
        ? explicitSnapshotDir
        : (remoteSnapshot = await downloadRemoteChannelSnapshot({
          channel,
          targetVersion,
          baseUrl: CDN_BASE_URL,
        })).snapshotDir
      const plan = await planStopBleedRollback({
        channel,
        expectedLiveVersion,
        targetVersion,
        snapshotDir,
        reason,
        baseUrl: CDN_BASE_URL,
        publicKey,
        requireSignature: args.includes('--require-signature'),
      })
      const stateKey = rolloutStateKey(channel)
      const statePayload = buildRolloutStatePayload({
        channel,
        halted: true,
        rolledBackFrom: plan.expectedLiveVersion,
        rolledBackTo: plan.targetVersion,
        reason: plan.reason,
      })
      if (!isDryRun) {
        // Persist the halt marker first so partial upload failures leave auto-rollout fail-closed.
        const stateStageDir = mkdtempSync(join(tmpdir(), 'omnimux-r2-rollout-state-'))
        try {
          const statePath = join(stateStageDir, `${channel}.json`)
          writeFileSync(statePath, `${JSON.stringify(statePayload, null, 2)}\n`)
          await uploadObjectToR2(token, stateKey, statePath, 3, uploadOpts)
        } finally {
          rmSync(stateStageDir, { recursive: true, force: true })
        }
        // Upload .sig before .json so polling clients never observe a rolled-back manifest paired with a stale signature.
        if (plan.files.sig) await uploadObjectToR2(token, `api/desktop/v2/${channel}.json.sig`, plan.files.sig, 3, uploadOpts)
        await uploadObjectToR2(token, `api/desktop/v2/${channel}.json`, plan.files.v2, 3, uploadOpts)
        if (plan.files.v1) await uploadObjectToR2(token, `api/desktop/version-${channel}.json`, plan.files.v1, 3, uploadOpts)
      }
      const output = {
        ...plan,
        stateKey,
        rolloutState: statePayload,
        snapshotSource: explicitSnapshotDir ? 'local' : 'remote',
        dryRun: isDryRun,
      }
      if (isJson) {
        process.stdout.write(`${JSON.stringify(output, null, 2)}\n`)
      } else {
        console.log(`stop-bleed ${isDryRun ? '(dry-run) ' : ''}${plan.channel}: ${plan.expectedLiveVersion} -> ${plan.targetVersion}`)
        console.log(`WARNING: ${plan.warning}`)
      }
    } finally {
      remoteSnapshot?.cleanup()
    }
    return
  }

  if (command === 'verify') {
    const channelArg = readFlag(args, '--channel')
    const targetChannel = channelArg ?? channelForVersion(version)
    assertChannelVersionCompatible(version, targetChannel)
    const checkLatestAliases = targetChannel === 'stable'
    console.log(`🔍 正在巡检 ${CDN_BASE_URL} 渠道 ${targetChannel} 版本 v${version}${checkLatestAliases ? ' 及 latest 直链' : ''}...`)

    // `latest/` aliases belong exclusively to the `stable` channel; promoting a
    // plain `x.y.z` artifact to `beta` must never touch website `latest/` URLs.
    const latestKeys = checkLatestAliases ? [
      'releases/latest/OmniMux-Setup.exe',
      'releases/latest/OmniMux-x64-Setup.exe',
      'releases/latest/DSH-Desktop-Setup.exe',
      'releases/latest/OmniMux-arm64.dmg',
      'releases/latest/OmniMux-x64.dmg',
      'releases/latest/OmniMux-universal.dmg',
      'releases/latest/OmniMux-mac.dmg',
      'releases/latest/DSH-Desktop.dmg',
    ] : []

    // The archive only needs ONE reachable artifact per platform: it exists so a
    // user reporting a bad release can be handed the previous installer
    // (issue #126). Demanding all four historical aliases would fail a release
    // that only ever built one shell.
    const archiveCandidates = {
      windows: [
        `releases/v${version}/OmniMux-${version}-x64-Setup.exe`,
        `releases/v${version}/DSH-Desktop-${version}-x64-Setup.exe`,
      ],
      macos: [
        `releases/v${version}/OmniMux-${version}-arm64.dmg`,
        `releases/v${version}/OmniMux-${version}-x64.dmg`,
        `releases/v${version}/OmniMux-${version}-universal.dmg`,
        `releases/v${version}/DSH.Desktop-${version}-universal.dmg`,
      ],
    }

    let allOk = true
    for (const key of latestKeys) {
      const res = await verifyEndpoint(key)
      if (res.ok) {
        const sizeMB = (res.size / (1024 * 1024)).toFixed(2)
        console.log(`  ✅ [200 OK] ${res.url.padEnd(65)} (${sizeMB.padStart(6)} MB, ${res.contentType})`)
      } else {
        allOk = false
        console.log(`  ❌ [FAIL]   ${res.url.padEnd(65)} -> ${res.error}`)
      }
    }

    for (const [platform, keys] of Object.entries(archiveCandidates)) {
      let reachable = null
      for (const key of keys) {
        const res = await verifyEndpoint(key)
        if (res.ok) { reachable = res; break }
      }
      if (reachable !== null) {
        const sizeMB = (reachable.size / (1024 * 1024)).toFixed(2)
        console.log(`  ✅ [ARCHIVE ${platform}] ${reachable.url.padEnd(58)} (${sizeMB.padStart(6)} MB)`)
      } else {
        allOk = false
        console.log(`  ❌ [ARCHIVE ${platform}] no reachable artifact under releases/v${version}/`)
        console.log(`       Rollback to v${version} is impossible; tried: ${keys.join(', ')}`)
      }
    }

    const requiredIdx = args.indexOf('--required-platforms')
    const requiredPlatforms = requiredIdx === -1 ? [] : (args[requiredIdx + 1] ?? '').split(',').map(token => token.trim()).filter(Boolean)
    const verifyHashes = args.includes('--verify-hashes')
    const requireV2 = args.includes('--require-v2')
    const rawExpectedRollout = readFlag(args, '--expected-rollout-percentage')
    const expectedRolloutPercentage = rawExpectedRollout !== undefined ? parseRolloutPercentage(rawExpectedRollout) : undefined
    const publicKeyIdx = args.indexOf('--public-key')
    let publicKey = process.env.OMNIMUX_UPDATE_PUBLIC_KEY
    if (publicKeyIdx !== -1) {
      const value = args[publicKeyIdx + 1]
      if (!value || value.startsWith('--')) {
        throw new Error('--public-key requires a non-empty Base64 Ed25519 public key')
      }
      publicKey = value
    }
    if (requiredPlatforms.length > 0 || verifyHashes || requireV2) {
      const channel = targetChannel
      try {
        const metadata = await fetchJson(`${CDN_BASE_URL}/api/desktop/version-${channel}.json`)
        if (metadata?.version !== version) {
          throw new Error(`metadata version ${String(metadata?.version)} does not match ${version}`)
        }
        if (metadata?.channel !== channel) {
          throw new Error(`metadata channel ${String(metadata?.channel)} does not match ${channel}`)
        }
        for (const token of requiredPlatforms) {
          const platform = VERIFY_PLATFORMS[token]
          if (platform === undefined) throw new Error(`unknown required platform ${JSON.stringify(token)}`)
          if (metadata.sha256?.[platform.metadataKey] === undefined) {
            throw new Error(`metadata is missing required platform ${token}`)
          }
        }
        if (verifyHashes && checkLatestAliases) {
          for (const [token, platform] of Object.entries(VERIFY_PLATFORMS)) {
            const expected = metadata.sha256?.[platform.metadataKey]
            if (expected === undefined) continue
            console.log(`  ⬇️  sha256 ${token} ${platform.latestKey}`)
            const actual = await downloadSha256(`${CDN_BASE_URL}/${platform.latestKey}`)
            if (actual.sha256 !== expected) {
              throw new Error(`${token} sha256 mismatch: metadata=${expected}, downloaded=${actual.sha256}`)
            }
            console.log(`  ✅ [SHA256] ${token} ${actual.sha256}`)
          }
        }
      } catch (err) {
        allOk = false
        console.log(`  ❌ [METADATA] ${err.message}`)
      }

      // Verify Manifest v2 (+ Ed25519 signature + immutable versioned artifacts).
      try {
        const v2Url = `${CDN_BASE_URL}/api/desktop/v2/${channel}.json`
        const v2Res = await fetchRawBytes(v2Url)
        if (v2Res.status === 404 && !requireV2) {
          console.log(`  ℹ️  [MANIFEST v2] ${v2Url} not published yet (skipping without --require-v2)`)
        } else {
          if (!v2Res.ok) throw new Error(`GET ${v2Url} failed: HTTP ${v2Res.status} ${v2Res.statusText}`)
          const rawV2 = Buffer.from(await v2Res.arrayBuffer())
          const v2 = JSON.parse(rawV2.toString('utf8'))
          if (v2?.schemaVersion !== 2 || v2?.product !== 'omnimux') {
            throw new Error(`invalid Manifest v2 header: schemaVersion=${String(v2?.schemaVersion)} product=${String(v2?.product)}`)
          }
          if (v2?.version !== version || v2?.channel !== channel) {
            throw new Error(`Manifest v2 version/channel (${String(v2?.version)}/${String(v2?.channel)}) does not match ${version}/${channel}`)
          }
          if (expectedRolloutPercentage !== undefined && v2?.rollout?.percentage !== expectedRolloutPercentage) {
            throw new Error(`Manifest v2 rollout percentage (${String(v2?.rollout?.percentage)}) does not match expected ${String(expectedRolloutPercentage)}`)
          }
          const versionPrefix = `${CDN_BASE_URL}/releases/v${version}/`
          for (const token of requiredPlatforms) {
            const platform = VERIFY_PLATFORMS[token]
            if (platform === undefined) throw new Error(`unknown required platform ${JSON.stringify(token)}`)
            const entry = v2.artifacts?.[platform.v2Key]
            if (!entry || typeof entry.url !== 'string' || typeof entry.sha256 !== 'string' || !Number.isSafeInteger(entry.size) || entry.size <= 0) {
              throw new Error(`Manifest v2 is missing complete artifact entry for ${token} (${platform.v2Key})`)
            }
            if (!entry.url.startsWith(versionPrefix)) {
              throw new Error(`Manifest v2 ${token} url (${entry.url}) must point under ${versionPrefix}`)
            }
          }
          const sigUrl = `${CDN_BASE_URL}/api/desktop/v2/${channel}.json.sig`
          const sigRes = await fetchRawBytes(sigUrl)
          if (sigRes.status === 404) {
            if (publicKey) throw new Error(`Manifest v2 signature missing at ${sigUrl}`)
            console.log(`  ⚠️  [MANIFEST v2 SIG] ${sigUrl} not present (unsigned)`)
          } else {
            if (!sigRes.ok) throw new Error(`GET ${sigUrl} failed: HTTP ${sigRes.status} ${sigRes.statusText}`)
            const envelope = parseSignatureEnvelope(await sigRes.json())
            if (publicKey) {
              const verdict = verifyManifestBytes(rawV2, envelope, publicKey)
              if (!verdict.ok) throw new Error(`Manifest v2 signature verification failed: ${verdict.reason}`)
              console.log(`  ✅ [MANIFEST v2 SIG] verified Ed25519 signature (keyId=${verdict.keyId})`)
            } else {
              console.log(`  ✅ [MANIFEST v2 SIG] envelope well-formed (keyId=${envelope.keyId}; pass --public-key to verify)`)
            }
          }
          if (verifyHashes) {
            for (const [token, platform] of Object.entries(VERIFY_PLATFORMS)) {
              const entry = v2.artifacts?.[platform.v2Key]
              if (!entry) continue
              console.log(`  ⬇️  [v2] sha256 ${token} ${entry.url}`)
              const actual = await downloadSha256(entry.url)
              if (actual.bytes !== entry.size) {
                throw new Error(`[v2] ${token} size mismatch: manifest=${String(entry.size)}, downloaded=${String(actual.bytes)}`)
              }
              if (actual.sha256 !== entry.sha256) {
                throw new Error(`[v2] ${token} sha256 mismatch: manifest=${entry.sha256}, downloaded=${actual.sha256}`)
              }
              console.log(`  ✅ [v2 SHA256] ${token} ${actual.sha256} (${String(actual.bytes)}B)`)
            }
          }
          console.log(`  ✅ [MANIFEST v2] ${v2Url} (${v2.version})`)
        }
      } catch (err) {
        allOk = false
        console.log(`  ❌ [MANIFEST v2] ${err.message}`)
      }
    }

    if (!allOk) {
      process.exitCode = 1
    }
    return
  }

  if (command === 'upload') {
    const isForce = args.includes('--force')
    const isPartial = args.includes('--partial')
    const channelArg = readFlag(args, '--channel')
    const explicitMetadataDir = readFlag(args, '--metadata-dir')
    console.log(`🚀 开始执行 OmniMux v${version} 产物全链路同步到 R2 (dl.omnimux.ai)...${isPartial ? ' [partial: latest/metadata untouched]' : ''}${channelArg ? ` [channel=${channelArg}]` : ''}`)

    // 获取当前桶内已有对象字典，实现智能跳过
    const existingObjects = await listBucketObjects(token)
    const existingMap = new Map()
    for (const obj of existingObjects) {
      existingMap.set(obj.key, Number(obj.size))
    }

    // 定位源文件
    let winExePath = null
    let macDmgPath = null

    const winIdx = args.indexOf('--win-exe')
    if (winIdx !== -1) winExePath = args[winIdx + 1]

    const macIdx = args.indexOf('--mac-dmg')
    if (macIdx !== -1) macDmgPath = args[macIdx + 1]

    const dirIdx = args.indexOf('--dir')
    const searchDir = dirIdx !== -1 ? resolve(ROOT_DIR, args[dirIdx + 1]) : null

    function walkInstallerFiles(dir) {
      if (!dir || !existsSync(dir)) return []
      const out = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) out.push(...walkInstallerFiles(full))
        else if (entry.isFile()) out.push(full)
      }
      return out
    }
    const discoveredFiles = walkInstallerFiles(searchDir)
    const discoveredWin = discoveredFiles.find(f => /OmniMux-.*-Setup\.exe$/u.test(basename(f)))
      ?? discoveredFiles.find(f => /-Setup\.exe$/u.test(basename(f)))
    const discoveredMacArm64 = discoveredFiles.find(f => /OmniMux-.*-arm64\.dmg$/u.test(basename(f)))
    const discoveredMacX64 = discoveredFiles.find(f => /OmniMux-.*-x64\.dmg$/u.test(basename(f)))
    const discoveredMacUniversal = discoveredFiles.find(f => /OmniMux-.*-universal\.dmg$/u.test(basename(f)))

    const candidateWinPaths = [
      winExePath,
      searchDir ? join(searchDir, `DSH-Desktop-${version}-x64-Setup.exe`) : null,
      searchDir ? join(searchDir, `OmniMux-${version}-x64-Setup.exe`) : null,
      discoveredWin,
      join(ROOT_DIR, 'dist/release-download', `DSH-Desktop-${version}-x64-Setup.exe`),
      join(ROOT_DIR, 'dist/release-download', `OmniMux-${version}-x64-Setup.exe`),
      join(ROOT_DIR, 'dsh-desktop-next/dist', `OmniMux-${version}-x64-Setup.exe`),
    ].filter(Boolean)

    const candidateMacArm64Paths = [
      searchDir ? join(searchDir, `OmniMux-${version}-arm64.dmg`) : null,
      discoveredMacArm64,
      join(ROOT_DIR, 'dist/release-download', `OmniMux-${version}-arm64.dmg`),
      join(ROOT_DIR, 'dsh-desktop-next/dist/mac-release', `OmniMux-${version}-arm64.dmg`),
    ].filter(Boolean)

    const candidateMacX64Paths = [
      searchDir ? join(searchDir, `OmniMux-${version}-x64.dmg`) : null,
      discoveredMacX64,
      join(ROOT_DIR, 'dist/release-download', `OmniMux-${version}-x64.dmg`),
      join(ROOT_DIR, 'dsh-desktop-next/dist/mac-release', `OmniMux-${version}-x64.dmg`),
    ].filter(Boolean)

    const candidateMacUniversalPaths = [
      macDmgPath,
      searchDir ? join(searchDir, `OmniMux-${version}-universal.dmg`) : null,
      discoveredMacUniversal,
      join(ROOT_DIR, 'dist/release-download', `OmniMux-${version}-universal.dmg`),
      join(ROOT_DIR, 'dsh-desktop-next/dist/mac-release', `OmniMux-${version}-universal.dmg`),
    ].filter(Boolean)

    for (const p of candidateWinPaths) {
      if (existsSync(p)) {
        winExePath = p
        break
      }
    }

    const macArtifacts = []
    for (const p of candidateMacArm64Paths) {
      if (existsSync(p)) { macArtifacts.push({ path: p, arch: 'arm64' }); break }
    }
    for (const p of candidateMacX64Paths) {
      if (existsSync(p)) { macArtifacts.push({ path: p, arch: 'x64' }); break }
    }
    for (const p of candidateMacUniversalPaths) {
      if (existsSync(p)) { macArtifacts.push({ path: p, arch: 'universal' }); break }
    }

    if (!winExePath && macArtifacts.length === 0) {
      throw new Error(`未找到任何待上传的 .exe 或 .dmg 产物文件，请检查 dist/ 或使用 --dir 参数指定。`)
    }

    // Re-derive the archive version from the artifact itself. The candidate
    // search above needs a version to build paths with, so it runs on the
    // manifest value; the key naming must not. When the two disagree (the shell
    // manifest says 2.0.18, the Next build is 2.0.20-next) an archive filed
    // under the manifest version is unreachable by anyone who knows what they
    // installed — issue #126.
    const artifactVersion = versionOfInstallerName(basename(macArtifacts[0]?.path ?? winExePath))
    if (artifactVersion !== null && artifactVersion !== version) {
      console.log(`📌 归档版本以产物为准：v${artifactVersion}（壳仓 manifest 为 v${version}）`)
      version = artifactVersion
    }

    const targetChannel = channelArg ?? channelForVersion(version)
    assertChannelVersionCompatible(version, targetChannel)
    const promoteLatestAliases = !isPartial && targetChannel === 'stable'

    // Hard release gate: the CDN manifest only moves forward. Only a full
    // publish touches live metadata; a partial archive upload does not.
    if (isPartial) {
      console.log('📦 partial 模式：跳过 CDN 版本前进守卫（不会写 latest / version-*.json）')
    } else {
      await assertRemoteVersionAdvances({ version, channel: targetChannel, baseUrl: CDN_BASE_URL })
    }

    console.log(`📌 匹配到本地待分发文件：`)
    if (winExePath) console.log(`  • Windows EXE: ${winExePath}`)
    for (const { path, arch } of macArtifacts) {
      console.log(`  • macOS ${arch} DMG: ${path}`)
    }

    const uploadPlan = []

    if (winExePath) {
      const winStat = statSync(winExePath)
      const actualWinName = basename(winExePath)
      const winKeys = new Set([
        `releases/v${version}/${actualWinName}`,
        `releases/v${version}/OmniMux-${version}-x64-Setup.exe`,
        `releases/v${version}/DSH-Desktop-${version}-x64-Setup.exe`,
      ])
      if (promoteLatestAliases) {
        for (const key of ['releases/latest/OmniMux-Setup.exe', 'releases/latest/OmniMux-x64-Setup.exe', 'releases/latest/DSH-Desktop-Setup.exe']) {
          winKeys.add(key)
        }
      }
      for (const key of winKeys) uploadPlan.push({ key, file: winExePath, size: winStat.size })
    }

    for (const { path: macPath, arch } of macArtifacts) {
      const macStat = statSync(macPath)
      const actualMacName = basename(macPath)
      const macKeys = new Set([`releases/v${version}/${actualMacName}`])
      if (arch === 'arm64') {
        macKeys.add(`releases/v${version}/OmniMux-${version}-arm64.dmg`)
        if (promoteLatestAliases) {
          macKeys.add(`releases/latest/OmniMux-arm64.dmg`)
          macKeys.add(`releases/latest/OmniMux-mac.dmg`)
          // Keep universal/legacy aliases pointing at arm64 when no separate universal DMG is built
          if (!macArtifacts.some(item => item.arch === 'universal')) {
            macKeys.add(`releases/latest/OmniMux-universal.dmg`)
            macKeys.add(`releases/latest/DSH-Desktop.dmg`)
          }
        }
      } else if (arch === 'x64') {
        macKeys.add(`releases/v${version}/OmniMux-${version}-x64.dmg`)
        if (promoteLatestAliases) macKeys.add(`releases/latest/OmniMux-x64.dmg`)
      } else {
        macKeys.add(`releases/v${version}/OmniMux-${version}-universal.dmg`)
        if (promoteLatestAliases) macKeys.add(`releases/latest/OmniMux-universal.dmg`)
      }
      for (const key of macKeys) uploadPlan.push({ key, file: macPath, size: macStat.size })
    }

    if (!isPartial) {
      // Release metadata the desktop updaters poll. Scope strictly to the target
      // release channel so promoting a plain x.y.z build to beta never touches
      // stable metadata or website `releases/latest/*` aliases.
      const expectedChannel = targetChannel
      const versionPrefix = `${CDN_BASE_URL}/releases/v${version}/`
      const metadataDir = explicitMetadataDir
        ? resolve(ROOT_DIR, explicitMetadataDir)
        : join(searchDir ?? join(ROOT_DIR, 'dist/release-download'), 'api', 'desktop')
      if (explicitMetadataDir && !existsSync(metadataDir)) {
        throw new Error(`--metadata-dir does not exist: ${metadataDir}`)
      }
      if (existsSync(metadataDir)) {
        const v1Name = `version-${expectedChannel}.json`
        const v1File = join(metadataDir, v1Name)
        if (existsSync(v1File)) {
          const metadata = JSON.parse(readFileSync(v1File, 'utf8'))
          if (metadata?.version !== version || metadata?.channel !== expectedChannel) {
            throw new Error(`refusing to publish ${v1Name}: version/channel (${String(metadata?.version)}/${String(metadata?.channel)}) does not match ${version}/${expectedChannel}`)
          }
          for (const key of ['macArm64', 'macX64', 'windows']) {
            if (typeof metadata.sha256?.[key] !== 'string' || metadata.sha256[key].length === 0) {
              throw new Error(`refusing to publish ${v1Name}: missing required platform hash ${key}`)
            }
          }
          const snapPrefix = snapshotKeyPrefix(expectedChannel, version)
          const v1Stat = statSync(v1File)
          uploadPlan.push({ key: `${snapPrefix}/${v1Name}`, file: v1File, size: v1Stat.size })
          uploadPlan.push({ key: `api/desktop/${v1Name}`, file: v1File, size: v1Stat.size })
          console.log(`  • 版本元数据 (v1 + snapshot): ${v1File}`)
        }
        // Manifest v2 + Ed25519 signature envelopes live under api/desktop/v2/.
        // Upload snapshot archive copies and live manifests strictly after the
        // immutable release artifacts above, always uploading .sig before .json.
        const v2Dir = join(metadataDir, 'v2')
        const v2Name = `${expectedChannel}.json`
        const v2File = join(v2Dir, v2Name)
        const sigName = `${expectedChannel}.json.sig`
        const sigFile = join(v2Dir, sigName)
        if (existsSync(v2File)) {
          const v2 = JSON.parse(readFileSync(v2File, 'utf8'))
          if (v2?.schemaVersion !== 2 || v2?.product !== 'omnimux') {
            throw new Error(`refusing to publish ${v2Name}: invalid Manifest v2 header`)
          }
          if (v2?.version !== version || v2?.channel !== expectedChannel) {
            throw new Error(`refusing to publish ${v2Name}: version/channel (${String(v2?.version)}/${String(v2?.channel)}) does not match ${version}/${expectedChannel}`)
          }
          for (const key of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
            const entry = v2.artifacts?.[key]
            if (!entry || typeof entry.url !== 'string' || typeof entry.sha256 !== 'string' || !Number.isSafeInteger(entry.size) || entry.size <= 0) {
              throw new Error(`refusing to publish ${v2Name}: missing complete v2 artifact ${key}`)
            }
            if (!entry.url.startsWith(versionPrefix)) {
              throw new Error(`refusing to publish ${v2Name}: artifact ${key} url (${entry.url}) must point under ${versionPrefix}`)
            }
          }
          const snapPrefix = snapshotKeyPrefix(expectedChannel, version)
          const hasSig = existsSync(sigFile)
          let sigStat = null
          if (hasSig) {
            parseSignatureEnvelope(JSON.parse(readFileSync(sigFile, 'utf8')))
            sigStat = statSync(sigFile)
            uploadPlan.push({ key: `${snapPrefix}/${sigName}`, file: sigFile, size: sigStat.size })
          }
          const stat = statSync(v2File)
          uploadPlan.push({ key: `${snapPrefix}/${v2Name}`, file: v2File, size: stat.size })
          if (hasSig && sigStat) {
            // Upload .sig before .json so polling clients never see a new manifest with an old signature.
            uploadPlan.push({ key: `api/desktop/v2/${sigName}`, file: sigFile, size: sigStat.size })
          }
          uploadPlan.push({ key: `api/desktop/v2/${v2Name}`, file: v2File, size: stat.size })
          console.log(`  • 版本元数据 (v2 + sig + snapshot): ${v2File}`)
        } else if (existsSync(sigFile)) {
          throw new Error(`refusing to publish orphan signature ${sigName} without ${v2Name}`)
        }
      } else {
        console.log(`  ⚠️  未找到版本元数据目录 ${metadataDir}；应用将无法发现更新`)
      }

      // Plugin market index belongs to stable only so beta promotions never mutate
      // the stable market index seen by all production desktop users.
      if (promoteLatestAliases) {
        const indexFile = join(ROOT_DIR, 'dist', 'dsh-index.json')
        if (existsSync(indexFile)) {
          const stat = statSync(indexFile)
          uploadPlan.push({ key: 'plugins/dsh-index.json', file: indexFile, size: stat.size })
          console.log(`  • 插件索引: ${indexFile}`)
        } else {
          console.log(`  ⚠️  未找到插件索引 ${indexFile}；请先运行 scripts/build-plugin-index.mjs`)
        }
      } else {
        console.log(`  • 非 stable 渠道 (${targetChannel})：跳过 releases/latest/* 与 plugins/dsh-index.json`)
      }
    } else {
      console.log('  • partial 模式：跳过版本元数据与插件索引上传')
    }

    console.log(`\n📤 开始同步 ${uploadPlan.length} 个分发节点...`)
    for (const item of uploadPlan) {
      const existingSize = existingMap.get(item.key)
      // JSON/signature metadata (`api/desktop/version-*.json`, `api/desktop/v2/*.json{,.sig}`,
      // `plugins/dsh-index.json`) must never be size-skipped: a new release usually has the exact
      // same byte length, so a size match would leave the updater advertising stale hashes/signatures.
      const isMetadata = item.key.endsWith('.json') || item.key.endsWith('.sig')
      if (!isForce && existingSize === item.size && !isMetadata) {
        console.log(`  ⚡ [已存在] ${item.key} 大小一致 (${(item.size / (1024 * 1024)).toFixed(2)} MB)，跳过上传`)
        continue
      }
      await uploadObjectToR2(token, item.key, item.file)
    }

    if (!isPartial) {
      // Clear any previous stop-bleed halt once a strictly newer forward-fix release is live.
      const stateKey = rolloutStateKey(targetChannel)
      const statePayload = buildRolloutStatePayload({
        channel: targetChannel,
        halted: false,
        version,
      })
      const stateStageDir = mkdtempSync(join(tmpdir(), 'omnimux-r2-rollout-state-'))
      try {
        const statePath = join(stateStageDir, `${targetChannel}.json`)
        writeFileSync(statePath, `${JSON.stringify(statePayload, null, 2)}\n`)
        await uploadObjectToR2(token, stateKey, statePath, 3, uploadOpts)
      } finally {
        rmSync(stateStageDir, { recursive: true, force: true })
      }
      console.log(`  • 自动灰度状态已复位: ${stateKey} (halted=false, version=${version})`)
    }

    console.log(`\n🎉 全部产物同步完成！`)

    if (!args.includes('--skip-verify')) {
      console.log(`\n🔍 开始执行 CDN 节点直链巡检...`)
      for (const item of uploadPlan) {
        const check = await verifyEndpoint(item.key, item.size)
        if (check.ok) {
          const sizeMB = (check.size / (1024 * 1024)).toFixed(2)
          console.log(`  ✅ [200 OK] ${check.url.padEnd(65)} (${sizeMB.padStart(6)} MB)`)
        } else {
          console.log(`  ❌ [FAIL]   ${check.url.padEnd(65)} -> ${check.error}`)
        }
      }
    }

    console.log(`\n✨ 发布分发同步全链路完成！所有直链已在 dl.omnimux.ai 全球/国内边缘节点生效。`)
  }
}

const invokedPath = process.argv[1]
if (invokedPath !== undefined && pathToFileURL(resolve(invokedPath)).href === import.meta.url) {
  main().catch(err => {
    console.error(`\n❌ 执行失败: ${err.message}`)
    process.exit(1)
  })
}
