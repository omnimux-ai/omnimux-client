import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoBreakdownError, videoBreakdownFailure } from '../videoBreakdown/errors.ts';
import { parseBreakdownVideoRequest, type BreakdownVideoResponse } from '../videoBreakdown/schema.ts';
import { createVideoBreakdownService, type VideoBreakdownServiceDeps } from '../videoBreakdown/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoBreakdownRoutes(
  deps: VideoBreakdownServiceDeps,
): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/breakdown-video$`);
  const runBreakdown = createVideoBreakdownService(deps);
  const logger = createWorkflowLogger('video-breakdown');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoBreakdownError('not-local', '拒绝跨来源的逐帧拉片请求', 403);
      }
      const input = parseBreakdownVideoRequest(req.body);
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new VideoBreakdownError('invalid-id', '工作区标识无效', 400);
      }
      const result = await runBreakdown(workspaceId, input, req.signal);
      const body: BreakdownVideoResponse = {
        ok: true,
        code: 200,
        data: result,
        message: '',
      };
      logger.info('request completed', { status: 200, durationMs: Date.now() - started });
      return { status: 200, body };
    } catch (error) {
      const failure = videoBreakdownFailure(error);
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
