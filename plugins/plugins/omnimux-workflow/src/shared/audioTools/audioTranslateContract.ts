/**
 * Pure shared contract for audio node translation (`speechToText` + `textComplete`)
 * and verbose language-detection transcript card formatting.
 *
 * Zero React/DOM/Node imports. Reuses DUBBING_LANGUAGES as the single 18-language source.
 */

import {
  DUBBING_LANGUAGES,
  getDubbingLanguageLabel,
  isDubbingLanguageCode,
} from '../videoTools/videoDubbingContract.ts';

export { DUBBING_LANGUAGES, getDubbingLanguageLabel, isDubbingLanguageCode };

export const AUDIO_TRANSLATE_FORMATS = ['text', 'srt'] as const;
export type AudioTranslateFormat = (typeof AUDIO_TRANSLATE_FORMATS)[number];

export const AUDIO_LANGUAGE_TAG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

export interface AudioTranslateRequest {
  nodeId: string;
  audioPath: string;
  targetLanguage: string;
  sourceLanguage?: string;
  format?: AudioTranslateFormat;
  model?: string;
  title?: string;
}

export interface AudioTranslateResult {
  text: string;
  sourceText: string;
  detectedLanguage?: string;
  targetLanguage: string;
  format: AudioTranslateFormat;
  model: string;
  duration?: number;
}

export interface AudioTranslateResponse {
  ok: true;
  code: 0;
  data: AudioTranslateResult;
  message: string;
}

export const AUDIO_TRANSLATE_ERROR_CODE_KEYS = {
  'not-local': 'audioTranslate.err.notLocal',
  'invalid-id': 'audioTranslate.err.invalidId',
  'workspace-not-found': 'audioTranslate.err.workspaceNotFound',
  'invalid-request': 'audioTranslate.err.invalidRequest',
  'path-denied': 'audioTranslate.err.pathDenied',
  'audio-not-found': 'audioTranslate.err.audioNotFound',
  'empty-transcript': 'audioTranslate.err.emptyTranscript',
  'translation-failed': 'audioTranslate.err.translationFailed',
  'needs-provider': 'audioTranslate.err.needsProvider',
  'quota-exceeded': 'audioTranslate.err.quotaExceeded',
  timeout: 'audioTranslate.err.timeout',
  canceled: 'audioTranslate.err.canceled',
  'transcribe-failed': 'audioTranslate.err.transcribeFailed',
} as const;

export type AudioTranslateErrorCode = keyof typeof AUDIO_TRANSLATE_ERROR_CODE_KEYS;

export function isValidAudioLanguageTag(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length >= 2 && raw.length <= 32 && AUDIO_LANGUAGE_TAG_RE.test(raw);
}

export function resolveAudioTranslateErrorKey(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const trimmed = code.trim();
  if (!trimmed || !Object.hasOwn(AUDIO_TRANSLATE_ERROR_CODE_KEYS, trimmed)) return null;
  return AUDIO_TRANSLATE_ERROR_CODE_KEYS[trimmed as AudioTranslateErrorCode];
}

export interface VerboseTranscriptFormatInput {
  text: string;
  language?: string;
  duration?: number;
}

/**
 * Format a `verbose_json` STT result into a readable text card without middot
 * separators. Explicitly states when the provider did not report a language.
 */
export function formatVerboseTranscriptCard(
  result: VerboseTranscriptFormatInput,
  locale: 'zh' | 'en' = 'zh',
): string {
  const lang = typeof result.language === 'string' && result.language.trim() ? result.language.trim() : '';
  const hasDuration = typeof result.duration === 'number' && Number.isFinite(result.duration) && result.duration >= 0;
  const durationText = hasDuration ? `${result.duration!.toFixed(1)}s` : '';

  const lines: string[] = [];
  if (locale === 'en') {
    lines.push(lang ? `Language: ${lang}` : 'Language not reported');
    if (durationText) lines.push(`Duration: ${durationText}`);
  } else {
    lines.push(lang ? `识别语种：${lang}` : '未返回语种');
    if (durationText) lines.push(`音频时长：${durationText}`);
  }
  lines.push('');
  lines.push(result.text.trim());
  return lines.join('\n');
}

export function buildAudioTranslateNodeLabel(
  audioLabel: string | undefined,
  targetLanguage: string,
  format: AudioTranslateFormat,
  locale: 'zh' | 'en' = 'zh',
): string {
  const langLabel = getDubbingLanguageLabel(targetLanguage, locale);
  const fmtSuffix = format === 'srt' ? 'SRT' : (locale === 'en' ? 'Translation' : '译文');
  const suffix = locale === 'en' ? `${langLabel} ${fmtSuffix}` : `${langLabel}${fmtSuffix}`;
  const base = typeof audioLabel === 'string' ? audioLabel.replace(/\s+/g, ' ').trim().slice(0, 72) : '';
  return base ? `${base} ${suffix}` : suffix;
}
