/**
 * Slotted Prompt Template Parser & Validator (Issue #710).
 *
 * Pure functions shared across UI (`ConfigPanel` / `PromptTokenEditor`),
 * canvas & execution readiness (`inputAssignment` / `executionReadiness`),
 * and multimodal execution compilation (`multimodalCompiler` / `materialGatewayExecutor`).
 */

export type SlottedMediaType = 'image' | 'video' | 'audio';

export const MOCK_PROMPT_SENTINEL = '【mock 生成结果】';

const LEGACY_PROMPT_REF_RE = /@ref\[([^:]+):([^:]+):([^\]]+)\]/g;
const SLOTTED_REF_RE = /(?<![A-Za-z0-9._%+-])[@＠](图片|图|视频|音频|image|img|video|vid|audio)(\d+)(?![A-Za-z0-9_])/gi;
const PLACEHOLDER_RE = /【([^【】\n]*)】/g;

export interface AssignedMediaSlotRef {
  mediaType: SlottedMediaType;
  /** 1-based ordinal within this mediaType (e.g. @图片1 => 1, @视频1 => 1). */
  index: number;
  /** 1-based left-to-right ordinal across all assigned media slots (e.g. 图片 1, 视频 2, 视频 3). */
  globalIndex?: number;
  slotName?: string;
  role?: string;
  sourceNodeId?: string;
  edgeId?: string;
  label?: string;
  url?: string;
  mimeType?: string;
  availability?: 'ready' | 'waiting' | 'unavailable';
}

export interface SlottedPromptRefToken {
  kind: 'slot_ref';
  raw: string;
  canonicalTag: string;
  mediaType: SlottedMediaType;
  /** 1-based ordinal parsed from the prompt (0 indicates invalid index). */
  index: number;
  start: number;
  end: number;
}

export interface SlottedPromptPlaceholderToken {
  kind: 'placeholder';
  raw: string;
  hint: string;
  start: number;
  end: number;
}

export type SlottedPromptErrorCode =
  | 'prompt_placeholder_unfilled'
  | 'prompt_slot_out_of_range';

export type SlottedPromptWarningCode = 'prompt_slot_order_mismatch';

export type SlottedPromptIssueCode =
  | SlottedPromptErrorCode
  | SlottedPromptWarningCode;

export interface SlottedPromptIssue<TCode extends SlottedPromptIssueCode = SlottedPromptIssueCode> {
  code: TCode;
  severity: TCode extends SlottedPromptErrorCode ? 'error' : 'warning';
  raw: string;
  mediaType?: SlottedMediaType;
  slotIndex?: number;
  availableCount?: number;
  start: number;
  end: number;
  message: string;
  messageEn: string;
}

export interface SlottedPromptRefBinding {
  token: SlottedPromptRefToken;
  bound: AssignedMediaSlotRef | null;
  status: 'ok' | 'missing' | 'invalid_index';
}

export interface SlottedPromptValidationOptions {
  /** Skip upstream mock sentinel marker `【mock 生成结果】`. */
  ignoreMockSentinel?: boolean;
}

export interface SlottedPromptValidationResult {
  valid: boolean;
  hasTemplateSyntax: boolean;
  refs: SlottedPromptRefToken[];
  placeholders: SlottedPromptPlaceholderToken[];
  bindings: SlottedPromptRefBinding[];
  errors: Array<SlottedPromptIssue<SlottedPromptErrorCode>>;
  warnings: Array<SlottedPromptIssue<SlottedPromptWarningCode>>;
}

export interface CollectAssignedMediaInput {
  type?: string;
  materialType?: string;
  slot?: string;
  targetSlot?: string;
  role?: string;
  sourceNodeId?: string;
  edgeId?: string;
  label?: string;
  sourceLabel?: string;
  url?: string;
  pathOrUrl?: string;
  mediaUrl?: string;
  mimeType?: string;
  availability?: 'ready' | 'waiting' | 'unavailable';
}

export function isSlottedMediaType(type: unknown): type is SlottedMediaType {
  return type === 'image' || type === 'video' || type === 'audio';
}

export function mediaTypeZhLabel(mediaType: SlottedMediaType): string {
  switch (mediaType) {
    case 'image':
      return '图片';
    case 'video':
      return '视频';
    case 'audio':
      return '音频';
  }
}

export function mediaTypeEnLabel(mediaType: SlottedMediaType): string {
  return mediaType;
}

export function slotNameForMediaType(mediaType: SlottedMediaType): string {
  switch (mediaType) {
    case 'image':
      return 'reference_images';
    case 'video':
      return 'reference_videos';
    case 'audio':
      return 'reference_audios';
  }
}

function prefixToMediaType(prefix: string): { mediaType: SlottedMediaType; zh: boolean } {
  const lower = prefix.toLowerCase();
  if (lower === '视频') return { mediaType: 'video', zh: true };
  if (lower === '音频') return { mediaType: 'audio', zh: true };
  if (lower === '图片' || lower === '图') return { mediaType: 'image', zh: true };
  if (lower === 'video' || lower === 'vid') return { mediaType: 'video', zh: false };
  if (lower === 'audio') return { mediaType: 'audio', zh: false };
  return { mediaType: 'image', zh: false };
}

function canonicalTagFor(mediaType: SlottedMediaType, index: number, zh: boolean): string {
  if (zh) return `@${mediaTypeZhLabel(mediaType)}${index}`;
  return `@${mediaType}${index}`;
}

/** Return [start, end) ranges for existing `@ref[id:slot:label]` tokens so slotted scanners never match inside labels. */
export function findLegacyPromptRefRanges(prompt: string): Array<[number, number]> {
  if (!prompt) return [];
  const ranges: Array<[number, number]> = [];
  LEGACY_PROMPT_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  while ((match = LEGACY_PROMPT_REF_RE.exec(prompt)) !== null) {
    ranges.push([match.index, LEGACY_PROMPT_REF_RE.lastIndex]);
  }
  return ranges;
}

function overlapsRange(ranges: readonly [number, number][], start: number, end: number): boolean {
  for (const [rStart, rEnd] of ranges) {
    if (start < rEnd && end > rStart) return true;
  }
  return false;
}

/** Parse slotted references (`@图片1`/`@视频1`/`@音频1`/`@image1`) and unfilled `【...】` placeholders. */
export function parseSlottedPromptTemplate(
  prompt: string,
  options?: SlottedPromptValidationOptions,
): {
  refs: SlottedPromptRefToken[];
  placeholders: SlottedPromptPlaceholderToken[];
} {
  if (!prompt || typeof prompt !== 'string') {
    return { refs: [], placeholders: [] };
  }

  const protectedRanges = findLegacyPromptRefRanges(prompt);
  const refs: SlottedPromptRefToken[] = [];
  const placeholders: SlottedPromptPlaceholderToken[] = [];

  SLOTTED_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  while ((match = SLOTTED_REF_RE.exec(prompt)) !== null) {
    const start = match.index;
    const end = SLOTTED_REF_RE.lastIndex;
    if (overlapsRange(protectedRanges, start, end)) continue;
    const raw = match[0] ?? '';
    const prefix = match[1] ?? '图片';
    const digits = match[2] ?? '0';
    const { mediaType, zh } = prefixToMediaType(prefix);
    const parsedIndex = Number.parseInt(digits, 10);
    const index = Number.isSafeInteger(parsedIndex) ? parsedIndex : 0;
    refs.push({
      kind: 'slot_ref',
      raw,
      canonicalTag: canonicalTagFor(mediaType, index, zh),
      mediaType,
      index,
      start,
      end,
    });
  }

  PLACEHOLDER_RE.lastIndex = 0;
  while ((match = PLACEHOLDER_RE.exec(prompt)) !== null) {
    const start = match.index;
    const end = PLACEHOLDER_RE.lastIndex;
    if (overlapsRange(protectedRanges, start, end)) continue;
    const raw = match[0] ?? '';
    if (options?.ignoreMockSentinel && raw === MOCK_PROMPT_SENTINEL) continue;
    placeholders.push({
      kind: 'placeholder',
      raw,
      hint: (match[1] ?? '').trim(),
      start,
      end,
    });
  }

  return { refs, placeholders };
}

/** Build ordered 1-based modality-scoped reference list from resolved media slot inputs. */
export function collectAssignedMediaSlotRefs(
  items: readonly CollectAssignedMediaInput[],
): AssignedMediaSlotRef[] {
  const counts: Record<SlottedMediaType, number> = { image: 0, video: 0, audio: 0 };
  const result: AssignedMediaSlotRef[] = [];

  for (const item of items) {
    const mediaType = item.type ?? item.materialType;
    if (!isSlottedMediaType(mediaType)) continue;
    const nextIndex = counts[mediaType] + 1;
    counts[mediaType] = nextIndex;
    const url = item.pathOrUrl ?? item.mediaUrl ?? item.url;
    result.push({
      mediaType,
      index: nextIndex,
      globalIndex: result.length + 1,
      ...(item.targetSlot || item.slot ? { slotName: item.targetSlot ?? item.slot } : {}),
      ...(item.role ? { role: item.role } : {}),
      ...(item.sourceNodeId ? { sourceNodeId: item.sourceNodeId } : {}),
      ...(item.edgeId ? { edgeId: item.edgeId } : {}),
      ...(item.label || item.sourceLabel ? { label: item.label || item.sourceLabel } : {}),
      ...(url ? { url } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
      ...(item.availability ? { availability: item.availability } : {}),
    });
  }

  return result;
}

/** Format a template validation issue into localized user-facing copy. */
export function formatSlottedPromptIssue(
  issue: Pick<SlottedPromptIssue, 'message' | 'messageEn'>,
  locale: 'zh' | 'en' = 'zh',
): string {
  return locale === 'en' ? issue.messageEn : issue.message;
}

/** Validate slotted prompt placeholders, modality counts, and reference order against assigned inputs. */
export function validateSlottedPromptTemplate(
  prompt: string,
  assignedMedia: readonly AssignedMediaSlotRef[],
  options?: SlottedPromptValidationOptions,
): SlottedPromptValidationResult {
  const { refs, placeholders } = parseSlottedPromptTemplate(prompt, options);
  const byType: Record<SlottedMediaType, AssignedMediaSlotRef[]> = {
    image: [],
    video: [],
    audio: [],
  };

  for (const item of assignedMedia) {
    if (isSlottedMediaType(item.mediaType)) {
      byType[item.mediaType].push(item);
    }
  }

  const errors: Array<SlottedPromptIssue<SlottedPromptErrorCode>> = [];
  const warnings: Array<SlottedPromptIssue<SlottedPromptWarningCode>> = [];
  const bindings: SlottedPromptRefBinding[] = [];

  for (const placeholder of placeholders) {
    errors.push({
      code: 'prompt_placeholder_unfilled',
      severity: 'error',
      raw: placeholder.raw,
      start: placeholder.start,
      end: placeholder.end,
      message: placeholder.hint
        ? `提示词中存在未填写占位符 ${placeholder.raw}，请填写或移除后再生成`
        : '提示词中存在未填写占位符【】，请填写或移除后再生成',
      messageEn: placeholder.hint
        ? `Prompt still contains unfilled placeholder ${placeholder.raw}; fill or remove it before generating`
        : 'Prompt still contains an unfilled 【】 placeholder; fill or remove it before generating',
    });
  }

  const seenSequenceByType: Record<SlottedMediaType, SlottedPromptRefToken[]> = {
    image: [],
    video: [],
    audio: [],
  };

  for (const ref of refs) {
    const candidates = byType[ref.mediaType];
    const availableCount = candidates.length;
    const typeZh = mediaTypeZhLabel(ref.mediaType);
    const typeEn = mediaTypeEnLabel(ref.mediaType);

    if (ref.index < 1) {
      bindings.push({ token: ref, bound: null, status: 'invalid_index' });
      errors.push({
        code: 'prompt_slot_out_of_range',
        severity: 'error',
        raw: ref.raw,
        mediaType: ref.mediaType,
        slotIndex: ref.index,
        availableCount,
        start: ref.start,
        end: ref.end,
        message: `引用 ${ref.raw} 序号无效，${typeZh}参考序号从 1 开始`,
        messageEn: `Reference ${ref.raw} has an invalid index; ${typeEn} slots are 1-based`,
      });
      continue;
    }

    if (ref.index > availableCount) {
      bindings.push({ token: ref, bound: null, status: 'missing' });
      errors.push({
        code: 'prompt_slot_out_of_range',
        severity: 'error',
        raw: ref.raw,
        mediaType: ref.mediaType,
        slotIndex: ref.index,
        availableCount,
        start: ref.start,
        end: ref.end,
        message: availableCount === 0
          ? `提示词引用了 ${ref.raw}，但当前未连接参考${typeZh}`
          : `提示词引用了 ${ref.raw}，但当前仅连接 ${availableCount} 个参考${typeZh}`,
        messageEn: availableCount === 0
          ? `Prompt references ${ref.raw}, but no ${typeEn} reference is connected`
          : `Prompt references ${ref.raw}, but only ${availableCount} ${typeEn} reference(s) are connected`,
      });
      continue;
    }

    const bound = candidates[ref.index - 1] ?? null;
    bindings.push({ token: ref, bound, status: bound ? 'ok' : 'missing' });

    const seenList = seenSequenceByType[ref.mediaType];
    if (!seenList.some((existing) => existing.index === ref.index)) {
      seenList.push(ref);
    }
  }

  for (const mediaType of ['image', 'video', 'audio'] as const) {
    const seq = seenSequenceByType[mediaType];
    if (seq.length === 0) continue;
    const availableCount = byType[mediaType].length;
    const typeZh = mediaTypeZhLabel(mediaType);
    const typeEn = mediaTypeEnLabel(mediaType);

    let invertedPair: [SlottedPromptRefToken, SlottedPromptRefToken] | null = null;
    for (let i = 1; i < seq.length; i += 1) {
      const prev = seq[i - 1]!;
      const curr = seq[i]!;
      if (curr.index < prev.index) {
        invertedPair = [prev, curr];
        break;
      }
    }

    if (invertedPair) {
      const [firstRef, secondRef] = invertedPair;
      warnings.push({
        code: 'prompt_slot_order_mismatch',
        severity: 'warning',
        raw: secondRef.raw,
        mediaType,
        slotIndex: secondRef.index,
        availableCount,
        start: secondRef.start,
        end: secondRef.end,
        message: `参考${typeZh}引用顺序为 ${firstRef.canonicalTag} → ${secondRef.canonicalTag}，与当前槽位顺序不一致，请确认是否符合预期`,
        messageEn: `${typeEn} references appear as ${firstRef.canonicalTag} before ${secondRef.canonicalTag}, which differs from the assigned slot order`,
      });
      continue;
    }

    if (availableCount > 1) {
      const referencedSet = new Set(seq.map((item) => item.index));
      const maxReferenced = Math.max(...seq.map((item) => item.index));
      const skippedIndex = Array.from({ length: maxReferenced - 1 }, (_, idx) => idx + 1)
        .find((idx) => !referencedSet.has(idx));
      if (skippedIndex !== undefined) {
        const anchor = seq[0]!;
        warnings.push({
          code: 'prompt_slot_order_mismatch',
          severity: 'warning',
          raw: anchor.raw,
          mediaType,
          slotIndex: anchor.index,
          availableCount,
          start: anchor.start,
          end: anchor.end,
          message: `当前已连接 ${availableCount} 个参考${typeZh}，但提示词跳过了 @${typeZh}${skippedIndex}，请确认槽位顺序是否正确`,
          messageEn: `${availableCount} ${typeEn} references are connected, but the prompt skips @${typeEn}${skippedIndex}; verify slot ordering`,
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    hasTemplateSyntax: refs.length > 0 || placeholders.length > 0,
    refs,
    placeholders,
    bindings,
    errors,
    warnings,
  };
}
