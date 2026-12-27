/**
 * Pure shared contract for image reverse-prompt analysis via Hub `headlessSkill`.
 * Zero Node/React/DOM dependencies so unit tests run directly under node --test.
 */

export const IMAGE_REVERSE_PROMPT_SCHEMA: Record<string, unknown> = Object.freeze({
  type: 'object',
  required: [
    'prompt',
    'subject',
    'composition',
    'lighting',
    'style_tags',
    'negative_hints',
  ],
  additionalProperties: false,
  properties: {
    prompt: { type: 'string', minLength: 1 },
    subject: { type: 'string' },
    composition: { type: 'string' },
    lighting: { type: 'string' },
    style_tags: {
      type: 'array',
      maxItems: 12,
      items: { type: 'string', minLength: 1 },
    },
    negative_hints: { type: 'string' },
  },
});

export interface NormalizedReversePrompt {
  prompt: string;
  subject: string;
  composition: string;
  lighting: string;
  styleTags: string[];
  negativeHints: string;
}

function cleanText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

/**
 * Build concise user input for `workflow-image-reverse-prompt`.
 * Security and methodology rules live in `skills/workflow-image-reverse-prompt/SKILL.md`.
 */
export function buildImageReversePromptInput(input: {
  title?: string;
  locale?: string;
}): string {
  const safeTitle = cleanText(input.title, 120) || '画布图片';
  const langHint = input.locale === 'en'
    ? 'Write prompt descriptions in English.'
    : '请使用清晰自然的中文描述提示词与画面要素（必要时可保留通用摄影或风格术语）。';
  return [
    '任务类型：图片提示词反推（reverse-prompt）',
    `图片标题：${safeTitle}`,
    langHint,
    '请仅依据附带参考图的可见画面内容，严格按输出 Schema 返回结构化 JSON。',
  ].join('\n');
}

/**
 * Normalize and validate structured payload returned by `headlessSkill`.
 * Returns null when the mandatory `prompt` field is missing or empty.
 */
export function normalizeReversePromptResult(data: unknown): NormalizedReversePrompt | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const prompt = cleanText(record.prompt, 4000);
  if (!prompt) return null;

  const subject = cleanText(record.subject, 1000);
  const composition = cleanText(record.composition, 1000);
  const lighting = cleanText(record.lighting, 1000);
  const negativeHints = cleanText(record.negative_hints, 1000);

  const rawTags = Array.isArray(record.style_tags) ? record.style_tags : [];
  const seen = new Set<string>();
  const styleTags: string[] = [];
  for (const tag of rawTags) {
    const cleaned = cleanText(tag, 60);
    if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
    seen.add(cleaned.toLowerCase());
    styleTags.push(cleaned);
    if (styleTags.length >= 12) break;
  }

  return {
    prompt,
    subject,
    composition,
    lighting,
    styleTags,
    negativeHints,
  };
}

/**
 * Format structured reverse-prompt output into clean text for a downstream text node.
 */
export function formatReversePromptNodeText(
  result: NormalizedReversePrompt,
  locale: 'zh' | 'en' = 'zh',
): string {
  const sections: string[] = [result.prompt];
  const meta: string[] = [];
  if (locale === 'en') {
    if (result.subject) meta.push(`Subject: ${result.subject}`);
    if (result.composition) meta.push(`Composition: ${result.composition}`);
    if (result.lighting) meta.push(`Lighting: ${result.lighting}`);
    if (result.styleTags.length > 0) meta.push(`Style tags: ${result.styleTags.join(', ')}`);
    if (result.negativeHints) meta.push(`Negative hints: ${result.negativeHints}`);
  } else {
    if (result.subject) meta.push(`主体：${result.subject}`);
    if (result.composition) meta.push(`构图：${result.composition}`);
    if (result.lighting) meta.push(`光影：${result.lighting}`);
    if (result.styleTags.length > 0) meta.push(`风格标签：${result.styleTags.join('、')}`);
    if (result.negativeHints) meta.push(`负向建议：${result.negativeHints}`);
  }
  if (meta.length > 0) sections.push(meta.join('\n'));
  return sections.join('\n\n');
}
