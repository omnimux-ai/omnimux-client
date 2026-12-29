import { isAbsolute } from 'node:path';
import { DEFAULT_SPEECH_TO_TEXT_MODEL, TRANSCRIPTION_FORMATS, type SpeechToTextRequest, type TranscriptionFormat } from '../../shared/speechToText.ts';
import { isValidAudioLanguageTag } from '../../shared/audioTools/audioTranslateContract.ts';
import { SpeechToTextError } from './errors.ts';

function invalid(message: string): never {
  throw new SpeechToTextError('invalid-request', message, 400);
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function parseSpeechToTextRequest(raw: unknown): SpeechToTextRequest & { nodeId: string; audioPath: string; model: string; responseFormat: TranscriptionFormat } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('请求体必须是 JSON 对象');
  const body = raw as Record<string, unknown>;
  if (typeof body.nodeId !== 'string' || !body.nodeId.trim() || CONTROL_CHAR_RE.test(body.nodeId)) {
    invalid('nodeId 必须是非空节点标识');
  }
  if (typeof body.audioPath !== 'string' || !body.audioPath.trim() || CONTROL_CHAR_RE.test(body.audioPath)) {
    invalid('audioPath 必须是音频绝对路径或 HTTP(S) URL');
  }
  const audioPath = body.audioPath.trim();
  if (!isAbsolute(audioPath)) {
    let url: URL;
    try { url = new URL(audioPath); } catch { invalid('audioPath 必须是音频绝对路径或 HTTP(S) URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      invalid('audioPath 仅支持无内嵌凭据的 HTTP(S) URL 或绝对路径');
    }
  }
  if (body.model !== undefined && (typeof body.model !== 'string' || CONTROL_CHAR_RE.test(body.model))) {
    invalid('model 必须是模型标识字符串');
  }
  if (body.responseFormat !== undefined && typeof body.responseFormat !== 'string') invalid('responseFormat 必须是字符串');
  const responseFormat = body.responseFormat || 'srt';
  if (!TRANSCRIPTION_FORMATS.includes(responseFormat as TranscriptionFormat)) {
    invalid('responseFormat 仅支持 json、text、verbose_json、srt 或 vtt');
  }
  let language: string | undefined;
  if (body.language !== undefined) {
    if (typeof body.language !== 'string' || CONTROL_CHAR_RE.test(body.language)) {
      invalid('language 必须是有效语言代码');
    }
    const trimmedLang = body.language.trim();
    if (trimmedLang) {
      if (!isValidAudioLanguageTag(trimmedLang)) {
        invalid('language 必须是有效语言代码');
      }
      language = trimmedLang;
    }
  }
  return {
    nodeId: body.nodeId.trim(), audioPath,
    // 缺省必须是中枢当前唯一上架的转写模型；doubao-asr-bigmodel 自 #3516 起仅登记不上架。
    // #3763：该默认值与中枢 catalog-defaults / media route / stt 文件回退四处共用同一常量，
    // 跨插件对齐门禁会在任一处漂移时报红。
    model: typeof body.model === 'string' && body.model.trim() ? body.model.trim() : DEFAULT_SPEECH_TO_TEXT_MODEL,
    responseFormat: responseFormat as TranscriptionFormat,
    ...(language ? { language } : {}),
  };
}
