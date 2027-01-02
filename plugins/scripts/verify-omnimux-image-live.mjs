#!/usr/bin/env node
// Live OmniMux image check. Not part of default `pnpm test`.
// Without a key the script self-skips (exit 0). Inject via:
//   omnimux tokens exec 40 --yes --timeout=600 -- env OMNIMUX_API_KEY=__OMNIMUX_TOKEN_40__ \
//     node scripts/verify-omnimux-image-live.mjs
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { executeOmnimuxImage } from '../plugins/omnimux/src/media/image.js'
import { normalizePricingPayload } from '../plugins/omnimux/src/catalog/cloud/snapshot.js'

const DEFAULT_IMAGE_MODEL = 'gpt-image-2.6'
const PRICING_URL = 'https://api.omnimux.ai/api/pricing'

/**
 * Fetch the public gateway `/api/pricing` snapshot and resolve the image model
 * to probe: explicit env override > live `defaults.text_to_image` > `gpt-image-2.6`.
 * Passing the normalized live snapshot avoids false rejection against a stale
 * bundled floor.
 * @returns {Promise<{ modelId: string, snapshot?: object }>}
 */
async function resolveProbeTarget() {
  const explicit = process.env.OMNIMUX_IMAGE_MODEL?.trim()
  let snapshot
  let liveDefault = ''
  try {
    const res = await fetch(PRICING_URL, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    })
    if (res.ok) {
      const payload = await res.json()
      const normalized = normalizePricingPayload(payload, { generatedAt: new Date().toISOString() })
      if (normalized?.snapshot?.models?.length) {
        snapshot = normalized.snapshot
      }
      const candidate = payload?.defaults?.text_to_image
      if (typeof candidate === 'string' && candidate.trim()) {
        liveDefault = candidate.trim()
      }
    }
  } catch {
    // Fall back to DEFAULT_IMAGE_MODEL when public pricing endpoint is unreachable.
  }
  return {
    modelId: explicit || liveDefault || DEFAULT_IMAGE_MODEL,
    ...(snapshot ? { snapshot } : {}),
  }
}

const destDir = mkdtempSync(join(tmpdir(), 'omnimux-image-live-'))
const dest = join(destDir, 'probe.png')

const SECRET_KEY = /^(authorization|api[_-]?key|access[_-]?token|token|secret|password|bearer)$/i
const SECRET_VALUE = /\bsk-[A-Za-z0-9._-]{8,}\b/g

/**
 * @returns {string | undefined}
 */
function resolveKey() {
  if (process.env.OMNIMUX_API_KEY) return process.env.OMNIMUX_API_KEY
  if (process.env.OMNIMUX_TOKEN) return process.env.OMNIMUX_TOKEN
  try {
    const envPath = join(homedir(), '.config', 'omnimux', 'dsh.env')
    for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?(?:OMNIMUX_API_KEY|OMNIMUX_TOKEN)\s*=\s*["']?([^"'\s]+)["']?\s*$/)
      if (match) return match[1]
    }
  } catch {
    // no key file
  }
  return undefined
}

/**
 * @param {unknown} value
 * @param {number} [depth]
 */
function redact(value, depth = 0) {
  if (depth > 8) return '[truncated]'
  if (typeof value === 'string') {
    if (value.length > 240 && /^[A-Za-z0-9+/=]+$/.test(value)) return `[b64 ${value.length} chars]`
    const cleaned = value.replace(SECRET_VALUE, 'sk-[redacted]')
    return cleaned.length > 4000 ? `${cleaned.slice(0, 4000)}…` : cleaned
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redact(item, depth + 1))
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? '[redacted]' : redact(item, depth + 1)
    }
    return out
  }
  return value
}

/**
 * @param {unknown} input
 */
function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input && typeof input === 'object' && 'url' in input) return String(/** @type {{ url: unknown }} */ (input).url)
  return String(input)
}

/**
 * @param {string} url
 */
function isImageJson(url) {
  try {
    return new URL(url).pathname.includes('/images/generations')
  } catch {
    return url.includes('/images/generations')
  }
}

let requestedModel = process.env.OMNIMUX_IMAGE_MODEL?.trim() || ''

/**
 * @param {unknown} input
 * @param {RequestInit} [init]
 */
async function loggingFetch(input, init) {
  const url = requestUrl(input)
  const method = String(init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  if (isImageJson(url) && method === 'POST') {
    let requestBody = undefined
    try {
      requestBody = init?.body ? JSON.parse(String(init.body)) : undefined
      if (requestBody && typeof requestBody === 'object' && typeof requestBody.model === 'string' && requestBody.model.trim()) {
        requestedModel = requestBody.model.trim()
      }
    } catch {
      requestBody = { _parse: 'not-json' }
    }
    process.stdout.write(`${JSON.stringify({
      event: 'request',
      method,
      path: new URL(url, 'https://api.omnimux.ai').pathname,
      body: redact(requestBody),
    })}\n`)
  }
  const response = await fetch(input, init)
  if (!isImageJson(url)) return response
  const clone = response.clone()
  let body
  try {
    body = await clone.json()
  } catch {
    body = { _parse: 'not-json', status: response.status }
  }
  const event = method === 'POST' ? 'submit' : 'poll'
  process.stdout.write(`${JSON.stringify({
    event,
    method,
    httpStatus: response.status,
    path: new URL(url, 'https://api.omnimux.ai').pathname,
    body: redact(body),
  })}\n`)
  return response
}

const key = resolveKey()
if (!key) {
  process.stdout.write(`${JSON.stringify({
    event: 'skip',
    reason: 'no OMNIMUX_API_KEY (env or ~/.config/omnimux/dsh.env)',
  })}\n`)
  process.exit(0)
}
process.env.OMNIMUX_API_KEY = key

const { modelId: probeModel, snapshot: liveSnapshot } = await resolveProbeTarget()
requestedModel = probeModel

const started = Date.now()
try {
  const result = await executeOmnimuxImage({
    prompt: 'a single red apple on a white table, product photo, even light',
    model: probeModel,
    operation: 'text_to_image',
    ...(liveSnapshot ? { snapshot: liveSnapshot } : {}),
    dest,
    fetcher: loggingFetch,
  })
  const bytes = statSync(dest).size
  process.stdout.write(`${JSON.stringify({
    event: 'result',
    mode: result.mode,
    taskId: result.taskId,
    url: redact(result.url),
    bytes,
    dest,
    modelId: requestedModel || probeModel,
    elapsedMs: Date.now() - started,
  })}\n`)
  if (result.mode !== 'live' || !result.url || bytes <= 0) {
    process.exitCode = 1
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify({
    event: 'error',
    name: error instanceof Error ? error.name : 'Error',
    code: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
    message: redact(error instanceof Error ? error.message : String(error)),
    elapsedMs: Date.now() - started,
  })}\n`)
  process.exitCode = 1
}
