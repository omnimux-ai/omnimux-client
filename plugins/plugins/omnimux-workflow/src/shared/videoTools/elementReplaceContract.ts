/**
 * Pure contract for the video node `元素替换与动作迁移` tool.
 *
 * Zero React/DOM/Node imports. Filters live catalog models that accept both
 * video and at least one reference image (`maxImageRefs !== 0`).
 */

import type { CapabilityCatalog } from '../api.ts';
import {
  listCloudVideoModelsForOperation,
  type CloudVideoToolOperationId,
  type ResolvedCloudVideoModel,
} from './cloudVideoToolCatalog.ts';

export type ElementReplaceMode = 'element_replace' | 'motion_transfer';

export interface ReferenceImageCandidate {
  id: string;
  label: string;
  url: string;
}

export interface ElementReplaceTemplate {
  id: string;
  labelZh: string;
  labelEn: string;
  promptZh: string;
  promptEn: string;
}

export const ELEMENT_REPLACE_QUICK_TEMPLATES: Readonly<Record<ElementReplaceMode, readonly ElementReplaceTemplate[]>> = {
  element_replace: [
    {
      id: 'replace-subject',
      labelZh: '替换主角',
      labelEn: 'Swap subject',
      promptZh: '将视频中的主要人物替换为参考图中的主体，保持原动作与光影一致',
      promptEn: 'Replace the main person in the video with the subject from the reference image while keeping motion and lighting consistent',
    },
    {
      id: 'replace-product',
      labelZh: '替换产品',
      labelEn: 'Swap product',
      promptZh: '将画面中手持或展示的物品替换为参考图中的产品，自然贴合透视与材质反射',
      promptEn: 'Replace the featured object with the product from the reference image, matching perspective and reflections naturally',
    },
    {
      id: 'replace-outfit',
      labelZh: '更换服装',
      labelEn: 'Swap outfit',
      promptZh: '将人物穿着替换为参考图中的服饰风格，保留原人物面部特征与镜头运动',
      promptEn: 'Change the outfit to match the reference image while keeping facial identity and camera motion',
    },
  ],
  motion_transfer: [
    {
      id: 'transfer-dance',
      labelZh: '迁移肢体动作',
      labelEn: 'Transfer body motion',
      promptZh: '以参考图中的主体为主角，完整复刻源视频中的肢体动作与节奏变化',
      promptEn: 'Use the subject from the reference image and transfer the full body motion and timing from the source video',
    },
    {
      id: 'transfer-camera',
      labelZh: '复刻运镜与姿态',
      labelEn: 'Match camera & pose',
      promptZh: '让参考图中的角色按照源视频的镜头推进、角度变化和表情姿态自然演绎',
      promptEn: 'Animate the reference character following the camera movement, angles, and expressions from the source video',
    },
  ],
};

function sanitizeLabel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 60) : fallback;
}

/**
 * Resolve one live model capable of accepting both video input and at least
 * one reference image (`maxImageRefs === null || maxImageRefs > 0`).
 *
 * - `element_replace` prefers `video_edit`, explicitly falling back to `video_multi_ref`.
 * - `motion_transfer` requires `video_multi_ref`.
 */
export function resolveElementReplaceModel(
  catalog: CapabilityCatalog | null | undefined,
  mode: ElementReplaceMode,
  preferredModelId?: string | null,
): ResolvedCloudVideoModel | null {
  const priority: readonly CloudVideoToolOperationId[] =
    mode === 'element_replace'
      ? ['video_edit', 'video_multi_ref']
      : ['video_multi_ref'];
  const catalogDefault = catalog?.defaults?.video;
  const preferred = typeof preferredModelId === 'string' && preferredModelId.trim()
    ? preferredModelId.trim()
    : null;

  const buckets = priority.map((opId) =>
    listCloudVideoModelsForOperation(catalog, opId).filter(
      (model) => model.maxImageRefs === null || model.maxImageRefs > 0,
    ),
  );

  if (preferred) {
    for (const candidates of buckets) {
      const exact = candidates.find((item) => item.modelId === preferred);
      if (exact) return exact;
    }
  }
  for (const candidates of buckets) {
    if (candidates.length === 0) continue;
    if (catalogDefault) {
      const def = candidates.find((item) => item.modelId === catalogDefault);
      if (def) return def;
    }
    return candidates[0] ?? null;
  }
  return null;
}

/**
 * Collect selectable canvas image nodes excluding the source video node itself.
 */
export function listCanvasReferenceImageCandidates(
  nodes: ReadonlyArray<{ id: string; type?: string; data?: Record<string, unknown> }>,
  sourceVideoNodeId: string,
): ReferenceImageCandidate[] {
  const seen = new Set<string>();
  const results: ReferenceImageCandidate[] = [];
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id.trim()) continue;
    if (node.id === sourceVideoNodeId || seen.has(node.id)) continue;
    if (node.type !== 'material') continue;
    const data = node.data ?? {};
    if (data.materialType !== 'image') continue;
    if (data.isMissing === true || data.fileMissing === true || data.isOffline === true) continue;
    const previewUrl = typeof data.previewUrl === 'string' ? data.previewUrl.trim() : '';
    const mediaUrl = typeof data.mediaUrl === 'string' ? data.mediaUrl.trim() : '';
    const url = previewUrl || mediaUrl;
    if (!url) continue;
    seen.add(node.id);
    results.push({
      id: node.id,
      label: sanitizeLabel(data.label ?? data.title, node.id),
      url,
    });
  }
  return results;
}

/**
 * Filter, deduplicate, and cap selected image node IDs against live ready
 * canvas reference image candidates (enforcing URL presence and offline guards).
 */
export function selectAttachableReferenceImageIds(
  nodes: ReadonlyArray<{ id: string; type?: string; data?: Record<string, unknown> }>,
  sourceVideoNodeId: string,
  selectedImageNodeIds: readonly string[],
  maxImageRefs: number | null,
): string[] {
  const liveIds = new Set(listCanvasReferenceImageCandidates(nodes, sourceVideoNodeId).map((c) => c.id));
  const uniqueIds: string[] = [];
  for (const rawId of selectedImageNodeIds) {
    if (!rawId || !liveIds.has(rawId) || uniqueIds.includes(rawId)) continue;
    uniqueIds.push(rawId);
  }
  if (maxImageRefs !== null && Number.isFinite(maxImageRefs) && maxImageRefs >= 0) {
    return uniqueIds.slice(0, maxImageRefs);
  }
  return uniqueIds;
}

export function buildElementReplacePrompt(
  mode: ElementReplaceMode,
  description: string,
  refLabels: readonly string[],
  locale: 'zh' | 'en',
): string {
  const trimmed = description.trim();
  const cleanRefs = refLabels.map((l) => sanitizeLabel(l, '')).filter(Boolean);
  if (trimmed) {
    if (cleanRefs.length === 0) return trimmed;
    return locale === 'en'
      ? `${trimmed} (References: ${cleanRefs.join(', ')})`
      : `${trimmed}（参考素材：${cleanRefs.join('、')}）`;
  }
  if (mode === 'motion_transfer') {
    return locale === 'en'
      ? `Transfer the motion and camera timing from the source video to ${cleanRefs.join(', ') || 'the reference subject'}.`
      : `将源视频中的动作与运镜节奏迁移至${cleanRefs.join('、') || '参考主体'}。`;
  }
  return locale === 'en'
    ? `Replace the target element in the source video using ${cleanRefs.join(', ') || 'the reference image'}, keeping lighting and motion natural.`
    : `使用${cleanRefs.join('、') || '参考素材'}替换源视频中的目标元素，保持光影与运动自然衔接。`;
}
