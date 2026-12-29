import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { SpeechToTextSeam } from '../../shared/speechToText.ts';
import {
  getDubbingLanguageLabel,
  type AudioTranslateFormat,
  type AudioTranslateResult,
} from '../../shared/audioTools/audioTranslateContract.ts';
import { resolveStrictAudioSource } from '../media/resolveSafeAudioSource.ts';
import { AudioTranslateError } from './errors.ts';
import type { ParsedAudioTranslateRequest } from './schema.ts';

export interface AudioTranslateServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
}

interface TextCompleteSeam {
  execute(req: { system?: string; prompt: string; signal?: AbortSignal }): Promise<{ text?: string }>;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

export function buildAudioTranslationMessages(
  sourceText: string,
  detectedLanguage: string | undefined,
  targetLanguage: string,
  format: AudioTranslateFormat,
): { system: string; prompt: string } {
  const targetLabel = `${getDubbingLanguageLabel(targetLanguage, 'en')} (${getDubbingLanguageLabel(targetLanguage, 'zh')})`;
  const srtRule = format === 'srt'
    ? 'Preserve all SRT sequence numbers and exact timestamp lines unchanged. Translate only the subtitle text lines.'
    : 'Translate naturally into clean spoken/written prose without timestamps or commentary.';
  const system = [
    'You are a professional audio transcript translator.',
    srtRule,
    'Return ONLY a valid JSON object matching {"translation":"<translated text>"}.',
    'Do not include markdown fences, notes, or extra keys.',
  ].join(' ');
  const prompt = [
    `Source language: ${detectedLanguage || 'auto-detected'}`,
    `Target language: ${targetLanguage} - ${targetLabel}`,
    `Output format: ${format}`,
    'Source content:',
    sourceText,
  ].join('\n');
  return { system, prompt };
}

/**
 * Strictly validate translated JSON output. Never silently falls back to sourceText.
 */
export function parseAudioTranslationResponse(rawText: string): string {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new AudioTranslateError('translation-failed', '翻译服务未返回有效译文', 502);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(rawText));
  } catch {
    throw new AudioTranslateError('translation-failed', '翻译结果格式无效，无法解析译文', 502);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AudioTranslateError('translation-failed', '翻译结果格式无效，无法解析译文', 502);
  }
  const translated = (parsed as { translation?: unknown }).translation;
  if (typeof translated !== 'string' || !translated.trim()) {
    throw new AudioTranslateError('translation-failed', '翻译结果缺少有效译文字段', 502);
  }
  return translated.trim();
}

export function createAudioTranslateService(deps: AudioTranslateServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedAudioTranslateRequest,
    signal?: AbortSignal,
  ): Promise<AudioTranslateResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new AudioTranslateError('invalid-id', '工作区标识无效', 400);
    }
    const workspace = deps.store.get(workspaceId);

    // Fail fast on BOTH required seams before reading or calling either.
    const speechToText = deps.getSeam?.('speechToText') as SpeechToTextSeam | undefined;
    if (!speechToText || typeof speechToText !== 'object' || typeof speechToText.execute !== 'function') {
      throw new AudioTranslateError('needs-provider', '语音转写服务未注入，请启用中枢 speechToText 服务', 503);
    }
    const textComplete = deps.getSeam?.('textComplete') as TextCompleteSeam | undefined;
    if (!textComplete || typeof textComplete !== 'object' || typeof textComplete.execute !== 'function') {
      throw new AudioTranslateError('needs-provider', '文本翻译服务未注入，请启用中枢 textComplete 服务', 503);
    }

    const resolved = await resolveStrictAudioSource(
      deps,
      workspaceId,
      input.nodeId,
      input.audioPath,
      workspace,
      signal,
    );
    if (!resolved.ok) {
      throw new AudioTranslateError(resolved.code, resolved.message, resolved.status);
    }

    signal?.throwIfAborted();
    const sttFormat = input.format === 'srt' ? 'srt' : 'verbose_json';
    const sttResult = await speechToText.execute({
      model: input.model,
      audio: resolved.pathOrUrl,
      response_format: sttFormat,
      ...(input.sourceLanguage ? { language: input.sourceLanguage } : {}),
      ...(signal ? { signal } : {}),
    });

    signal?.throwIfAborted();
    if (sttResult?.mode !== 'live' || typeof sttResult.text !== 'string') {
      throw new AudioTranslateError('transcribe-failed', '语音转写服务未返回有效结果', 502);
    }
    const sourceText = sttResult.text.trim();
    if (!sourceText) {
      throw new AudioTranslateError('empty-transcript', '未识别到有效语音内容', 422);
    }

    const detectedLanguage =
      typeof sttResult.language === 'string' && sttResult.language.trim()
        ? sttResult.language.trim()
        : input.sourceLanguage;
    const duration =
      typeof sttResult.duration === 'number' && Number.isFinite(sttResult.duration) && sttResult.duration >= 0
        ? sttResult.duration
        : undefined;

    const { system, prompt } = buildAudioTranslationMessages(
      sourceText,
      detectedLanguage,
      input.targetLanguage,
      input.format,
    );
    const llmResult = await textComplete.execute({ system, prompt, ...(signal ? { signal } : {}) });
    signal?.throwIfAborted();
    const translatedText = parseAudioTranslationResponse(llmResult?.text ?? '');

    return {
      text: translatedText,
      sourceText,
      ...(detectedLanguage ? { detectedLanguage } : {}),
      targetLanguage: input.targetLanguage,
      format: input.format,
      model: typeof sttResult.model === 'string' && sttResult.model.trim()
        ? sttResult.model.trim()
        : input.model,
      ...(duration !== undefined ? { duration } : {}),
    };
  };
}
