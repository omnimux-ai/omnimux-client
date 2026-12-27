import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoSeparateAvError, videoSeparateAvFailure } from '../videoSeparateAv/errors.ts';
import { parseVideoSeparateAvRequest, type VideoSeparateAvResponse } from '../videoSeparateAv/schema.ts';
import { createVideoSeparateAvService, type VideoSeparateAvServiceDeps } from '../videoSeparateAv/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoSeparateAvRoutes(deps: VideoSeparateAvServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/separate-av$`);
  const separateAv = createVideoSeparateAvService(deps);
  const logger = createWorkflowLogger('video-separate-av');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoSeparateAvError('not-local', '拒绝跨来源的音视频分离请求', 403);
      }
      const input = parseVideoSeparateAvRequest(req.body);
      const result = await separateAv(match[1]!, input, req.signal);
      const body: VideoSeparateAvResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '音视频分离成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        mode: input.mode,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoSeparateAvFailure(error);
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
