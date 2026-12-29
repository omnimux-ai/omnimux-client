import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { ImageSlideshowError, imageSlideshowFailure } from '../imageSlideshow/errors.ts';
import { parseImageSlideshowRequest, type ImageSlideshowResponse } from '../imageSlideshow/schema.ts';
import { createImageSlideshowService, type ImageSlideshowServiceDeps } from '../imageSlideshow/service.ts';
import type { RouteTry } from './dispatch.ts';

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function createImageSlideshowRoutes(deps: ImageSlideshowServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/image-slideshow$`);
  const runSlideshow = createImageSlideshowService(deps);
  const logger = createWorkflowLogger('image-slideshow');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new ImageSlideshowError('not-local', '拒绝跨来源的多图合成视频请求', 403);
      }

      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new ImageSlideshowError('invalid-id', '工作区标识无效', 400);
      }
      if (!WORKSPACE_ID_RE.test(workspaceId)) {
        throw new ImageSlideshowError('invalid-id', '工作区标识无效', 400);
      }
      deps.store.get(workspaceId);

      const input = parseImageSlideshowRequest(req.body);
      const result = await runSlideshow(workspaceId, input, req.signal);
      const body: ImageSlideshowResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '多图合成视频成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        imageCount: input.images.length,
        hasAudio: Boolean(input.audio),
        transitionType: input.transitionType,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = imageSlideshowFailure(error);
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
