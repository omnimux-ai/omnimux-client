import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import type { VideoTranscribeResponse } from '../../shared/videoTools/videoTranscribeContract.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoTranscribeError, videoTranscribeFailure } from '../videoTranscribe/errors.ts';
import { parseVideoTranscribeRequest } from '../videoTranscribe/schema.ts';
import {
  createVideoTranscribeService,
  type VideoTranscribeServiceDeps,
} from '../videoTranscribe/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoTranscribeRoutes(
  deps: VideoTranscribeServiceDeps,
): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/transcribe-video$`);
  const transcribe = createVideoTranscribeService(deps);
  const logger = createWorkflowLogger('video-transcribe');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoTranscribeError('not-local', '拒绝跨来源的视频转文字请求', 403);
      }
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new VideoTranscribeError('invalid-id', '工作区标识无效', 400);
      }
      const input = parseVideoTranscribeRequest(req.body);
      const result = await transcribe(workspaceId, input, req.signal);
      const body: VideoTranscribeResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '',
      };
      logger.info('request completed', { status: 200, durationMs: Date.now() - started });
      return { status: 200, body };
    } catch (error) {
      const failure = videoTranscribeFailure(error);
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
