import type { IncomingMessage, ServerResponse } from 'node:http'
import { dshHome } from './config-store.js'
import { packageRoot, profileDir } from './expert/paths.js'
import { HttpError } from './http.js'
import type { PluginConfig } from './types.js'

export const MAX_API_BODY_BYTES = 1024 * 1024

export interface ApiContext {
  req: IncomingMessage
  res: ServerResponse
  cfg: PluginConfig
  url: URL
  body: Record<string, any>
  method: string
}

export type ApiMethodHandler = (ctx: ApiContext) => Promise<void> | void

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export function errorCode(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' && code ? code : 'unknown'
}

/** Roots the bundled catalog installs against: DSH home, target profile, package root. */
export function expertRoots(): { home: string, profileDir: string, packageRoot: string } {
  const home = dshHome()
  return { home, profileDir: profileDir(home), packageRoot: packageRoot() }
}

/** Map one bundled-catalog item onto the shared card shape the client renders. */
export function catalogCard(item: Record<string, unknown>, categoryTitle: string): Record<string, unknown> {
  const subtitle = typeof item.subtitle === 'string' ? item.subtitle : ''
  const summary = typeof item.summary === 'string' ? item.summary : ''
  return {
    id: item.id,
    slug: item.id,
    name: item.title,
    description: subtitle ? `${subtitle}：${summary}` : summary,
    iconUrl: item.avatar || '',
    category: item.category,
    categoryLabel: categoryTitle,
    installed: item.installed === true,
    kind: item.kind,
    gesture: item.skill ? `/${item.skill}` : '',
  }
}

export async function readBody(req: IncomingMessage, maxBytes: number = MAX_API_BODY_BYTES): Promise<Record<string, unknown>> {
  const contentLengthHeader = req.headers?.['content-length']
  const declared = typeof contentLengthHeader === 'string' && /^\d+$/.test(contentLengthHeader.trim())
    ? Number(contentLengthHeader.trim())
    : 0
  if (declared > maxBytes) {
    throw new HttpError(`request body exceeds ${maxBytes} bytes`, 413)
  }
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const c of req) {
    const chunk = Buffer.isBuffer(c) ? c : Buffer.from(c)
    totalBytes += chunk.length
    if (totalBytes > maxBytes) {
      throw new HttpError(`request body exceeds ${maxBytes} bytes`, 413)
    }
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim()
  if (!raw) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new HttpError('invalid JSON request body', 400)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError('request body must be a JSON object', 400)
  }
  return parsed as Record<string, unknown>
}

export function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}
