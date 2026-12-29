import {
  AUDIO_STEMS_MODES,
  isAudioStemsMode,
  type AudioStemsMode,
} from '../../shared/audioTools/audioStemsContract.ts';
import { AudioStemsError } from './errors.ts';

export interface ParsedAudioStemsRequest {
  nodeId: string;
  audioPath: string;
  mode: AudioStemsMode;
  durationSeconds?: number;
  title?: string;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function invalid(message: string): never {
  throw new AudioStemsError('invalid-request', message, 400);
}

export function parseAudioStemsRequest(raw: unknown): ParsedAudioStemsRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    invalid('请求体必须是 JSON 对象');
  }
  const body = raw as Record<string, unknown>;

  if (typeof body.nodeId !== 'string' || CONTROL_CHAR_RE.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  const nodeId = body.nodeId.trim();
  if (!nodeId || nodeId.length > 128) {
    invalid('nodeId 必须是非空节点标识');
  }

  if (typeof body.audioPath !== 'string' || CONTROL_CHAR_RE.test(body.audioPath)) {
    invalid('audioPath 必须是非空音频路径或地址');
  }
  const audioPath = body.audioPath.trim();
  if (!audioPath || audioPath.length > 4096) {
    invalid('audioPath 必须是非空音频路径或地址');
  }

  if (body.mode !== undefined && (typeof body.mode !== 'string' || CONTROL_CHAR_RE.test(body.mode))) {
    invalid(`mode 仅支持 ${AUDIO_STEMS_MODES.join('、')}`);
  }
  const rawMode = typeof body.mode === 'string' && body.mode.trim() ? body.mode.trim() : 'both';
  if (!isAudioStemsMode(rawMode)) {
    invalid(`mode 仅支持 ${AUDIO_STEMS_MODES.join('、')}`);
  }

  let durationSeconds: number | undefined;
  if (body.durationSeconds !== undefined) {
    if (typeof body.durationSeconds !== 'number' || !Number.isFinite(body.durationSeconds) || body.durationSeconds < 0) {
      invalid('durationSeconds 必须为非负有限数字');
    }
    durationSeconds = body.durationSeconds;
  }

  let title: string | undefined;
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || CONTROL_CHAR_RE.test(body.title)) {
      invalid('title 必须是有效标题字符串');
    }
    const trimmedTitle = body.title.trim();
    if (trimmedTitle) title = trimmedTitle.slice(0, 120);
  }

  return {
    nodeId,
    audioPath,
    mode: rawMode,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(title ? { title } : {}),
  };
}
