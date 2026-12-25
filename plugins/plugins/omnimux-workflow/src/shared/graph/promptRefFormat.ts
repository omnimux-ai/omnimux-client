import type { MaterialType } from '../canvasTypes.ts';
import type { PromptReferenceToken } from './slotContractTypes.ts';

export type PromptRefLocale = 'zh' | 'en';
export type NumberedMediaType = 'image' | 'video' | 'audio';
export type SlottedRefKind = 'image' | 'video' | 'audio' | 'text' | 'any';

export interface PromptRefResolveEntry {
  nodeId: string;
  materialType?: MaterialType;
  slotIndex?: number;
}

export interface ParsedSlottedMediaRef {
  raw: string;
  kind: SlottedRefKind;
  /** 1-based parsed integer (0 indicates invalid index). */
  index: number;
  start: number;
  end: number;
  canonicalTag: string;
}

export interface SlottedRefCandidate {
  nodeId?: string;
  materialType?: MaterialType | string;
  /** 0-based visual left-to-right media ordinal (or -1 for text). */
  slotIndex?: number;
  label?: string;
  mediaUrl?: string;
}

const PROMPT_REF_TOKEN_RE = /@ref\[([^:]+):([^:]+):([^\]]+)\]/g;

/**
 * Matches common media/text reference syntaxes (case-insensitive, half/full-width `@`, optional single space):
 * - image: @图片1 / @图1 / @参考图片1 / @参考图1 / @image1 / @img1 / @pic1 / @picture1 / @photo1
 * - video: @视频1 / @参考视频1 / @影片1 / @video1 / @vid1 / @clip1
 * - audio: @音频1 / @参考音频1 / @声音1 / @音乐1 / @audio1 / @aud1 / @sound1 / @music1
 * - text:  @文本1 / @文字1 / @text1 / @txt1
 * - any:   @素材1 / @参考1 / @媒体1 / @asset1 / @media1 / @ref1
 *
 * Longer prefixes precede shorter ones. `@ref[nodeId:slot:label]` ranges are excluded first.
 */
const SLOTTED_MEDIA_REF_RE = /(?<![A-Za-z0-9._%+-])[@＠](参考图片|参考图|图片|图|参考视频|视频|影片|参考音频|音频|声音|音乐|文本|文字|素材|参考|媒体|picture|photo|image|img|pic|video|vid|clip|audio|aud|sound|music|text|txt|asset|media|ref)(?:\s?)(\d+)(?![A-Za-z0-9_])/gi;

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

/** Return [start, end) ranges for existing `@ref[id:slot:label]` tokens so slotted scanners never match inside labels. */
export function findLegacyPromptRefRanges(prompt: string): Array<[number, number]> {
  if (!prompt) return [];
  const ranges: Array<[number, number]> = [];
  PROMPT_REF_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  while ((match = PROMPT_REF_TOKEN_RE.exec(prompt)) !== null) {
    ranges.push([match.index, PROMPT_REF_TOKEN_RE.lastIndex]);
  }
  return ranges;
}

function overlapsRange(ranges: readonly [number, number][], start: number, end: number): boolean {
  for (const [rStart, rEnd] of ranges) {
    if (start < rEnd && end > rStart) return true;
  }
  return false;
}

function prefixToSlottedKind(prefix: string): { kind: SlottedRefKind; zh: boolean } {
  const lower = prefix.toLowerCase();
  if (lower === '参考图片' || lower === '参考图' || lower === '图片' || lower === '图') {
    return { kind: 'image', zh: true };
  }
  if (lower === '参考视频' || lower === '视频' || lower === '影片') {
    return { kind: 'video', zh: true };
  }
  if (lower === '参考音频' || lower === '音频' || lower === '声音' || lower === '音乐') {
    return { kind: 'audio', zh: true };
  }
  if (lower === '文本' || lower === '文字') {
    return { kind: 'text', zh: true };
  }
  if (lower === '素材' || lower === '参考' || lower === '媒体') {
    return { kind: 'any', zh: true };
  }
  if (lower === 'video' || lower === 'vid' || lower === 'clip') {
    return { kind: 'video', zh: false };
  }
  if (lower === 'audio' || lower === 'aud' || lower === 'sound' || lower === 'music') {
    return { kind: 'audio', zh: false };
  }
  if (lower === 'text' || lower === 'txt') {
    return { kind: 'text', zh: false };
  }
  if (lower === 'asset' || lower === 'media' || lower === 'ref') {
    return { kind: 'any', zh: false };
  }
  return { kind: 'image', zh: false };
}

function canonicalSlottedTag(kind: SlottedRefKind, index: number, zh: boolean): string {
  if (zh) {
    if (kind === 'video') return `@视频${index}`;
    if (kind === 'audio') return `@音频${index}`;
    if (kind === 'text') return `@文本${index}`;
    if (kind === 'any') return `@素材${index}`;
    return `@图片${index}`;
  }
  if (kind === 'any') return `@asset${index}`;
  return `@${kind}${index}`;
}

/** Parse common slotted media/text references while skipping `@ref[...]` interiors and email-like substrings. */
export function parseSlottedMediaRefs(prompt: string): ParsedSlottedMediaRef[] {
  if (!prompt || typeof prompt !== 'string') return [];
  const protectedRanges = findLegacyPromptRefRanges(prompt);
  const refs: ParsedSlottedMediaRef[] = [];

  SLOTTED_MEDIA_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  while ((match = SLOTTED_MEDIA_REF_RE.exec(prompt)) !== null) {
    const start = match.index;
    const end = SLOTTED_MEDIA_REF_RE.lastIndex;
    if (overlapsRange(protectedRanges, start, end)) continue;
    const raw = match[0] ?? '';
    const prefix = match[1] ?? '图片';
    const digits = match[2] ?? '0';
    const { kind, zh } = prefixToSlottedKind(prefix);
    const parsedIndex = Number.parseInt(digits, 10);
    const index = Number.isSafeInteger(parsedIndex) ? parsedIndex : 0;
    refs.push({
      raw,
      kind,
      index,
      start,
      end,
      canonicalTag: canonicalSlottedTag(kind, index, zh),
    });
  }

  return refs;
}

/** Return searchable Chinese and English aliases for a numbered connected media item (used by `@` popover). */
export function slottedRefSearchAliases(materialType: MaterialType | string | undefined, slotIndex: number): string[] {
  if (!isNumberedMediaType(materialType) || !Number.isInteger(slotIndex) || slotIndex < 0) return [];
  const n = slotIndex + 1;
  const base = [`素材${n}`, `参考${n}`, `媒体${n}`, `asset${n}`, `media${n}`, `ref${n}`];
  if (materialType === 'video') {
    return [`视频${n}`, `参考视频${n}`, `影片${n}`, `video${n}`, `vid${n}`, `clip${n}`, ...base];
  }
  if (materialType === 'audio') {
    return [`音频${n}`, `参考音频${n}`, `声音${n}`, `音乐${n}`, `audio${n}`, `aud${n}`, `sound${n}`, `music${n}`, ...base];
  }
  return [`图片${n}`, `图${n}`, `参考图片${n}`, `参考图${n}`, `image${n}`, `img${n}`, `pic${n}`, `picture${n}`, `photo${n}`, ...base];
}

/**
 * Resolve a parsed slotted reference against active connected upstream candidates ONLY.
 *
 * Precedence for `image` / `video` / `audio`:
 * 1. 1-based ordinal within the same modality (in left-to-right visual order).
 * 2. Fallback to left-to-right visual slot badge (`slotIndex + 1 === ref.index`) only when
 *    no smaller same-modality reference exists in the same prompt (prevents `@Image2` in
 *    `[Video 1, Image 2]` from misbinding when the prompt also references `@Image1`).
 */
export function resolveSlottedMediaRef<T extends SlottedRefCandidate>(
  ref: ParsedSlottedMediaRef,
  candidates: readonly T[],
  allRefsInPrompt?: readonly ParsedSlottedMediaRef[],
): T | null {
  if (ref.index < 1 || candidates.length === 0) return null;

  const numberedEntries = candidates
    .map((candidate, inputOrder) => ({ candidate, inputOrder }))
    .filter(({ candidate }) => isNumberedMediaType(candidate.materialType))
    .sort((left, right) => {
      const a = typeof left.candidate.slotIndex === 'number' && left.candidate.slotIndex >= 0
        ? left.candidate.slotIndex
        : Number.MAX_SAFE_INTEGER;
      const b = typeof right.candidate.slotIndex === 'number' && right.candidate.slotIndex >= 0
        ? right.candidate.slotIndex
        : Number.MAX_SAFE_INTEGER;
      return a !== b ? a - b : left.inputOrder - right.inputOrder;
    });
  const numberedMedia = numberedEntries.map(({ candidate }) => candidate);

  if (ref.kind === 'any') {
    return numberedMedia.find((c) => typeof c.slotIndex === 'number' && c.slotIndex + 1 === ref.index)
      ?? numberedMedia[ref.index - 1]
      ?? null;
  }

  if (ref.kind === 'text') {
    // Slotted auto-adaptation binds numbered media slots (image/video/audio) end-to-end across
    // editor, display-length gate, and multimodal compiler; keep @文本1/@text1 verbatim.
    return null;
  }

  const sameModality = numberedMedia.filter((c) => c.materialType === ref.kind);
  const direct = sameModality[ref.index - 1];
  if (direct) return direct;

  const hasSmallerSameModality = Boolean(
    allRefsInPrompt?.some((other) => other.kind === ref.kind && other.index >= 1 && other.index < ref.index),
  );
  if (!hasSmallerSameModality) {
    return numberedMedia.find(
      (c) => c.materialType === ref.kind && typeof c.slotIndex === 'number' && c.slotIndex + 1 === ref.index,
    ) ?? null;
  }

  return null;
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

/** Replace all `@ref[nodeId:slotIndex:label]` and matched slotted references with their visible display text. */
export function formatPromptWithDisplayTokens(
  markdown: string,
  options?: {
    references?: readonly PromptRefResolveEntry[];
    slottedReferences?: readonly SlottedRefCandidate[];
    locale?: PromptRefLocale;
  },
): string {
  if (!markdown) return '';
  const locale = options?.locale ?? 'zh';
  const references = options?.references ?? [];
  const slottedCandidates: readonly SlottedRefCandidate[] = options?.slottedReferences ?? references;

  type ReplaceSpan = { start: number; end: number; replacement: string };
  const spans: ReplaceSpan[] = [];
  const legacyRanges = findLegacyPromptRefRanges(markdown);

  PROMPT_REF_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  while ((match = PROMPT_REF_TOKEN_RE.exec(markdown)) !== null) {
    const nodeId = match[1] ?? '';
    const slotIndexStr = match[2] ?? '';
    const label = match[3] ?? '';
    const parsedSlotIndex = Number.parseInt(slotIndexStr, 10);
    const fallbackIndex = Number.isNaN(parsedSlotIndex) ? -2 : parsedSlotIndex;
    const matched = references.find((entry) => entry.nodeId === nodeId);
    const materialType = matched?.materialType ?? inferPromptRefMaterialType(label, fallbackIndex);
    const slotIndex = materialType === 'text'
      ? -1
      : (matched && typeof matched.slotIndex === 'number' && matched.slotIndex >= 0
          ? matched.slotIndex
          : fallbackIndex);
    spans.push({
      start: match.index,
      end: PROMPT_REF_TOKEN_RE.lastIndex,
      replacement: formatPromptTokenDisplayLabel({ materialType, slotIndex, label }, locale),
    });
  }

  if (slottedCandidates.length > 0) {
    const slottedRefs = parseSlottedMediaRefs(markdown);
    for (const ref of slottedRefs) {
      if (overlapsRange(legacyRanges, ref.start, ref.end)) continue;
      const resolved = resolveSlottedMediaRef(ref, slottedCandidates, slottedRefs);
      if (!resolved) continue;
      const materialType = (resolved.materialType ?? (ref.kind === 'any' ? 'image' : ref.kind)) as MaterialType;
      const slotIndex = materialType === 'text'
        ? -1
        : (typeof resolved.slotIndex === 'number' && resolved.slotIndex >= 0
            ? resolved.slotIndex
            : ref.index - 1);
      spans.push({
        start: ref.start,
        end: ref.end,
        replacement: formatPromptTokenDisplayLabel({ materialType, slotIndex, label: resolved.label ?? ref.raw }, locale),
      });
    }
  }

  if (spans.length === 0) return markdown;
  spans.sort((left, right) => left.start - right.start);

  let output = '';
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) continue;
    output += markdown.slice(cursor, span.start) + span.replacement;
    cursor = span.end;
  }
  output += markdown.slice(cursor);
  return output;
}

/** Measure visible character count (Unicode code points) matching input display and compiled prompt. */
export function measurePromptDisplayLength(
  markdown: string,
  options?: {
    references?: readonly PromptRefResolveEntry[];
    slottedReferences?: readonly SlottedRefCandidate[];
    locale?: PromptRefLocale;
  },
): number {
  if (!markdown) return 0;
  return Array.from(formatPromptWithDisplayTokens(markdown, options)).length;
}
