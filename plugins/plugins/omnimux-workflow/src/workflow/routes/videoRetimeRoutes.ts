import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoRetimeError, videoRetimeFailure } from '../videoRetime/errors.ts';
import { parseVideoRetimeRequest, type VideoRetimeResponse } from '../videoRetime/schema.ts';
import { createVideoRetimeService, type VideoRetimeServiceDeps } from '../videoRetime/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoRetimeRoutes(deps: VideoRetimeServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/retime-video$`);
  const runRetime = createVideoRetimeService(deps);
  const logger = createWorkflowLogger('video-retime');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoRetimeError('not-local', '拒绝跨来源的视频变速请求', 403);
      }
      const input = parseVideoRetimeRequest(req.body);
      const result = await runRetime(match[1]!, input, req.signal);
      const body: VideoRetimeResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '视频变速处理成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        speed: input.speed,
        mode: input.mode,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoRetimeFailure(error);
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
