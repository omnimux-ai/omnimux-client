import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoCropError, videoCropFailure } from '../videoCrop/errors.ts';
import { parseVideoCropRequest, type VideoCropResponse } from '../videoCrop/schema.ts';
import { createVideoCropService, type VideoCropServiceDeps } from '../videoCrop/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoCropRoutes(deps: VideoCropServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/crop-video$`);
  const cropVideo = createVideoCropService(deps);
  const logger = createWorkflowLogger('video-crop');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoCropError('not-local', '拒绝跨来源的画面裁切请求', 403);
      }
      const input = parseVideoCropRequest(req.body);
      const result = await cropVideo(match[1]!, input, req.signal);
      const body: VideoCropResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '画面裁切成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        normalized: input.normalized,
        keepAudio: input.keepAudio,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoCropFailure(error);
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
