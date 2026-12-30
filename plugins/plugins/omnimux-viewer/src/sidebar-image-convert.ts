/**
 * Convert extended image formats (HEIC/HEIF/TIFF/PSD) into cached PNG files.
 * Bounded LRU disk cache under `$DSH_HOME/.dsh-viewer-cache/sidebar-images/`.
 * Zero new npm dependencies: prefers pure-TS PSD decoder, optional dynamic `sharp`,
 * and macOS `/usr/bin/sips` fallback.
 * @module omnimux-viewer/sidebar-image-convert
 */

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { decodePsdToPngBuffer, PSD_MAX_FILE_BYTES } from './sidebar-psd.ts'

const runFile = promisify(execFile)

export const IMAGE_CACHE_MAX_ENTRIES = 128
export const IMAGE_CACHE_MAX_BYTES = 256 * 1024 * 1024
export const IMAGE_CONVERT_TIMEOUT_MS = 20_000

export type ImageConvertResult =
  | { readonly ok: true; readonly outputPath: string; readonly mediaType: 'image/png'; readonly cached: boolean }
  | { readonly ok: false; readonly code: 'decoder-unavailable' | 'convert-failed' | 'file-too-large'; readonly message: string }

interface SharpLike {
  (input: string, options?: Record<string, unknown>): {
    png(): { toFile(path: string): Promise<unknown> }
  }
}

async function loadOptionalSharp(): Promise<SharpLike | undefined> {
  try {
    const spec = 'sharp'
    const mod: unknown = await import(/* @vite-ignore */ spec)
    const fn = (mod as { default?: SharpLike })?.default ?? (mod as SharpLike)
    return typeof fn === 'function' ? fn : undefined
  } catch {
    return undefined
  }
}

async function trySipsToPng(inputPath: string, outputPath: string): Promise<boolean> {
  if (process.platform !== 'darwin') return false
  try {
    await runFile('/usr/bin/sips', ['-s', 'format', 'png', inputPath, '--out', outputPath], {
      timeout: IMAGE_CONVERT_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
    })
    const info = await stat(outputPath)
    return info.isFile() && info.size > 8
  } catch {
    return false
  }
}

let pruneInFlight: Promise<void> | null = null

async function pruneImageCache(cacheDir: string): Promise<void> {
  if (pruneInFlight) return pruneInFlight
  const task = pruneImageCacheUnlocked(cacheDir).finally(() => {
    if (pruneInFlight === task) pruneInFlight = null
  })
  pruneInFlight = task
  return task
}

async function pruneImageCacheUnlocked(cacheDir: string): Promise<void> {
  let names: string[]
  try {
    names = await readdir(cacheDir)
  } catch {
    return
  }
  const entries: { path: string; size: number; mtimeMs: number }[] = []
  let totalBytes = 0
  for (const name of names) {
    if (!name.endsWith('.png')) continue
    const full = join(cacheDir, name)
    try {
      const info = await stat(full)
      if (!info.isFile()) continue
      entries.push({ path: full, size: info.size, mtimeMs: info.mtimeMs })
      totalBytes += info.size
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        console.warn('[omnimux-viewer/sidebar-image-convert] cache stat failed:', err)
      }
      continue
    }
  }
  if (entries.length <= IMAGE_CACHE_MAX_ENTRIES && totalBytes <= IMAGE_CACHE_MAX_BYTES) return
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs)
  let remainingCount = entries.length
  for (const entry of entries) {
    if (remainingCount <= IMAGE_CACHE_MAX_ENTRIES && totalBytes <= IMAGE_CACHE_MAX_BYTES) break
    await rm(entry.path, { force: true }).catch(() => {})
    remainingCount--
    totalBytes -= entry.size
  }
}

/**
 * Convert a `.heic`/`.heif`/`.tif`/`.tiff`/`.psd` file to a cached PNG path.
 */
export async function convertExtendedImageToPng(
  inputPath: string,
  ext: string,
  size: number,
  mtimeMs: number,
  cacheRootDir: string,
): Promise<ImageConvertResult> {
  const lowerExt = ext.toLowerCase()
  if (size > PSD_MAX_FILE_BYTES) {
    return { ok: false, code: 'file-too-large', message: 'Image exceeds 100 MB preview limit' }
  }
  const cacheDir = join(cacheRootDir, 'sidebar-images')
  await mkdir(cacheDir, { recursive: true })
  const key = createHash('sha256')
    .update(`${inputPath}:${Math.floor(mtimeMs)}:${size}:${lowerExt}`)
    .digest('hex')
  const cachedPath = join(cacheDir, `${key}.png`)
  try {
    const existing = await stat(cachedPath)
    if (existing.isFile() && existing.size > 8) {
      const now = new Date()
      await utimes(cachedPath, now, now).catch(() => {})
      return { ok: true, outputPath: cachedPath, mediaType: 'image/png', cached: true }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.warn('[omnimux-viewer/sidebar-image-convert] cache read failed:', err)
    }
  }

  const tmpPath = join(cacheDir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.png`)
  try {
    let converted = false
    if (lowerExt === '.psd') {
      const bytes = await readFile(inputPath)
      const png = decodePsdToPngBuffer(bytes)
      if (png !== null) {
        await writeFile(tmpPath, png)
        converted = true
      } else {
        converted = await trySipsToPng(inputPath, tmpPath)
      }
    } else if (lowerExt === '.tif' || lowerExt === '.tiff') {
      const sharp = await loadOptionalSharp()
      if (sharp) {
        try {
          await sharp(inputPath, { limitInputPixels: 64 * 1024 * 1024 }).png().toFile(tmpPath)
          const info = await stat(tmpPath)
          converted = info.isFile() && info.size > 8
        } catch {
          converted = false
        }
      }
      if (!converted) {
        converted = await trySipsToPng(inputPath, tmpPath)
      }
    } else if (lowerExt === '.heic' || lowerExt === '.heif') {
      converted = await trySipsToPng(inputPath, tmpPath)
      if (!converted) {
        const sharp = await loadOptionalSharp()
        if (sharp) {
          try {
            await sharp(inputPath, { limitInputPixels: 64 * 1024 * 1024 }).png().toFile(tmpPath)
            const info = await stat(tmpPath)
            converted = info.isFile() && info.size > 8
          } catch {
            converted = false
          }
        }
      }
    }

    if (!converted) {
      await rm(tmpPath, { force: true }).catch(() => {})
      return {
        ok: false,
        code: 'decoder-unavailable',
        message: 'No local decoder available for this image format',
      }
    }

    await rename(tmpPath, cachedPath)
    void pruneImageCache(cacheDir)
    return { ok: true, outputPath: cachedPath, mediaType: 'image/png', cached: false }
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {})
    return {
      ok: false,
      code: 'convert-failed',
      message: err instanceof Error ? err.message : 'Failed to decode image',
    }
  }
}
