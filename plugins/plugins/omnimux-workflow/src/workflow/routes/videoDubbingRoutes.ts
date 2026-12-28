import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoDubbingError, videoDubbingFailure } from '../videoDubbing/errors.ts';
import {
  parseVideoDubPrepareRequest,
  parseVideoDubRenderRequest,
  type VideoDubPrepareResponse,
  type VideoDubRenderResponse,
} from '../videoDubbing/schema.ts';
import {
  createVideoDubPrepareService,
  createVideoDubRenderService,
  type VideoDubbingServiceDeps,
} from '../videoDubbing/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoDubbingRoutes(deps: VideoDubbingServiceDeps): { tryHandle: RouteTry } {
  const prepareRoute = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/dub-video/prepare$`);
  const renderRoute = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/dub-video/render$`);
  const prepare = createVideoDubPrepareService(deps);
  const render = createVideoDubRenderService(deps);
  const logger = createWorkflowLogger('video-dubbing');

  const tryHandle: RouteTry = async (method, path, req) => {
    if (method !== 'POST') return null;
    const prepareMatch = prepareRoute.exec(path);
    const renderMatch = renderRoute.exec(path);
    if (!prepareMatch && !renderMatch) return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoDubbingError('not-local', '拒绝跨来源的多语种配音请求', 403);
      }
      if (prepareMatch) {
        const input = parseVideoDubPrepareRequest(req.body);
        const result = await prepare(prepareMatch[1]!, input, req.signal);
        const body: VideoDubPrepareResponse = {
          ok: true,
          code: 0,
          data: result,
          message: '文案提取与翻译完成',
        };
        logger.info('prepare completed', { status: 200, durationMs: Date.now() - started, langs: input.targetLangs.length });
        return { status: 200, body };
      }
      const input = parseVideoDubRenderRequest(req.body);
      const result = await render(renderMatch![1]!, input, req.signal);
      const body: VideoDubRenderResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '多语种配音合成成功',
      };
      logger.info('render completed', { status: 200, durationMs: Date.now() - started, lang: input.targetLang, voiceMode: input.voiceMode });
      return { status: 200, body };
    } catch (error) {
      const failure = videoDubbingFailure(error);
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
