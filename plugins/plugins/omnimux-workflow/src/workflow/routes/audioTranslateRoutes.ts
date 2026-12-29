import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import type { AudioTranslateResponse } from '../../shared/audioTools/audioTranslateContract.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { AudioTranslateError, audioTranslateFailure } from '../audioTranslate/errors.ts';
import { parseAudioTranslateRequest } from '../audioTranslate/schema.ts';
import {
  createAudioTranslateService,
  type AudioTranslateServiceDeps,
} from '../audioTranslate/service.ts';
import type { RouteTry } from './dispatch.ts';

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function createAudioTranslateRoutes(
  deps: AudioTranslateServiceDeps,
): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/translate-audio$`);
  const translate = createAudioTranslateService(deps);
  const logger = createWorkflowLogger('audio-translate');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new AudioTranslateError('not-local', '拒绝跨来源的音频翻译请求', 403);
      }
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new AudioTranslateError('invalid-id', '工作区标识无效', 400);
      }
      if (!WORKSPACE_ID_RE.test(workspaceId)) {
        throw new AudioTranslateError('invalid-id', '工作区标识无效', 400);
      }
      const input = parseAudioTranslateRequest(req.body);
      const result = await translate(workspaceId, input, req.signal);
      const body: AudioTranslateResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '',
      };
      logger.info('request completed', { status: 200, durationMs: Date.now() - started });
      return { status: 200, body };
    } catch (error) {
      const failure = audioTranslateFailure(error);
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
