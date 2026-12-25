/**
 * Prompt Token Compiler — Markdown 与 Token 胶囊双向解析器 (Issue #714 / #1192).
 *
 * 支持两类原子引用：
 * 1. node-ref: `@ref[nodeId:slotIndex:fileName]`（来自 `@` 菜单 / 点击卡槽）
 * 2. slot-ref: 常见中英文槽位引用（`@Image1` / `@图片1` / `@Video1` / `@音频1` / `@素材1` 等），
 *    仅在匹配到当前节点已连接有效上游（`options.slottedReferences`）时生成胶囊，未匹配保留原文。
 */

import type { MaterialType } from '../../../../shared/graph/materialNode.ts';
import {
  findLegacyPromptRefRanges,
  formatPromptTokenDisplayLabel,
  inferPromptRefMaterialType,
  parseSlottedMediaRefs,
  resolveSlottedMediaRef,
  type PromptRefLocale,
} from '../../../../shared/graph/promptRefFormat.ts';
import type {
  NodeSlotEngineState,
  PromptReferenceToken,
} from '../../../../shared/graph/slotContractTypes.ts';

export const PROMPT_REF_REGEX = /@ref\[([^:]+):([^:]+):([^\]]+)\]/g;

export type PromptTokenKind = 'node-ref' | 'slot-ref';

export type TokenSegment =
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'token';
      tokenKind?: PromptTokenKind;
      token: PromptReferenceToken;
      raw: string;
    };

export interface ParseTokenSegmentsOptions {
  /** Only active connected upstreams of the current node — never unconnected canvas nodes. */
  slottedReferences?: readonly PromptReferenceToken[];
  /** Enable matching common slotted refs (`@Image1`, `@图片1`, `@Video1`, etc.). */
  matchSlottedRefs?: boolean;
}

function appendTextSegment(segments: TokenSegment[], text: string): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last?.type === 'text') {
    last.text += text;
  } else {
    segments.push({ type: 'text', text });
  }
}

/**
 * 将存储的 Markdown 串解析为包含纯文本切片与 Token 胶囊切片的结构化数组。
 */
export function parseMarkdownToTokenSegments(
  markdown: string,
  slotState?: NodeSlotEngineState,
  references: PromptReferenceToken[] = [],
  options?: ParseTokenSegmentsOptions,
): TokenSegment[] {
  if (!markdown) {
    return [];
  }

  const slottedReferences = options?.matchSlottedRefs ? (options.slottedReferences ?? []) : [];
  const legacyRanges = findLegacyPromptRefRanges(markdown);
  const slottedRefs = slottedReferences.length > 0 ? parseSlottedMediaRefs(markdown) : [];

  type CandidateMatch =
    | {
        kind: 'node-ref';
        start: number;
        end: number;
        raw: string;
        nodeId: string;
        slotIndexStr: string;
        label: string;
      }
    | {
        kind: 'slot-ref';
        start: number;
        end: number;
        raw: string;
        ref: (typeof slottedRefs)[number];
      };

  const matches: CandidateMatch[] = [];
  PROMPT_REF_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  while ((match = PROMPT_REF_REGEX.exec(markdown)) !== null) {
    matches.push({
      kind: 'node-ref',
      start: match.index,
      end: PROMPT_REF_REGEX.lastIndex,
      raw: match[0] ?? '',
      nodeId: match[1] ?? '',
      slotIndexStr: match[2] ?? '0',
      label: match[3] ?? '',
    });
  }

  for (const ref of slottedRefs) {
    if (legacyRanges.some(([rStart, rEnd]) => ref.start < rEnd && ref.end > rStart)) continue;
    matches.push({
      kind: 'slot-ref',
      start: ref.start,
      end: ref.end,
      raw: ref.raw,
      ref,
    });
  }

  matches.sort((left, right) => left.start - right.start);

  const segments: TokenSegment[] = [];
  let lastIndex = 0;

  for (const item of matches) {
    if (item.start < lastIndex) continue;

    if (item.start > lastIndex) {
      appendTextSegment(segments, markdown.slice(lastIndex, item.start));
    }

    if (item.kind === 'node-ref') {
      const { raw, nodeId, slotIndexStr, label } = item;
      const parsedSlotIndex = parseInt(slotIndexStr, 10);
      let resolvedSlotIndex = Number.isNaN(parsedSlotIndex) ? -2 : parsedSlotIndex;

      let materialType: MaterialType = inferPromptRefMaterialType(label, resolvedSlotIndex);
      let mediaUrl: string | undefined;

      if (slotState) {
        const activeItem = slotState.activeSlots.find(
          (s) => s.sourceNodeId === nodeId && s.slotIndex === resolvedSlotIndex,
        ) ?? slotState.activeSlots.find((s) => s.sourceNodeId === nodeId);
        if (activeItem) {
          materialType = activeItem.materialType;
          mediaUrl = activeItem.mediaUrl;
          if (materialType === 'text') {
            resolvedSlotIndex = -1;
          } else if (activeItem.slotIndex >= 0) {
            resolvedSlotIndex = activeItem.slotIndex;
          }
        } else {
          const overflowItem = slotState.overflowPool.find(
            (o) => o.sourceNodeId === nodeId,
          );
          if (overflowItem) {
            materialType = overflowItem.materialType;
            mediaUrl = overflowItem.mediaUrl;
          }
        }
      }

      const reference = references.find((ref) => ref.nodeId === nodeId);
      if (reference) {
        materialType = reference.materialType;
        mediaUrl = reference.mediaUrl;
        if (materialType === 'text') {
          resolvedSlotIndex = -1;
        } else if (reference.slotIndex >= 0) {
          resolvedSlotIndex = reference.slotIndex;
        }
      }

      segments.push({
        type: 'token',
        tokenKind: 'node-ref',
        token: {
          raw,
          nodeId,
          slotIndex: resolvedSlotIndex,
          label,
          materialType,
          mediaUrl,
        },
        raw,
      });
    } else {
      const matched = resolveSlottedMediaRef(item.ref, slottedReferences, slottedRefs);
      if (!matched) {
        appendTextSegment(segments, item.raw);
      } else {
        segments.push({
          type: 'token',
          tokenKind: 'slot-ref',
          token: {
            raw: item.raw,
            nodeId: matched.nodeId,
            slotIndex: matched.materialType === 'text' ? -1 : matched.slotIndex,
            label: matched.label,
            materialType: matched.materialType,
            mediaUrl: matched.mediaUrl,
          },
          raw: item.raw,
        });
      }
    }

    lastIndex = item.end;
  }

  if (lastIndex < markdown.length) {
    appendTextSegment(segments, markdown.slice(lastIndex));
  }

  return segments;
}

/**
 * 将切片数组转回标准 Markdown 存储格式。
 */
export function serializeSegmentsToMarkdown(segments: TokenSegment[]): string {
  return segments
    .map((seg) => {
      if (seg.type === 'text') {
        return seg.text;
      }
      return seg.raw || `@ref[${seg.token.nodeId}:${seg.token.slotIndex}:${seg.token.label}]`;
    })
    .join('');
}

/**
 * 计算 Prompt 视觉字数与底层字数。
 * 每个 Token 在视觉计数上支持按 1 字符、原始 Label 长度，或展示标签（如“图片 1”）计数。
 */
export function calculatePromptVisualLength(
  markdown: string,
  options?: {
    countTokenAs?: 'single' | 'label' | 'display';
    locale?: PromptRefLocale;
    slotState?: NodeSlotEngineState;
    references?: PromptReferenceToken[];
    slottedReferences?: readonly PromptReferenceToken[];
    matchSlottedRefs?: boolean;
  },
): { visualLength: number; rawLength: number; tokenCount: number } {
  if (!markdown) {
    return { visualLength: 0, rawLength: 0, tokenCount: 0 };
  }

  const rawLength = markdown.length;
  const segments = parseMarkdownToTokenSegments(
    markdown,
    options?.slotState,
    options?.references ?? [],
    {
      slottedReferences: options?.slottedReferences,
      matchSlottedRefs: options?.matchSlottedRefs,
    },
  );
  let visualLength = 0;
  let tokenCount = 0;
  const countMode = options?.countTokenAs ?? 'single';
  const locale = options?.locale ?? 'zh';

  for (const seg of segments) {
    if (seg.type === 'text') {
      visualLength += countMode === 'display' ? Array.from(seg.text).length : seg.text.length;
    } else {
      tokenCount += 1;
      if (countMode === 'display') {
        visualLength += Array.from(formatPromptTokenDisplayLabel(seg.token, locale)).length;
      } else if (countMode === 'label') {
        visualLength += seg.token.label.length;
      } else {
        visualLength += 1;
      }
    }
  }

  return {
    visualLength,
    rawLength,
    tokenCount,
  };
}

/**
 * 从 Markdown 字符串中提取所有被引用的 Token 对象。
 */
export function extractPromptTokens(
  markdown: string,
  slotState?: NodeSlotEngineState,
  references: PromptReferenceToken[] = [],
  options?: ParseTokenSegmentsOptions,
): PromptReferenceToken[] {
  const segments = parseMarkdownToTokenSegments(markdown, slotState, references, options);
  return segments
    .filter((s): s is TokenSegment & { type: 'token' } => s.type === 'token')
    .map((s) => s.token);
}
