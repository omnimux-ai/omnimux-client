import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoMergeError, videoMergeFailure } from '../videoMerge/errors.ts';
import { parseVideoMergeRequest, type VideoMergeResponse } from '../videoMerge/schema.ts';
import { createVideoMergeService, type VideoMergeServiceDeps } from '../videoMerge/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoMergeRoutes(deps: VideoMergeServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/merge-videos$`);
  const runMerge = createVideoMergeService(deps);
  const logger = createWorkflowLogger('video-merge');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoMergeError('not-local', '拒绝跨来源的视频拼接请求', 403);
      }
      const input = parseVideoMergeRequest(req.body);
      const result = await runMerge(match[1]!, input, req.signal);
      const body: VideoMergeResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '视频拼接成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        clipCount: input.clips.length,
        mode: input.mode,
        appliedMode: result.appliedMode,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoMergeFailure(error);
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
