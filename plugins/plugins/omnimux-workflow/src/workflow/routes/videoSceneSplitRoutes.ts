import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoSceneSplitError, videoSceneSplitFailure } from '../videoSceneSplit/errors.ts';
import {
  parseVideoSceneSplitDetectRequest,
  parseVideoSceneSplitExecuteRequest,
  type VideoSceneSplitDetectResponse,
  type VideoSceneSplitExecuteResponse,
} from '../videoSceneSplit/schema.ts';
import { createVideoSceneSplitService, type VideoSceneSplitServiceDeps } from '../videoSceneSplit/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoSceneSplitRoutes(deps: VideoSceneSplitServiceDeps): { tryHandle: RouteTry } {
  const detectRoute = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/split-video/detect$`);
  const executeRoute = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/split-video/execute$`);
  const service = createVideoSceneSplitService(deps);
  const logger = createWorkflowLogger('video-scene-split');

  const tryHandle: RouteTry = async (method, path, req) => {
    if (method !== 'POST') return null;
    const detectMatch = detectRoute.exec(path);
    const executeMatch = detectMatch ? null : executeRoute.exec(path);
    if (!detectMatch && !executeMatch) return null;

    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoSceneSplitError('not-local', '拒绝跨来源的镜头拆段请求', 403);
      }

      if (detectMatch) {
        const input = parseVideoSceneSplitDetectRequest(req.body);
        const result = await service.detect(detectMatch[1]!, input, req.signal);
        const body: VideoSceneSplitDetectResponse = {
          ok: true,
          code: 0,
          data: result,
          message: '镜头检测完成',
        };
        logger.info('detect completed', {
          status: 200,
          durationMs: Date.now() - started,
          shotCount: result.shots.length,
          detector: result.detector,
        });
        return { status: 200, body };
      }

      const input = parseVideoSceneSplitExecuteRequest(req.body);
      const result = await service.execute(executeMatch![1]!, input, req.signal);
      const body: VideoSceneSplitExecuteResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '按镜头批量拆段成功',
      };
      logger.info('execute completed', {
        status: 200,
        durationMs: Date.now() - started,
        segmentCount: result.segments.length,
        keepAudio: input.keepAudio,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = videoSceneSplitFailure(error);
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
