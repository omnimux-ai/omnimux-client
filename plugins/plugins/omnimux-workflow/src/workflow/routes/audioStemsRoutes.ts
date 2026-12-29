import { WORKFLOW_ROUTE_PREFIX } from '../../shared/api.ts';
import type { AudioStemsResponse } from '../../shared/audioTools/audioStemsContract.ts';
import { assertLocalWrite } from '../../http/helpers.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { AudioStemsError, audioStemsFailure } from '../audioStems/errors.ts';
import { parseAudioStemsRequest } from '../audioStems/schema.ts';
import {
  createAudioStemsService,
  type AudioStemsServiceDeps,
} from '../audioStems/service.ts';
import type { RouteTry } from './dispatch.ts';

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function createAudioStemsRoutes(
  deps: AudioStemsServiceDeps,
): { tryHandle: RouteTry } {
  const route = new RegExp(`^${WORKFLOW_ROUTE_PREFIX}/api/workspaces/([^/]+)/audio-stems$`);
  const separate = createAudioStemsService(deps);
  const logger = createWorkflowLogger('audio-stems');

  const tryHandle: RouteTry = async (method, path, req) => {
    const match = route.exec(path);
    if (!match || method !== 'POST') return null;
    const started = Date.now();
    try {
      try {
        assertLocalWrite(req);
      } catch {
        throw new AudioStemsError('not-local', '拒绝跨来源的人声分离请求', 403);
      }
      let workspaceId: string;
      try {
        workspaceId = decodeURIComponent(match[1]!);
      } catch {
        throw new AudioStemsError('invalid-id', '工作区标识无效', 400);
      }
      if (!WORKSPACE_ID_RE.test(workspaceId)) {
        throw new AudioStemsError('invalid-id', '工作区标识无效', 400);
      }
      const input = parseAudioStemsRequest(req.body);
      const result = await separate(workspaceId, input, req.signal);
      const body: AudioStemsResponse = {
        ok: true,
        code: 0,
        data: result,
        message: '',
      };
      logger.info('request completed', {
        status: 200,
        durationMs: Date.now() - started,
        mode: input.mode,
      });
      return { status: 200, body };
    } catch (error) {
      const failure = audioStemsFailure(error);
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
