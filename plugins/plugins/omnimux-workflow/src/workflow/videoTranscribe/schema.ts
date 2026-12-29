import { DEFAULT_SPEECH_TO_TEXT_MODEL } from '../../shared/speechToText.ts';
import {
  VIDEO_TRANSCRIBE_FORMATS,
  type VideoTranscribeFormat,
} from '../../shared/videoTools/videoTranscribeContract.ts';
import { VideoTranscribeError } from './errors.ts';

export interface ParsedVideoTranscribeRequest {
  nodeId: string;
  videoPath: string;
  format: VideoTranscribeFormat;
  model: string;
  language?: string;
  title?: string;
}

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const LANGUAGE_TAG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/;

function invalid(message: string): never {
  throw new VideoTranscribeError('invalid-request', message, 400);
}

export function parseVideoTranscribeRequest(raw: unknown): ParsedVideoTranscribeRequest {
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

  if (typeof body.videoPath !== 'string' || CONTROL_CHAR_RE.test(body.videoPath)) {
    invalid('videoPath 必须是非空视频路径或地址');
  }
  const videoPath = body.videoPath.trim();
  if (!videoPath || videoPath.length > 4096) {
    invalid('videoPath 必须是非空视频路径或地址');
  }

  if (body.format !== undefined && (typeof body.format !== 'string' || CONTROL_CHAR_RE.test(body.format))) {
    invalid('format 必须是字符串');
  }
  const rawFormat = typeof body.format === 'string' && body.format.trim() ? body.format.trim() : 'srt';
  if (!VIDEO_TRANSCRIBE_FORMATS.includes(rawFormat as VideoTranscribeFormat)) {
    invalid('format 仅支持 srt 或 text');
  }

  if (body.model !== undefined && (typeof body.model !== 'string' || CONTROL_CHAR_RE.test(body.model))) {
    invalid('model 必须是模型标识字符串');
  }
  const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
  if (rawModel.length > 128) {
    invalid('model 必须是模型标识字符串');
  }
  const model = rawModel || DEFAULT_SPEECH_TO_TEXT_MODEL;

  let language: string | undefined;
  if (body.language !== undefined) {
    if (typeof body.language !== 'string' || CONTROL_CHAR_RE.test(body.language)) {
      invalid('language 必须是有效语言代码');
    }
    const trimmedLang = body.language.trim();
    if (trimmedLang) {
      if (!LANGUAGE_TAG_RE.test(trimmedLang)) {
        invalid('language 必须是有效语言代码');
      }
      language = trimmedLang;
    }
  }

  let title: string | undefined;
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || CONTROL_CHAR_RE.test(body.title)) {
      invalid('title 必须是有效标题字符串');
    }
    const trimmedTitle = body.title.trim();
    if (trimmedTitle) {
      title = trimmedTitle.slice(0, 120);
    }
  }

  return {
    nodeId,
    videoPath,
    format: rawFormat as VideoTranscribeFormat,
    model,
    ...(language ? { language } : {}),
    ...(title ? { title } : {}),
  };
}
