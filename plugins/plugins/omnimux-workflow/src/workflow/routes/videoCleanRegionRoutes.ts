import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoCleanRegionError, videoCleanRegionFailure } from '../videoCleanRegion/errors.ts';
import { parseVideoCleanRegionRequest, type VideoCleanRegionResponse } from '../videoCleanRegion/schema.ts';
import { createVideoCleanRegionService, type VideoCleanRegionServiceDeps } from '../videoCleanRegion/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoCleanRegionRoutes(deps: VideoCleanRegionServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/remove-subtitle$`);
  const cleanVideo = createVideoCleanRegionService(deps);
  const logger = createWorkflowLogger('video-remove-subtitle');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoCleanRegionError('not-local', '拒绝跨来源的去字幕请求', 403);
      }
      const input = parseVideoCleanRegionRequest(req.body);
      const result = await cleanVideo(match[1]!, input, req.signal);
      const body: VideoCleanRegionResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '去字幕处理成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        mode: input.mode,
        regionCount: result.regionCount,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoCleanRegionFailure(error);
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
