import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoMattingError, videoMattingFailure } from '../videoMatting/errors.ts';
import { parseVideoMattingRequest, type VideoMattingResponse } from '../videoMatting/schema.ts';
import { createVideoMattingService, type VideoMattingServiceDeps } from '../videoMatting/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoMattingRoutes(deps: VideoMattingServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/video-matting$`);
  const runMatting = createVideoMattingService(deps);
  const logger = createWorkflowLogger('video-matting');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoMattingError('not-local', '拒绝跨来源的智能抠像请求', 403);
      }
      const input = parseVideoMattingRequest(req.body);
      const result = await runMatting(match[1]!, input, req.signal);
      const body: VideoMattingResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '智能抠像处理成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        engine: input.engine,
        background: input.background,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoMattingFailure(error);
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
