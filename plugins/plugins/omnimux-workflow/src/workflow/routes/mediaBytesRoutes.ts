/** Raw HTTP adapter for bounded pasted/uploaded media bytes (image/video/audio). */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { header, sendJson } from '../../http/helpers.ts';
import { MEDIA_BYTES_SAVE_LIMITS } from '../../shared/projectAssets.ts';
import { AudioFileActionError } from '../audioFileAction.ts';
import { MediaBytesError } from '../ingest/MediaBytesIngest.ts';
import { assertAudioRequestOrigin } from './audioBytesRoutes.ts';
import type { ProjectAssetsStore } from '../workspace/ProjectAssetsStore.ts';

interface ConnectionSeat {
  requestRejection: (req: IncomingMessage) => number | undefined;
}

function decodeOriginalNameHeader(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw).slice(0, 256);
  } catch (error) {
    console.debug?.('[mediaBytesRoutes] Failed to decode X-Media-Name header:', (error as Error)?.message ?? String(error));
    return raw.slice(0, 256);
  }
}

export function createMediaBytesRoutes(store: ProjectAssetsStore, getConnection: () => unknown) {
  let inFlightCount = 0;

  /** True means the raw request was handled; false continues the dispatcher chain. */
  async function handle(req: IncomingMessage, res: ServerResponse, peer?: unknown): Promise<boolean> {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = decodeURIComponent(url.pathname).replace(/^\/dsh-workflow(?=\/)/, '/omnimux-workflow');
    const match = /^\/omnimux-workflow\/api\/workspaces\/([^/]+)\/assets\/media-bytes$/.exec(path);
    if (!match || !match[1]) return false;

    let acquired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const abort = (): void => controller.abort();

    try {
      if (req.method !== 'POST') throw new MediaBytesError('method-not-allowed', 405);

      const hasPeer = peer !== undefined && peer !== null && typeof peer === 'object';
      if (hasPeer) {
        if ((peer as { signal?: { aborted?: boolean } }).signal?.aborted === true) {
          throw new MediaBytesError('unauthorized', 401);
        }
      } else {
        const connection = getConnection() as ConnectionSeat | undefined;
        if (typeof connection?.requestRejection !== 'function') {
          throw new MediaBytesError('auth-unavailable', 503);
        }
        const rejection = connection.requestRejection(req);
        if (rejection !== undefined) {
          throw new MediaBytesError('unauthorized', rejection === 401 ? 401 : 403);
        }
      }

      assertAudioRequestOrigin(req);
      if (url.search) throw new MediaBytesError('media-bytes-invalid', 400);

      // Validate workspace existence and project binding before reading body.
      store.get(match[1]);

      if (header(req, 'content-type') !== 'application/octet-stream' || header(req, 'content-encoding')) {
        throw new MediaBytesError('media-bytes-invalid', 415);
      }

      const length = header(req, 'content-length');
      if (length && (!/^\d+$/.test(length) || Number(length) > MEDIA_BYTES_SAVE_LIMITS.bytes)) {
        throw new MediaBytesError('media-save-budget', 413);
      }

      if (inFlightCount >= MEDIA_BYTES_SAVE_LIMITS.maxConcurrent) {
        throw new MediaBytesError('media-save-busy', 409);
      }
      inFlightCount += 1;
      acquired = true;

      req.once('aborted', abort);
      res.once('close', abort);
      timer = setTimeout(abort, MEDIA_BYTES_SAVE_LIMITS.timeoutMs);

      const originalName = decodeOriginalNameHeader(header(req, 'x-media-name'));
      const declaredLength = length ? Number(length) : undefined;
      const result = await store.ingestMediaBytes(match[1], req, controller.signal, { originalName, declaredLength });
      if (!controller.signal.aborted) {
        sendJson(res, 201, result);
      }
      return true;
    } catch (error) {
      const code = error instanceof MediaBytesError || error instanceof AudioFileActionError
        ? error.code
        : typeof (error as { code?: unknown })?.code === 'string'
          ? String((error as { code: string }).code)
          : 'media-save-failed';
      const statuses: Record<string, number> = {
        'invalid-id': 400,
        'workspace-not-found': 404,
        'project-required': 400,
        'path-denied': 403,
        'disk-space-insufficient': 413,
      };
      const status = error instanceof MediaBytesError || error instanceof AudioFileActionError
        ? error.status
        : (statuses[code] ?? 500);
      if (!res.destroyed && !res.headersSent) {
        sendJson(res, status, { error: code });
      }
      return true;
    } finally {
      if (timer) clearTimeout(timer);
      req.removeListener('aborted', abort);
      res.removeListener('close', abort);
      if (acquired) inFlightCount = Math.max(0, inFlightCount - 1);
    }
  }

  return { handle };
}
