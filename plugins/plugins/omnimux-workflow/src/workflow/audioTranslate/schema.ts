import { DEFAULT_SPEECH_TO_TEXT_MODEL } from '../../shared/speechToText.ts';
import {
  AUDIO_TRANSLATE_FORMATS,
  isDubbingLanguageCode,
  isValidAudioLanguageTag,
  type AudioTranslateFormat,
} from '../../shared/audioTools/audioTranslateContract.ts';
import { AudioTranslateError } from './errors.ts';

export interface ParsedAudioTranslateRequest {
  nodeId: string;
  audioPath: string;
  targetLanguage: string;
  sourceLanguage?: string;
  format: AudioTranslateFormat;
  model: string;
  title?: string;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function invalid(message: string): never {
  throw new AudioTranslateError('invalid-request', message, 400);
}

export function parseAudioTranslateRequest(raw: unknown): ParsedAudioTranslateRequest {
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

  if (typeof body.targetLanguage !== 'string' || CONTROL_CHAR_RE.test(body.targetLanguage)) {
    invalid('targetLanguage 必须是受支持的目标语种代码');
  }
  const targetLanguage = body.targetLanguage.trim();
  if (!isDubbingLanguageCode(targetLanguage)) {
    invalid('targetLanguage 必须是受支持的目标语种代码');
  }

  let sourceLanguage: string | undefined;
  if (body.sourceLanguage !== undefined) {
    if (typeof body.sourceLanguage !== 'string' || CONTROL_CHAR_RE.test(body.sourceLanguage)) {
      invalid('sourceLanguage 必须是有效语言代码');
    }
    const trimmedSource = body.sourceLanguage.trim();
    if (trimmedSource) {
      if (!isValidAudioLanguageTag(trimmedSource)) {
        invalid('sourceLanguage 必须是有效语言代码');
      }
      sourceLanguage = trimmedSource;
    }
  }

  if (body.format !== undefined && (typeof body.format !== 'string' || CONTROL_CHAR_RE.test(body.format))) {
    invalid('format 仅支持 text 或 srt');
  }
  const rawFormat = typeof body.format === 'string' && body.format.trim() ? body.format.trim() : 'text';
  if (!AUDIO_TRANSLATE_FORMATS.includes(rawFormat as AudioTranslateFormat)) {
    invalid('format 仅支持 text 或 srt');
  }

  if (body.model !== undefined && (typeof body.model !== 'string' || CONTROL_CHAR_RE.test(body.model))) {
    invalid('model 必须是模型标识字符串');
  }
  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
  if (rawModel.length > 128) {
    invalid('model 必须是模型标识字符串');
  }
  const model = rawModel || DEFAULT_SPEECH_TO_TEXT_MODEL;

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
    targetLanguage,
    ...(sourceLanguage ? { sourceLanguage } : {}),
    format: rawFormat as AudioTranslateFormat,
    model,
    ...(title ? { title } : {}),
  };
}
