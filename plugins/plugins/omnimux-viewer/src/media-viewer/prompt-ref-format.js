/**
 * 图像/视频生成输入框 @ 引用格式解析与匹配工具。
 * 参考无限画布 promptRefFormat.ts 的槽位引用规则，在本插件内独立实现，避免跨插件依赖。
 */

export const PROMPT_REF_TOKEN_RE = /@ref\[([^:]+):([^:]+):([^\]]+)\]/g;

/**
 * 匹配常见中英文媒体/文本引用（大小写不敏感、半角/全角 @、允许可选单空格）：
 * 长前缀排在短前缀之前，@ref[nodeId:slot:label] 内部与邮箱子串会被排除。
 */
const SLOTTED_MEDIA_REF_RE = /(?<![A-Za-z0-9._%+-])[@＠](参考图片|参考图|图片|图|参考视频|视频|影片|参考音频|音频|声音|音乐|文本|文字|素材|参考|媒体|picture|photo|image|img|pic|video|vid|clip|audio|aud|sound|music|text|txt|asset|media|ref)(?:\s?)(\d+)(?![A-Za-z0-9_])/gi;

export function isNumberedMediaType(type) {
  return type === 'image' || type === 'video' || type === 'audio';
}

export function mediaTypeDisplayNoun(type, locale = 'zh') {
  if (locale === 'en') {
    if (type === 'video') return 'Video';
    if (type === 'audio') return 'Audio';
    return 'Image';
  }
  if (type === 'video') return '视频';
  if (type === 'audio') return '音频';
  return '图片';
}

export function sanitizePromptRefId(rawId) {
  return String(rawId ?? '').replace(/[:[\]]/g, '_');
}

export function sanitizePromptRefLabel(label) {
  return String(label ?? '').replace(/\]/g, '］');
}

export function inferPromptRefMaterialType(fileName, slotIndex) {
  if (slotIndex === -1) return 'text';
  const ext = String(fileName ?? '').split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'avif'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'].includes(ext)) return 'video';
  if (['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'].includes(ext)) return 'audio';
  return 'image';
}

/** 返回已有 @ref[id:slot:label] 的 [start, end) 范围，防止扫描器误命中标签内部。 */
export function findLegacyPromptRefRanges(prompt) {
  if (!prompt || typeof prompt !== 'string') return [];
  const ranges = [];
  PROMPT_REF_TOKEN_RE.lastIndex = 0;
  let match = null;
  while ((match = PROMPT_REF_TOKEN_RE.exec(prompt)) !== null) {
    ranges.push([match.index, PROMPT_REF_TOKEN_RE.lastIndex]);
  }
  return ranges;
}

function overlapsRange(ranges, start, end) {
  for (const [rStart, rEnd] of ranges) {
    if (start < rEnd && end > rStart) return true;
  }
  return false;
}

function prefixToSlottedKind(prefix) {
  const lower = String(prefix ?? '').toLowerCase();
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

function canonicalSlottedTag(kind, index, zh) {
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

export function parseSlottedMediaRefs(prompt) {
  if (!prompt || typeof prompt !== 'string') return [];
  const protectedRanges = findLegacyPromptRefRanges(prompt);
  const refs = [];
  SLOTTED_MEDIA_REF_RE.lastIndex = 0;
  let match = null;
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

/**
 * 为 @ 联想菜单生成可检索的中英文别名，同时包含全局序号（如 视频2）与同模态序号（如 视频1）。
 */
export function slottedRefSearchAliases(materialType, slotIndex, modalityIndex) {
  if (!isNumberedMediaType(materialType)) return [];
  const ordinals = new Set();
  if (Number.isInteger(slotIndex) && slotIndex >= 0) ordinals.add(slotIndex + 1);
  if (Number.isInteger(modalityIndex) && modalityIndex >= 0) ordinals.add(modalityIndex + 1);
  const aliases = [];
  for (const n of ordinals) {
    if (materialType === 'video') {
      aliases.push(`视频${n}`, `参考视频${n}`, `影片${n}`, `video${n}`, `vid${n}`, `clip${n}`);
    } else if (materialType === 'audio') {
      aliases.push(`音频${n}`, `参考音频${n}`, `声音${n}`, `音乐${n}`, `audio${n}`, `aud${n}`, `sound${n}`, `music${n}`);
    } else {
      aliases.push(`图片${n}`, `图${n}`, `参考图片${n}`, `参考图${n}`, `image${n}`, `img${n}`, `pic${n}`, `picture${n}`, `photo${n}`);
    }
    aliases.push(`素材${n}`, `参考${n}`, `媒体${n}`, `asset${n}`, `media${n}`, `ref${n}`);
  }
  return aliases;
}

/**
 * 按无限画布同款优先级将槽位引用解析到当前已填卡槽素材：
 * - any: 全局视觉序号 slotIndex + 1（兜底数组下标）
 * - text: 保持原文返回 null
 * - image/video/audio: 同模态 1-based 序号优先；仅当同提示词无更小同模态引用时回退到全局视觉序号。
 */
export function resolveSlottedMediaRef(ref, candidates, allRefsInPrompt) {
  if (!ref || ref.index < 1 || !Array.isArray(candidates) || candidates.length === 0) return null;

  const numbered = candidates
    .map((candidate, inputOrder) => ({ candidate, inputOrder }))
    .filter(({ candidate }) => isNumberedMediaType(candidate?.materialType))
    .sort((left, right) => {
      const a = typeof left.candidate.slotIndex === 'number' && left.candidate.slotIndex >= 0
        ? left.candidate.slotIndex
        : Number.MAX_SAFE_INTEGER;
      const b = typeof right.candidate.slotIndex === 'number' && right.candidate.slotIndex >= 0
        ? right.candidate.slotIndex
        : Number.MAX_SAFE_INTEGER;
      return a !== b ? a - b : left.inputOrder - right.inputOrder;
    })
    .map(({ candidate }) => candidate);

  if (ref.kind === 'any') {
    return numbered.find((c) => typeof c.slotIndex === 'number' && c.slotIndex + 1 === ref.index)
      ?? numbered.at(ref.index - 1)
      ?? null;
  }

  if (ref.kind === 'text') return null;

  const sameModality = numbered.filter((c) => c.materialType === ref.kind);
  const direct = sameModality.at(ref.index - 1);
  if (direct) return direct;

  const hasSmallerSameModality = Boolean(
    Array.isArray(allRefsInPrompt)
    && allRefsInPrompt.some((other) => other.kind === ref.kind && other.index >= 1 && other.index < ref.index),
  );
  if (!hasSmallerSameModality) {
    return numbered.find(
      (c) => c.materialType === ref.kind && typeof c.slotIndex === 'number' && c.slotIndex + 1 === ref.index,
    ) ?? null;
  }
  return null;
}

export function formatPromptTokenDisplayLabel(token, locale = 'zh') {
  if (isNumberedMediaType(token?.materialType)) {
    const noun = mediaTypeDisplayNoun(token.materialType, locale);
    if (Number.isInteger(token.slotIndex) && token.slotIndex >= 0) {
      return `${noun} ${token.slotIndex + 1}`;
    }
    return noun;
  }
  return token?.label || '';
}

export function formatPromptTokenTitle(token, locale = 'zh') {
  const display = formatPromptTokenDisplayLabel(token, locale);
  const rawLabel = typeof token?.label === 'string' ? token.label.trim() : '';
  if (rawLabel && rawLabel !== display) {
    return `${display} (${rawLabel})`;
  }
  return display;
}

/** 将所有 @ref[...] 与命中的槽位引用替换为与输入框胶囊一致的展示文本。 */
export function formatPromptWithDisplayTokens(markdown, options = {}) {
  if (!markdown || typeof markdown !== 'string') return '';
  const locale = options.locale ?? 'zh';
  const references = Array.isArray(options.references) ? options.references : [];
  const slottedCandidates = Array.isArray(options.slottedReferences) ? options.slottedReferences : references;

  const spans = [];
  const legacyRanges = findLegacyPromptRefRanges(markdown);

  const unmatchedNodeRefMode = options.unmatchedNodeRefMode ?? 'display';
  PROMPT_REF_TOKEN_RE.lastIndex = 0;
  let match = null;
  while ((match = PROMPT_REF_TOKEN_RE.exec(markdown)) !== null) {
    const nodeId = match[1] ?? '';
    const slotIndexStr = match[2] ?? '';
    const label = match[3] ?? '';
    const parsedSlotIndex = Number.parseInt(slotIndexStr, 10);
    const fallbackIndex = Number.isNaN(parsedSlotIndex) ? -2 : parsedSlotIndex;
    const matched = references.find((entry) => entry.nodeId === nodeId);
    if (!matched && unmatchedNodeRefMode === 'label') {
      spans.push({
        start: match.index,
        end: PROMPT_REF_TOKEN_RE.lastIndex,
        replacement: label.trim(),
      });
      continue;
    }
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
      const materialType = resolved.materialType ?? (ref.kind === 'any' ? 'image' : ref.kind);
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
