import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoFrameCaptureError, videoFrameCaptureFailure } from '../videoFrameCapture/errors.ts';
import { parseVideoFrameCaptureRequest, type VideoFrameCaptureResponse } from '../videoFrameCapture/schema.ts';
import { createVideoFrameCaptureService, type VideoFrameCaptureServiceDeps } from '../videoFrameCapture/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoFrameCaptureRoutes(
  deps: VideoFrameCaptureServiceDeps,
): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/capture-frame$`);
  const captureFrame = createVideoFrameCaptureService(deps);
  const logger = createWorkflowLogger('video-frame-capture');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoFrameCaptureError('not-local', '拒绝跨来源的片段截图请求', 403);
      }
      const input = parseVideoFrameCaptureRequest(req.body);
      const result = await captureFrame(match[1]!, input, req.signal);
      const body: VideoFrameCaptureResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '片段截图成功',
      };
      logger.info('request completed', { status: 200, mode: input.mode, durationMs: Date.now() - started });
      return { status: 200, body };
    } catch (error) {
      const failure = videoFrameCaptureFailure(error);
      logger.error('request failed', {
        status: failure.status,
        code: failure.body.error,
        durationMs: Date.now() - started,
      });
      return failure;
    }
  };
  return { tryHandle };
}
