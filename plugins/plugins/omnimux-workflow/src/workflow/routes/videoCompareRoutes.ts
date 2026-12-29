import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoCompareError, videoCompareFailure } from '../videoCompare/errors.ts';
import { parseVideoCompareRequest, type VideoCompareResponse } from '../videoCompare/schema.ts';
import { createVideoCompareService, type VideoCompareServiceDeps } from '../videoCompare/service.ts';
import type { RouteTry } from './dispatch.ts';

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function createVideoCompareRoutes(deps: VideoCompareServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/compare-video$`);
  const runCompare = createVideoCompareService(deps);
  const logger = createWorkflowLogger('video-compare');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoCompareError('not-local', '拒绝跨来源的视频对比请求', 403);
      }

      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new VideoCompareError('invalid-id', '工作区标识无效', 400);
      }
      if (!WORKSPACE_ID_RE.test(workspaceId)) {
        throw new VideoCompareError('invalid-id', '工作区标识无效', 400);
      }
      deps.store.get(workspaceId);

      const input = parseVideoCompareRequest(req.body);
      const result = await runCompare(workspaceId, input, req.signal);
      const body: VideoCompareResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '视频对比生成成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        mode: input.mode,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoCompareFailure(error);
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
