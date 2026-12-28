import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { VideoReversePromptError, videoReversePromptFailure } from '../videoReversePrompt/errors.ts';
import {
  parseReversePromptVideoRequest,
  type ReversePromptVideoResponse,
} from '../videoReversePrompt/schema.ts';
import {
  createVideoReversePromptService,
  type VideoReversePromptServiceDeps,
} from '../videoReversePrompt/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createVideoReversePromptRoutes(
  deps: VideoReversePromptServiceDeps,
): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/reverse-prompt-video$`);
  const reversePrompt = createVideoReversePromptService(deps);
  const logger = createWorkflowLogger('video-reverse-prompt');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new VideoReversePromptError('not-local', '拒绝跨来源的视频提示词反推请求', 403);
      }
      const input = parseReversePromptVideoRequest(req.body);
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new VideoReversePromptError('invalid-id', '工作区标识无效', 400);
      }
      const result = await reversePrompt(workspaceId, input, req.signal);
      const body: ReversePromptVideoResponse = {
        ok: true,
        code: 200,
        data: result,
        message: '',
        prompt: result.prompt,
        subject: result.subject,
        cameraMotion: result.cameraMotion,
        lighting: result.lighting,
        styleTags: result.styleTags,
        negativeHints: result.negativeHints,
        model: result.model,
      };
      logger.info('request completed', { status: 200, durationMs: Date.now() - started });
      return { status: 200, body };
    } catch (error) {
      const failure = videoReversePromptFailure(error);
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
