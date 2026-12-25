/**
 * Multimodal Compiler — 多模态 Prompt 执行编译网关 (Issue #714 / T05).
 *
 * 核心功能：
 * 1. 使用无歧义正则扫描 rawPrompt 中的全部素材引用：/@ref\[([^:]+):([^:]+):([^\]]+)\]/g
 * 2. 多级素材解析：优先从 upstreamOutputs，其次从 slotState 解析 mediaUrl 及素材类型
 * 3. 针对支持 Interleaved（交错多模态）模型：
 *    将 Prompt 切割为交织数组 interleavedParts（包含 text 与 image_url/video_url/audio_url）
 * 4. 针对传统固定槽位生成模型（Flux, SDXL, Kling, Hailuo 等）：
 *    - cleanedPrompt：将 @ref[...] 替换为与输入框一致的编号短标签（图片 N / 视频 N / 音频 N）
 *    - resolvedReferences：提取规范引用素材列表供 API 打包
 * 5. 容错回退机制：引用的素材丢失或未就绪时，平滑降级为纯文本友好标签，杜绝 fatal crash
 */

import type { MaterialType } from '../../shared/canvasTypes.ts';
import {
  formatPromptTokenDisplayLabel,
  inferPromptRefMaterialType,
  isNumberedMediaType,
} from '../../shared/graph/promptRefFormat.ts';
import type {
  NodeSlotEngineState,
  CompiledExecutionPayload,
  PromptReferenceToken,
} from '../../shared/graph/slotContractTypes.ts';
import {
  validateSlottedPromptTemplate,
  type AssignedMediaSlotRef,
  type SlottedPromptRefToken,
} from '../../shared/validation/promptTemplate.ts';
import { createWorkflowLogger } from './logger.ts';

const logger = createWorkflowLogger('multimodalCompiler');

export const PROMPT_REF_REGEX = /@ref\[([^:]+):([^:]+):([^\]]+)\]/g;

export interface UpstreamOutputItem {
  mediaUrl?: string;
  url?: string;
  path?: string;
  text?: string;
  mimeType?: string;
  mediaAssets?: Array<{
    url?: string;
    path?: string;
    mimeType?: string;
    type?: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface ModelContractOption {
  supportsInterleaved?: boolean;
  category?: string;
  [key: string]: unknown;
}

export interface CompileMultimodalPromptArgs {
  rawPrompt: string;
  slotState?: NodeSlotEngineState;
  assignedReferences?: readonly AssignedMediaSlotRef[];
  ignoreMockSentinel?: boolean;
  upstreamOutputs?:
    | Record<string, UpstreamOutputItem>
    | Map<string, UpstreamOutputItem>
    | Map<string, unknown>;
  modelContract?: ModelContractOption;
}

export interface InterleavedPart {
  type: 'text' | 'image_url' | 'video_url' | 'audio_url' | string;
  text?: string;
  url?: string;
  mediaUrl?: string;
  image_url?: { url: string };
  video_url?: { url: string };
  audio_url?: { url: string };
  mimeType?: string;
  slotIndex?: number;
  sourceNodeId?: string;
  label?: string;
  materialType?: MaterialType;
  [key: string]: unknown;
}

export interface ResolvedReferenceItem {
  role: 'reference';
  type: MaterialType;
  materialType?: MaterialType;
  pathOrUrl: string;
  mediaUrl: string;
  sourceNodeId: string;
  slotIndex: number;
  label: string;
  mimeType?: string;
  [key: string]: unknown;
}

/**
 * 根据文件名后缀或 MIME 类型推断素材类型。
 */
export function inferMaterialType(fileName: string, mimeType?: string): MaterialType {
  if (mimeType) {
    if (mimeType.startsWith('image/')) return 'image';
    if (mimeType.startsWith('video/')) return 'video';
    if (mimeType.startsWith('audio/')) return 'audio';
    if (mimeType.startsWith('text/')) return 'text';
  }
  return inferPromptRefMaterialType(fileName);
}

/**
 * 将引用 Token 格式化为与输入框展示一致的标签（如“图片 1 / 视频 1 / 音频 1”）。
 */
export function formatFriendlyTag(
  materialType: MaterialType | string,
  fileName: string,
  slotIndex?: number,
): string {
  if (isNumberedMediaType(materialType)) {
    return formatPromptTokenDisplayLabel(
      {
        materialType,
        slotIndex: typeof slotIndex === 'number' && Number.isInteger(slotIndex) ? slotIndex : -2,
        label: fileName,
      },
      'zh',
    );
  }
  return fileName;
}

/**
 * 编译多模态 Prompt。
 */
export function compileMultimodalPrompt(args: CompileMultimodalPromptArgs): CompiledExecutionPayload {
  const { rawPrompt, slotState, assignedReferences, ignoreMockSentinel, upstreamOutputs, modelContract } = args;
  const templateValidation = validateSlottedPromptTemplate(
    typeof rawPrompt === 'string' ? rawPrompt : '',
    assignedReferences ?? [],
    { ignoreMockSentinel },
  );

  if (!rawPrompt || typeof rawPrompt !== 'string') {
    return {
      cleanedPrompt: '',
      interleavedParts: modelContract?.supportsInterleaved ? [] : undefined,
      resolvedReferences: [],
      templateValidation,
    };
  }

  const supportsInterleaved = Boolean(
    modelContract?.supportsInterleaved || modelContract?.category === 'interleaved',
  );

  // 解析并查找单个引用的媒体数据
  const resolveTokenData = (nodeId: string, slotIndex: number, fileName: string) => {
    let mediaUrl: string | undefined;
    let mimeType: string | undefined;
    let materialType: MaterialType | undefined = slotIndex === -1 ? 'text' : undefined;

    // 1. 优先从 upstreamOutputs 查找
    if (upstreamOutputs) {
      let upEntry: UpstreamOutputItem | undefined;
      if (upstreamOutputs instanceof Map || (typeof upstreamOutputs === 'object' && upstreamOutputs !== null && 'get' in upstreamOutputs && typeof (upstreamOutputs as { get: unknown }).get === 'function')) {
        upEntry = (upstreamOutputs as unknown as Map<string, UpstreamOutputItem>).get(nodeId);
      } else if (typeof upstreamOutputs === 'object') {
        upEntry = (upstreamOutputs as Record<string, UpstreamOutputItem>)[nodeId];
      }

      if (upEntry) {
        mediaUrl = upEntry.mediaUrl || upEntry.url || upEntry.path;
        if (!mediaUrl && Array.isArray(upEntry.mediaAssets) && upEntry.mediaAssets.length > 0) {
          const asset = upEntry.mediaAssets[0];
          mediaUrl = asset?.url || asset?.path;
          mimeType = asset?.mimeType;
          if (asset?.type) {
            materialType = asset.type as MaterialType;
          }
        }
        mimeType = mimeType || upEntry.mimeType;
      }
    }

    // 2. 其次从 slotState 查找
    if (!mediaUrl && slotState) {
      const activeItem = slotState.activeSlots.find(
        (s) => s.sourceNodeId === nodeId && s.slotIndex === slotIndex,
      ) || slotState.activeSlots.find((s) => s.sourceNodeId === nodeId);

      if (activeItem) {
        mediaUrl = activeItem.mediaUrl;
        mimeType = mimeType || activeItem.mimeType;
        materialType = materialType || activeItem.materialType;
      } else {
        const overflowItem = slotState.overflowPool.find((o) => o.sourceNodeId === nodeId);
        if (overflowItem) {
          mediaUrl = overflowItem.mediaUrl;
          mimeType = mimeType || overflowItem.mimeType;
          materialType = materialType || overflowItem.materialType;
        }
      }
    }

    if (!materialType) {
      materialType = inferMaterialType(fileName, mimeType);
    }

    return {
      mediaUrl,
      mimeType,
      materialType,
    };
  };

  type ScanToken =
    | {
        kind: 'legacy';
        start: number;
        end: number;
        nodeId: string;
        slotIndex: number;
        fileName: string;
      }
    | {
        kind: 'slotted';
        start: number;
        end: number;
        token: SlottedPromptRefToken;
        bound: AssignedMediaSlotRef | null;
      };

  const scanTokens: ScanToken[] = [];
  PROMPT_REF_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null = null;
  while ((match = PROMPT_REF_REGEX.exec(rawPrompt)) !== null) {
    const slotIndex = Number.parseInt(match[2] ?? '-2', 10);
    scanTokens.push({
      kind: 'legacy',
      start: match.index,
      end: PROMPT_REF_REGEX.lastIndex,
      nodeId: match[1] ?? '',
      slotIndex: Number.isNaN(slotIndex) ? -2 : slotIndex,
      fileName: match[3] ?? '',
    });
  }
  for (const binding of templateValidation.bindings) {
    scanTokens.push({
      kind: 'slotted',
      start: binding.token.start,
      end: binding.token.end,
      token: binding.token,
      bound: binding.bound,
    });
  }
  scanTokens.sort((left, right) => left.start - right.start);

  const resolvedReferences: ResolvedReferenceItem[] = [];
  const interleavedParts: InterleavedPart[] = [];
  const seenRefKeys = new Set<string>();

  let lastIndex = 0;
  let cleanedPrompt = '';

  for (const item of scanTokens) {
    if (item.start < lastIndex) continue;

    // 1. 处理前置纯文本
    const prefixText = rawPrompt.slice(lastIndex, item.start);
    if (prefixText.length > 0) {
      cleanedPrompt += prefixText;
      if (supportsInterleaved) {
        interleavedParts.push({
          type: 'text',
          text: prefixText,
        });
      }
    }

    if (item.kind === 'legacy') {
      const { nodeId, slotIndex: validSlotIndex, fileName } = item;
      const { mediaUrl, mimeType, materialType } = resolveTokenData(nodeId, validSlotIndex, fileName);
      const assignedMatch = assignedReferences?.find((ref) => ref.sourceNodeId === nodeId);
      const effectiveMaterialType = assignedMatch?.mediaType ?? materialType;
      const resolvedAssignedIndex = assignedMatch ? (assignedMatch.globalIndex ?? assignedMatch.index) - 1 : -2;
      const effectiveSlotIndex = resolvedAssignedIndex >= 0 ? resolvedAssignedIndex : validSlotIndex;
      const resolvedSlotIndex = effectiveSlotIndex >= 0 ? effectiveSlotIndex : validSlotIndex;
      const friendlyTag = formatFriendlyTag(effectiveMaterialType, fileName, effectiveSlotIndex);
      cleanedPrompt += friendlyTag;

      if (mediaUrl) {
        const refKey = `${nodeId}:${mediaUrl}`;
        if (!seenRefKeys.has(refKey)) {
          seenRefKeys.add(refKey);
          resolvedReferences.push({
            role: 'reference',
            type: effectiveMaterialType,
            materialType: effectiveMaterialType,
            pathOrUrl: mediaUrl,
            mediaUrl,
            sourceNodeId: nodeId,
            slotIndex: resolvedSlotIndex,
            label: fileName,
            ...(mimeType ? { mimeType } : {}),
          });
        }

        if (supportsInterleaved) {
          const partType = `${effectiveMaterialType}_url`;
          interleavedParts.push({
            type: partType,
            [partType]: { url: mediaUrl },
            url: mediaUrl,
            mediaUrl,
            mimeType,
            slotIndex: resolvedSlotIndex,
            sourceNodeId: nodeId,
            label: fileName,
            materialType: effectiveMaterialType,
          });
        }
      } else {
        if (effectiveMaterialType !== 'text') logger.warn('多模态编译警告：引用素材未就绪或丢失，平滑降级为文本标签', {
          nodeId,
          slotIndex: validSlotIndex,
          fileName,
        });

        if (supportsInterleaved) {
          interleavedParts.push({
            type: 'text',
            text: friendlyTag,
          });
        }
      }
    } else {
      const { token, bound } = item;
      if (!bound) {
        cleanedPrompt += token.raw;
        if (supportsInterleaved) {
          interleavedParts.push({
            type: 'text',
            text: token.raw,
          });
        }
      } else {
        const effectiveSlotIndex = Math.max(0, (bound.globalIndex ?? bound.index) - 1);
        const mediaType = bound.mediaType;
        const label = bound.label || token.raw;
        const friendlyTag = formatFriendlyTag(mediaType, label, effectiveSlotIndex);
        cleanedPrompt += friendlyTag;
        const mediaUrl = bound.url;
        const sourceNodeId = bound.sourceNodeId ?? '';

        if (mediaUrl) {
          const refKey = sourceNodeId ? `${sourceNodeId}:${mediaUrl}` : `${friendlyTag}:${effectiveSlotIndex}:${mediaUrl}`;
          if (!seenRefKeys.has(refKey)) {
            seenRefKeys.add(refKey);
            resolvedReferences.push({
              role: 'reference',
              type: mediaType,
              materialType: mediaType,
              pathOrUrl: mediaUrl,
              mediaUrl,
              sourceNodeId,
              slotIndex: effectiveSlotIndex,
              label,
              ...(bound.mimeType ? { mimeType: bound.mimeType } : {}),
            });
          }

          if (supportsInterleaved) {
            const partType = `${mediaType}_url`;
            interleavedParts.push({
              type: partType,
              [partType]: { url: mediaUrl },
              url: mediaUrl,
              mediaUrl,
              ...(bound.mimeType ? { mimeType: bound.mimeType } : {}),
              slotIndex: effectiveSlotIndex,
              sourceNodeId,
              label,
              materialType: mediaType,
            });
          }
        } else if (supportsInterleaved) {
          interleavedParts.push({
            type: 'text',
            text: friendlyTag,
          });
        }
      }
    }

    lastIndex = item.end;
  }

  // 处理尾部纯文本
  if (lastIndex < rawPrompt.length) {
    const trailingText = rawPrompt.slice(lastIndex);
    cleanedPrompt += trailingText;
    if (supportsInterleaved) {
      interleavedParts.push({
        type: 'text',
        text: trailingText,
      });
    }
  }

  return {
    cleanedPrompt,
    interleavedParts: supportsInterleaved
      ? (interleavedParts as unknown as CompiledExecutionPayload['interleavedParts'])
      : undefined,
    resolvedReferences,
    templateValidation,
  };
}

export class MultimodalCompiler {
  static compile(args: CompileMultimodalPromptArgs): CompiledExecutionPayload {
    return compileMultimodalPrompt(args);
  }
}
