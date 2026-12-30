/**
 * 图像/视频生成输入框槽位引用编译器与实时同步器。
 * 结合 MediaViewerComposer 的可见卡槽构建稳定引用表，并提供双向切片解析、
 * 卡槽增删重排同步（尾删降级为 @图片N/@视频N/@音频N，前删清理孤立引用）以及提交编译。
 */

import { resolveSlotMediaType } from './slot-preview.js';
import {
  PROMPT_REF_TOKEN_RE,
  findLegacyPromptRefRanges,
  formatPromptTokenDisplayLabel,
  formatPromptWithDisplayTokens,
  inferPromptRefMaterialType,
  isNumberedMediaType,
  mediaTypeDisplayNoun,
  parseSlottedMediaRefs,
  resolveSlottedMediaRef,
  sanitizePromptRefId,
  sanitizePromptRefLabel,
  slottedRefSearchAliases,
} from './prompt-ref-format.js';

/** 过滤当前卡槽参考候选，支持文件名、编号标签及中英文别名匹配。 */
export function filterSlotMentionCandidates(references, query) {
  const list = Array.isArray(references) ? references : [];
  const q = String(query ?? '').trim().toLocaleLowerCase();
  if (!q) return list;
  const compactQ = q.replace(/\s+/g, '');
  return list.filter((item) => {
    if (!item) return false;
    if (String(item.label || '').toLocaleLowerCase().includes(q)) return true;
    if (isNumberedMediaType(item.materialType) && item.slotIndex >= 0) {
      const display = formatPromptTokenDisplayLabel(item, 'zh').toLocaleLowerCase();
      if (display.includes(q) || display.replace(/\s+/g, '').includes(compactQ)) return true;
      const aliases = slottedRefSearchAliases(item.materialType, item.slotIndex, item.modalityIndex);
      if (aliases.some((alias) => alias.toLocaleLowerCase().includes(compactQ))) return true;
    }
    return false;
  });
}

/**
 * 从当前可见卡槽按从左到右顺序构建引用候选。
 * 同槽内 item.id 唯一时不附加数组下标，避免删除前卡时后卡引用身份丢失。
 */
export function buildSlotReferenceCandidates({ shownSlots, buckets, bucketKey }) {
  const slotList = Array.isArray(shownSlots) ? shownSlots : [];
  const resolveKey = typeof bucketKey === 'function' ? bucketKey : (slot) => slot?.key || '';
  const modalityCounts = new Map([
    ['image', 0],
    ['video', 0],
    ['audio', 0],
  ]);
  const candidates = [];

  for (const slot of slotList) {
    if (!slot) continue;
    const key = resolveKey(slot);
    const items = Array.isArray(buckets?.[key]) ? buckets[key] : [];
    const seenIds = new Map();
    const maxAllowed = (slot.max != null && Number.isFinite(slot.max)) ? slot.max : Infinity;
    const effectiveItems = items.slice(0, maxAllowed);

    for (let idx = 0; idx < effectiveItems.length; idx += 1) {
      const item = effectiveItems.at(idx);
      if (!item || typeof item !== 'object') continue;
      const materialType = resolveSlotMediaType(slot, item);
      if (!isNumberedMediaType(materialType)) continue;
      const safeKey = sanitizePromptRefId(key);
      const baseItemId = item.id != null && String(item.id).trim() !== ''
        ? sanitizePromptRefId(item.id)
        : `idx_${idx}`;
      const dupCount = seenIds.get(baseItemId) ?? 0;
      seenIds.set(baseItemId, dupCount + 1);
      const nodeId = dupCount === 0 ? `${safeKey}_${baseItemId}` : `${safeKey}_${baseItemId}_dup${dupCount}`;

      const slotIndex = candidates.length;
      const modalityIndex = modalityCounts.get(materialType) ?? 0;
      modalityCounts.set(materialType, modalityIndex + 1);

      const defaultNoun = mediaTypeDisplayNoun(materialType, 'zh');
      const label = sanitizePromptRefLabel(String(item.name || item.title || item.filename || slot.label || defaultNoun).trim() || defaultNoun);
      const mediaUrl = typeof item.url === 'string' && item.url.trim() ? item.url.trim() : undefined;
      const posterCandidate = materialType === 'video'
        ? (item.posterUrl || (item.thumbUrl && item.thumbUrl !== item.url ? item.thumbUrl : ''))
        : '';
      const posterUrl = typeof posterCandidate === 'string' && posterCandidate.trim() ? posterCandidate.trim() : undefined;

      candidates.push({
        nodeId,
        itemId: item.id,
        slotKey: key,
        slotIndex,
        modalityIndex,
        materialType,
        label,
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(posterUrl ? { posterUrl } : {}),
        ...(slot.label ? { roleLabel: slot.label } : {}),
        raw: `@ref[${nodeId}:${slotIndex}:${label}]`,
      });
    }
  }

  return candidates;
}

function appendTextSegment(segments, text) {
  if (!text) return;
  const last = segments.at(-1);
  if (last?.type === 'text') {
    last.text += text;
  } else {
    segments.push({ type: 'text', text });
  }
}

export function parseMarkdownToTokenSegments(markdown, slotReferences = []) {
  if (!markdown || typeof markdown !== 'string') return [];
  const refs = Array.isArray(slotReferences) ? slotReferences : [];
  const legacyRanges = findLegacyPromptRefRanges(markdown);
  const slottedRefs = refs.length > 0 ? parseSlottedMediaRefs(markdown) : [];

  const matches = [];
  PROMPT_REF_TOKEN_RE.lastIndex = 0;
  let match = null;
  while ((match = PROMPT_REF_TOKEN_RE.exec(markdown)) !== null) {
    matches.push({
      kind: 'node-ref',
      start: match.index,
      end: PROMPT_REF_TOKEN_RE.lastIndex,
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

  const segments = [];
  let lastIndex = 0;

  for (const item of matches) {
    if (item.start < lastIndex) continue;
    if (item.start > lastIndex) {
      appendTextSegment(segments, markdown.slice(lastIndex, item.start));
    }

    if (item.kind === 'node-ref') {
      const parsedSlotIndex = Number.parseInt(item.slotIndexStr, 10);
      let resolvedSlotIndex = Number.isNaN(parsedSlotIndex) ? -2 : parsedSlotIndex;
      let materialType = inferPromptRefMaterialType(item.label, resolvedSlotIndex);
      let mediaUrl = undefined;
      let posterUrl = undefined;
      let label = item.label;

      const matched = refs.find((entry) => entry.nodeId === item.nodeId);
      if (matched) {
        materialType = matched.materialType;
        mediaUrl = matched.mediaUrl;
        posterUrl = matched.posterUrl;
        label = matched.label || label;
        resolvedSlotIndex = matched.slotIndex;
      }

      segments.push({
        type: 'token',
        tokenKind: 'node-ref',
        token: {
          raw: item.raw,
          nodeId: item.nodeId,
          slotIndex: resolvedSlotIndex,
          label,
          materialType,
          ...(mediaUrl ? { mediaUrl } : {}),
          ...(posterUrl ? { posterUrl } : {}),
        },
        raw: item.raw,
      });
    } else {
      const matched = resolveSlottedMediaRef(item.ref, refs, slottedRefs);
      if (!matched) {
        appendTextSegment(segments, item.raw);
      } else {
        segments.push({
          type: 'token',
          tokenKind: 'slot-ref',
          token: {
            raw: item.raw,
            nodeId: matched.nodeId,
            slotIndex: matched.slotIndex,
            label: matched.label,
            materialType: matched.materialType,
            ...(matched.mediaUrl ? { mediaUrl: matched.mediaUrl } : {}),
            ...(matched.posterUrl ? { posterUrl: matched.posterUrl } : {}),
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

export function serializeSegmentsToMarkdown(segments) {
  if (!Array.isArray(segments)) return '';
  return segments
    .map((seg) => {
      if (seg.type === 'text') return seg.text;
      return seg.raw || `@ref[${seg.token.nodeId}:${seg.token.slotIndex}:${seg.token.label}]`;
    })
    .join('');
}

/**
 * 卡槽增删重排时同步提示词中的 @ref[...] 令牌：
 * - 仍存在的引用刷新 slotIndex；
 * - 模式或模型切换导致 bucketKey 变化时，若同模态 itemId 唯一匹配则重绑新 nodeId，否则保留为 @图片N/@视频N/@音频N 避免误删草稿；
 * - 同模式/同模型下尾部被删的媒体引用降级为 @图片N/@视频N/@音频N（重加同槽位后自动重新点亮）；
 * - 同模式/同模型下前部被删的孤立引用剥离并收敛多余水平空格。
 */
export function syncPromptRefsOnSlotChange(prompt, prevSlotRefs = [], nextSlotRefs = [], options = {}) {
  if (!prompt || typeof prompt !== 'string') return prompt;
  PROMPT_REF_TOKEN_RE.lastIndex = 0;
  if (!PROMPT_REF_TOKEN_RE.test(prompt)) return prompt;
  PROMPT_REF_TOKEN_RE.lastIndex = 0;

  const contextChanged = Boolean(options?.contextChanged);
  const prevById = new Map();
  for (const ref of Array.isArray(prevSlotRefs) ? prevSlotRefs : []) {
    if (ref?.nodeId) prevById.set(ref.nodeId, ref);
  }
  const nextById = new Map();
  const nextByItemIdentity = new Map();
  const remainingCounts = new Map([
    ['image', 0],
    ['video', 0],
    ['audio', 0],
  ]);
  for (const ref of Array.isArray(nextSlotRefs) ? nextSlotRefs : []) {
    if (ref?.nodeId) nextById.set(ref.nodeId, ref);
    if (ref?.itemId != null && String(ref.itemId).trim() !== '' && isNumberedMediaType(ref?.materialType)) {
      const identityKey = `${ref.materialType}:${String(ref.itemId)}`;
      const bucket = nextByItemIdentity.get(identityKey);
      if (bucket) bucket.push(ref);
      else nextByItemIdentity.set(identityKey, [ref]);
    }
    if (isNumberedMediaType(ref?.materialType)) {
      remainingCounts.set(ref.materialType, (remainingCounts.get(ref.materialType) ?? 0) + 1);
    }
  }

  let changed = false;
  const nextPrompt = prompt.replace(PROMPT_REF_TOKEN_RE, (raw, nodeId, slotIndexStr, label) => {
    const live = nextById.get(nodeId);
    if (live) {
      if (String(live.slotIndex) !== slotIndexStr) {
        changed = true;
        return `@ref[${nodeId}:${live.slotIndex}:${label}]`;
      }
      return raw;
    }

    const prior = prevById.get(nodeId);
    if (contextChanged && prior?.itemId != null && String(prior.itemId).trim() !== '' && isNumberedMediaType(prior?.materialType)) {
      const migratedMatches = nextByItemIdentity.get(`${prior.materialType}:${String(prior.itemId)}`);
      if (migratedMatches?.length === 1) {
        const migrated = migratedMatches.at(0);
        changed = true;
        return `@ref[${migrated.nodeId}:${migrated.slotIndex}:${migrated.label}]`;
      }
    }

    changed = true;
    const parsedSlot = Number.parseInt(slotIndexStr, 10);
    const inferredType = prior?.materialType ?? inferPromptRefMaterialType(label, Number.isNaN(parsedSlot) ? -2 : parsedSlot);
    if (isNumberedMediaType(inferredType)) {
      const k = Number.isInteger(prior?.modalityIndex)
        ? prior.modalityIndex + 1
        : (!Number.isNaN(parsedSlot) && parsedSlot >= 0 ? parsedSlot + 1 : 0);
      if (k >= 1 && (contextChanged || k > (remainingCounts.get(inferredType) ?? 0))) {
        return `@${mediaTypeDisplayNoun(inferredType, 'zh')}${k}`;
      }
    }
    return '';
  });

  if (!changed) return prompt;
  return nextPrompt
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, (m) => (m.length > 0 && nextPrompt.includes('\n') ? m : ''))
    .trim();
}

export function compileSlotPromptForSubmit(rawPrompt, slotReferences = []) {
  return formatPromptWithDisplayTokens(rawPrompt, {
    references: slotReferences,
    slottedReferences: slotReferences,
    locale: 'zh',
    unmatchedNodeRefMode: 'label',
  });
}
