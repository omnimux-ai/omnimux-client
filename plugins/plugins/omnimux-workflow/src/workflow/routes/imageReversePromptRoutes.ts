import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { ImageReversePromptError, imageReversePromptFailure } from '../imageReversePrompt/errors.ts';
import {
  parseReversePromptImageRequest,
  type ReversePromptImageResponse,
} from '../imageReversePrompt/schema.ts';
import {
  createImageReversePromptService,
  type ImageReversePromptServiceDeps,
} from '../imageReversePrompt/service.ts';
import type { RouteTry } from './dispatch.ts';

export function createImageReversePromptRoutes(
  deps: ImageReversePromptServiceDeps,
): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/reverse-prompt-image$`);
  const reversePrompt = createImageReversePromptService(deps);
  const logger = createWorkflowLogger('image-reverse-prompt');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new ImageReversePromptError('not-local', '拒绝跨来源的图片提示词反推请求', 403);
      }
      const input = parseReversePromptImageRequest(req.body);
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new ImageReversePromptError('invalid-id', '工作区标识无效', 400);
      }
      const result = await reversePrompt(workspaceId, input, req.signal);
      const body: ReversePromptImageResponse = {
        ok: true,
        code: 200,
        data: result,
        message: '',
        prompt: result.prompt,
        subject: result.subject,
        composition: result.composition,
        lighting: result.lighting,
        styleTags: result.styleTags,
        negativeHints: result.negativeHints,
        model: result.model,
      };
      logger.info('request completed', { status: 200, durationMs: Date.now() - started });
      return { status: 200, body };
    } catch (error) {
      const failure = imageReversePromptFailure(error);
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
