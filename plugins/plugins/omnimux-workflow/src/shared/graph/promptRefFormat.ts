import type { MaterialType } from '../canvasTypes.ts';
import type { PromptReferenceToken } from './slotContractTypes.ts';

export type PromptRefLocale = 'zh' | 'en';
export type NumberedMediaType = 'image' | 'video' | 'audio';

export interface PromptRefResolveEntry {
  nodeId: string;
  materialType?: MaterialType;
  slotIndex?: number;
}

const PROMPT_REF_TOKEN_RE = /@ref\[([^:]+):([^:]+):([^\]]+)\]/g;

export function isNumberedMediaType(type: MaterialType | string | undefined): type is NumberedMediaType {
  return type === 'image' || type === 'video' || type === 'audio';
}

export function mediaTypeDisplayNoun(type: NumberedMediaType, locale: PromptRefLocale = 'zh'): string {
  if (locale === 'en') {
    if (type === 'video') return 'Video';
    if (type === 'audio') return 'Audio';
    return 'Image';
  }
  if (type === 'video') return '视频';
  if (type === 'audio') return '音频';
  return '图片';
}

export function inferPromptRefMaterialType(fileName: string, slotIndex?: number): MaterialType {
  if (slotIndex === -1) return 'text';
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'avif'].includes(ext)) {
    return 'image';
  }
  if (['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'].includes(ext)) {
    return 'video';
  }
  if (['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'].includes(ext)) {
    return 'audio';
  }
  if (['json', 'jsonl'].includes(ext)) {
    return 'document';
  }
  return 'image';
}

/**
 * Format a prompt token into its visible capsule label.
 * Media references render as numbered modality names ("图片 1" / "视频 1" / "音频 1");
 * text/document references preserve their node label.
 */
export function formatPromptTokenDisplayLabel(
  token: Pick<PromptReferenceToken, 'materialType' | 'slotIndex' | 'label'>,
  locale: PromptRefLocale = 'zh',
): string {
  if (isNumberedMediaType(token.materialType)) {
    const noun = mediaTypeDisplayNoun(token.materialType, locale);
    if (Number.isInteger(token.slotIndex) && token.slotIndex >= 0) {
      return `${noun} ${token.slotIndex + 1}`;
    }
    return noun;
  }
  return token.label;
}

/** Hover title keeping original asset name without middle-dot separators. */
export function formatPromptTokenTitle(
  token: Pick<PromptReferenceToken, 'materialType' | 'slotIndex' | 'label'>,
  locale: PromptRefLocale = 'zh',
): string {
  const display = formatPromptTokenDisplayLabel(token, locale);
  const rawLabel = token.label?.trim();
  if (rawLabel && rawLabel !== display) {
    return `${display} (${rawLabel})`;
  }
  return display;
}

/** Replace all `@ref[nodeId:slotIndex:label]` tokens with their current visible display text. */
export function formatPromptWithDisplayTokens(
  markdown: string,
  options?: {
    references?: readonly PromptRefResolveEntry[];
    locale?: PromptRefLocale;
  },
): string {
  if (!markdown) return '';
  const locale = options?.locale ?? 'zh';
  const references = options?.references ?? [];
  PROMPT_REF_TOKEN_RE.lastIndex = 0;
  return markdown.replace(
    PROMPT_REF_TOKEN_RE,
    (_raw, nodeId: string, slotIndexStr: string, label: string) => {
      const parsedSlotIndex = Number.parseInt(slotIndexStr, 10);
      const fallbackIndex = Number.isNaN(parsedSlotIndex) ? -2 : parsedSlotIndex;
      const matched = references.find((entry) => entry.nodeId === nodeId);
      const materialType = matched?.materialType ?? inferPromptRefMaterialType(label, fallbackIndex);
      const slotIndex = materialType === 'text'
        ? -1
        : (matched && typeof matched.slotIndex === 'number' && matched.slotIndex >= 0
            ? matched.slotIndex
            : fallbackIndex);
      return formatPromptTokenDisplayLabel({ materialType, slotIndex, label }, locale);
    },
  );
}

/** Measure visible character count (Unicode code points) matching input display and compiled prompt. */
export function measurePromptDisplayLength(
  markdown: string,
  options?: {
    references?: readonly PromptRefResolveEntry[];
    locale?: PromptRefLocale;
  },
): number {
  if (!markdown) return 0;
  return Array.from(formatPromptWithDisplayTokens(markdown, options)).length;
}
