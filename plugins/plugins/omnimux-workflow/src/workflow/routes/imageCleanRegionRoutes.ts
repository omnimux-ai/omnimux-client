import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { ImageCleanRegionError, imageCleanRegionFailure } from '../imageCleanRegion/errors.ts';
import { parseImageCleanRegionRequest, type ImageCleanRegionResponse } from '../imageCleanRegion/schema.ts';
import { createImageCleanRegionService, type ImageCleanRegionServiceDeps } from '../imageCleanRegion/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createImageCleanRegionRoutes(deps: ImageCleanRegionServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/clean-image-region$`);
  const runClean = createImageCleanRegionService(deps);
  const logger = createWorkflowLogger('image-clean-region');
  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new ImageCleanRegionError('not-local', '拒绝跨来源的去水印请求', 403);
      }
      const input = parseImageCleanRegionRequest(req.body);
      const result = await runClean(match[1]!, input, req.signal);
      const body: ImageCleanRegionResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '本地去水印处理成功',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        regionCount: input.regions.length,
        method: input.method,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = imageCleanRegionFailure(error);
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
