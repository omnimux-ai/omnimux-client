import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { LayerSeparationError, layerSeparationFailure } from '../layerSeparation/errors.ts';
import { parseLayerSeparationRequest, type LayerSeparationResponse } from '../layerSeparation/schema.ts';
import { createLayerSeparationService, type LayerSeparationServiceDeps } from '../layerSeparation/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createLayerSeparationRoutes(deps: LayerSeparationServiceDeps): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/layer-separation$`);
  const runSeparate = createLayerSeparationService(deps);
  const logger = createWorkflowLogger('image-layer-separation');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new LayerSeparationError('not-local', '拒绝跨来源的图层分离请求', 403);
      }
      const input = parseLayerSeparationRequest(req.body);
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new LayerSeparationError('invalid-workspace', '工作区标识无效', 400);
      }
      const result = await runSeparate(workspaceId, input, req.signal);
      const body: LayerSeparationResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '图层分离处理完成',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        layerCount: result.layers.length,
        okCount: result.layers.filter((item) => item.ok).length,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = layerSeparationFailure(error);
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
