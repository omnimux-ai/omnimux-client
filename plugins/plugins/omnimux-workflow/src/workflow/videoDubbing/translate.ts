import {
  DUBBING_MAX_TEXT_LENGTH,
  getDubbingLanguageLabel,
} from '../../shared/videoTools/videoDubbingContract.ts';
import { VideoDubbingError } from './errors.ts';

export function buildDubTranslationMessages(
  sourceText: string,
  detectedLanguage: string | undefined,
  targetLangs: readonly string[],
  durationSeconds: number,
): { system: string; prompt: string } {
  const langLines = targetLangs
    .map((code) => `- "${code}": ${getDubbingLanguageLabel(code, 'en')} (${getDubbingLanguageLabel(code, 'zh')})`)
    .join('\n');
  const system = [
    'You are a professional video dubbing script translator.',
    'Translate spoken narration naturally so each version can be read aloud within the given video duration.',
    'Return ONLY a valid JSON object matching {"translations":{"<code>":"<spoken dubbing script>"}}.',
    'Do not include markdown fences, comments, timestamps, speaker tags, or stage directions.',
  ].join(' ');
  const prompt = [
    `Source language: ${detectedLanguage || 'auto-detected'}`,
    `Target spoken duration budget: approximately ${Math.max(1, Math.round(durationSeconds * 10) / 10)} seconds.`,
    'Target languages:',
    langLines,
    'Source transcript:',
    sourceText,
  ].join('\n');
  return { system, prompt };
}

function stripJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) return trimmed.slice(start, end + 1);
  return trimmed;
}

/**
 * Strictly validate that every requested target language has a non-empty
 * translated dubbing script. Never silently falls back to the source transcript.
 */
export function parseDubTranslationResponse(
  rawText: string,
  targetLangs: readonly string[],
): Record<string, string> {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new VideoDubbingError('translation-failed', '翻译服务未返回有效译文', 502, {
      code: 'empty-response',
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonFences(rawText));
  } catch {
    throw new VideoDubbingError('translation-failed', '翻译结果格式无效，无法解析译文', 502, {
      code: 'invalid-json',
    });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new VideoDubbingError('translation-failed', '翻译结果格式无效，无法解析译文', 502, {
      code: 'invalid-shape',
    });
  }
  const container = (parsed as { translations?: unknown }).translations;
  if (!container || typeof container !== 'object' || Array.isArray(container)) {
    throw new VideoDubbingError('translation-failed', '翻译结果缺少译文字段', 502, {
      code: 'missing-translations',
    });
  }
  const map = container as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const code of targetLangs) {
    const value = map[code];
    if (typeof value !== 'string' || !value.trim()) {
      throw new VideoDubbingError('translation-failed', `翻译结果缺少目标语种译文: ${code}`, 502, {
        code: 'missing-language',
      });
    }
    out[code] = value.trim().slice(0, DUBBING_MAX_TEXT_LENGTH);
  }
  return out;
}
