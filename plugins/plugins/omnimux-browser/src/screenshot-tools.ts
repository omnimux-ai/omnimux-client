/**
 * Dynamically registered screenshot tool: captures the controlled tab's
 * viewport through the connected extension and stores the pixels once in the
 * host's `attachments` service.
 *
 * Registered only while an extension connection advertises `caps.screenshot`
 * (`#240`), and disposed immediately when the connection drops or lacks that
 * capability.
 *
 * @module
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { ImageAttachmentRef, ImageMediaType } from '@deepseek-ai/dsh-attachment'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { BridgeServer } from './server.ts'

interface ScreenshotImage {
  data: string
  mediaType: string
  width?: number
  height?: number
}

interface ScreenshotResult {
  image: ScreenshotImage
}

/** Options shared with the text browser tools. */
export interface ScreenshotToolOptions {
  toolTimeoutMs: number
}

const SUPPORTED_MEDIA_TYPES = new Set<ImageMediaType>(['image/png', 'image/jpeg'])

function isSupportedMediaType(value: string): value is 'image/png' | 'image/jpeg' {
  return SUPPORTED_MEDIA_TYPES.has(value as ImageMediaType)
}

/**
 * Register `browser_screenshot` on `ctx.tools`.
 * @param ctx - Cordis context with `tools` and optional `attachments`.
 * @param bridge - Authenticated bridge server.
 * @param options - Resolved tool budgets.
 * @returns Disposer for the registration.
 */
export function registerScreenshotTool(
  ctx: Context,
  bridge: BridgeServer,
  options: ScreenshotToolOptions,
): () => void {
  const projections = new WeakMap<object, ContentBlock[]>()

  const requestScreenshot = (
    exec: { agent?: unknown; signal: AbortSignal },
    args: Record<string, unknown>,
  ): Promise<ScreenshotResult> => {
    const sessionId = exec.agent === undefined ? undefined : String((exec.agent as { id: unknown }).id)
    const call = sessionId === undefined
      ? bridge.requestTool('browser_screenshot', args, exec.signal, options.toolTimeoutMs)
      : bridge.requestTool('browser_screenshot', args, exec.signal, options.toolTimeoutMs, sessionId)
    return call as Promise<ScreenshotResult>
  }

  const storeImage = async (image: ScreenshotImage): Promise<ImageAttachmentRef> => {
    const attachments = ctx.get('attachments') as
      | { saveImages(inputs: ReadonlyArray<{ data: Uint8Array; mediaType: ImageMediaType }>): Promise<readonly ImageAttachmentRef[]> }
      | undefined
    if (attachments === undefined) {
      throw new Error('No attachment store is mounted, so the screenshot cannot be returned as an image.')
    }
    if (!isSupportedMediaType(image.mediaType)) {
      throw new Error(`The browser returned an unsupported screenshot media type: ${image.mediaType}`)
    }
    const data = Buffer.from(image.data, 'base64')
    const [ref] = await attachments.saveImages([{ data: new Uint8Array(data), mediaType: image.mediaType }])
    if (ref === undefined) {
      throw new Error('The attachment store did not return an image reference for the screenshot.')
    }
    return ref
  }

  const tool = defineTool({
    name: 'browser_screenshot',
    description: 'Capture the current viewport of the controlled tab as an image and return it for visual inspection. '
      + 'The image is attached as an image content block. Only the active tab of its window can be captured, '
      + 'and only http/https pages.',
    parameters: {
      format: {
        type: 'string',
        enum: ['png', 'jpeg'],
        description: 'Image format. png is lossless; jpeg is smaller. Defaults to png.',
      },
      quality: {
        type: 'number',
        description: 'JPEG quality, 1-100. Defaults to 85. Ignored for png.',
      },
    },
    timeoutMs: options.toolTimeoutMs,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          image: {
            type: 'object',
            additionalProperties: false,
            properties: {
              attachmentId: { type: 'string', required: true },
              mediaType: { type: 'string', required: true },
              bytes: { type: 'number', required: true },
              width: { type: 'number', required: true },
              height: { type: 'number', required: true },
            },
          },
        },
      },
      render: (_args: unknown, value: unknown) => {
        const result = value as { text: string }
        return [{ type: 'text' as const, text: result.text }]
      },
    },
    execute: async (args, exec) => {
      const a = args as { format?: 'png' | 'jpeg'; quality?: number }
      const wireArgs = (format: 'png' | 'jpeg', quality?: number): Record<string, unknown> => ({
        format,
        ...(format === 'jpeg' && quality !== undefined ? { quality } : {}),
      })

      const format = a.format ?? 'png'
      const result = await requestScreenshot(exec, wireArgs(format, a.quality))
      let ref: ImageAttachmentRef
      try {
        ref = await storeImage(result.image)
      } catch (error) {
        if (format === 'png' && isAdmissionLimit(error)) {
          const fallback = await requestScreenshot(exec, wireArgs('jpeg', 80))
          ref = await storeImage(fallback.image)
        } else {
          throw error
        }
      }

      const summary = `Captured the controlled tab viewport (${ref.width}x${ref.height} ${ref.mediaType}, ${formatBytes(ref.bytes)}).`
      const metadata = {
        attachmentId: ref.attachmentId,
        mediaType: ref.mediaType,
        bytes: ref.bytes,
        width: ref.width,
        height: ref.height,
      }
      projections.set(exec as object, [
        { type: 'image', attachment: ref },
        { type: 'text', text: summary },
      ])
      return { text: summary, image: metadata }
    },
    projectContent: (exec) => projections.get(exec as object),
  })

  const dispose = ctx.tools.register(tool)
  return () => dispose()
}

function isAdmissionLimit(error: unknown): boolean {
  return error instanceof Error && 'code' in error
    && (error as { code?: unknown }).code === 'IMAGE_TOO_LARGE'
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
}
