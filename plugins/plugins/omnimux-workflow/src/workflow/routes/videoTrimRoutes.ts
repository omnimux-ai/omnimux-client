import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoTrimError, videoTrimFailure } from '../videoTrim/errors.ts';
import { parseVideoTrimRequest, type VideoTrimResponse } from '../videoTrim/schema.ts';
import { createVideoTrimService, type VideoTrimServiceDeps } from '../videoTrim/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoTrimRoutes(deps: VideoTrimServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/trim-video$`);
  const trimVideo = createVideoTrimService(deps);
  const logger = createWorkflowLogger('video-trim');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoTrimError('not-local', '拒绝跨来源的片段截取请求', 403);
      }
      const input = parseVideoTrimRequest(req.body);
      const result = await trimVideo(match[1]!, input, req.signal);
      const body: VideoTrimResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '片段截取成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        keepAudio: input.keepAudio,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoTrimFailure(error);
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
