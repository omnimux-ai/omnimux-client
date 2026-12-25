/**
 * Slotted Prompt Template Parser & Binding Resolver.
 *
 * Shared pure functions across UI (`ConfigPanel` / `PromptTokenEditor`) and
 * multimodal execution compilation (`multimodalCompiler` / `materialGatewayExecutor`).
 *
 * Contract (Issue #1192):
 * - Matches common Chinese/English media and text references against active connected upstreams only.
 * - Unmatched references, out-of-order references, and `【...】` text never emit errors or block generation.
 */

import {
  findLegacyPromptRefRanges,
  parseSlottedMediaRefs,
  resolveSlottedMediaRef,
  type SlottedRefKind,
} from '../graph/promptRefFormat.ts';

export type SlottedMediaType = 'image' | 'video' | 'audio';

export const MOCK_PROMPT_SENTINEL = '【mock 生成结果】';

const PLACEHOLDER_RE = /【([^【】\n]*)】/g;

export { findLegacyPromptRefRanges };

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
  mediaType: SlottedRefKind;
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

function overlapsRange(ranges: readonly [number, number][], start: number, end: number): boolean {
  for (const [rStart, rEnd] of ranges) {
    if (start < rEnd && end > rStart) return true;
  }
  return false;
}

/** Parse slotted media/text references and non-blocking `【...】` spans while skipping `@ref[...]` interiors. */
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
  const refs: SlottedPromptRefToken[] = parseSlottedMediaRefs(prompt).map((parsed) => ({
    kind: 'slot_ref',
    raw: parsed.raw,
    canonicalTag: parsed.canonicalTag,
    mediaType: parsed.kind,
    index: parsed.index,
    start: parsed.start,
    end: parsed.end,
  }));

  const placeholders: SlottedPromptPlaceholderToken[] = [];
  PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null = null;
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

/** Format a template issue into localized user-facing copy. */
export function formatSlottedPromptIssue(
  issue: Pick<SlottedPromptIssue, 'message' | 'messageEn'>,
  locale: 'zh' | 'en' = 'zh',
): string {
  return locale === 'en' ? issue.messageEn : issue.message;
}

/**
 * Resolve slotted prompt references against assigned media without emitting blocking errors or warnings.
 * Unmatched references, out-of-order references, and `【...】` text pass through verbatim.
 */
export function validateSlottedPromptTemplate(
  prompt: string,
  assignedMedia: readonly AssignedMediaSlotRef[],
  options?: SlottedPromptValidationOptions,
): SlottedPromptValidationResult {
  const { refs } = parseSlottedPromptTemplate(prompt, options);
  const parsedForResolve = parseSlottedMediaRefs(prompt);
  const candidates = assignedMedia.map((item) => ({
    assigned: item,
    nodeId: item.sourceNodeId,
    materialType: item.mediaType,
    slotIndex: (item.globalIndex ?? item.index) - 1,
    label: item.label,
    mediaUrl: item.url,
  }));

  const bindings: SlottedPromptRefBinding[] = refs.map((ref, idx) => {
    if (ref.index < 1) {
      return { token: ref, bound: null, status: 'invalid_index' };
    }
    const parsed = parsedForResolve[idx];
    const resolved = parsed ? resolveSlottedMediaRef(parsed, candidates, parsedForResolve) : null;
    if (!resolved) {
      return { token: ref, bound: null, status: 'missing' };
    }
    return { token: ref, bound: resolved.assigned, status: 'ok' };
  });

  return {
    valid: true,
    hasTemplateSyntax: refs.length > 0,
    refs,
    placeholders: [],
    bindings,
    errors: [],
    warnings: [],
  };
}
