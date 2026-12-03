/**
 * 提示词预设存储与 `@ref` 保护合并纯逻辑（零静默 catch）。
 */

import { BUILTIN_PROMPT_PRESETS, type BuiltinPromptPreset, type PromptPresetCategoryId } from '../data/builtinPromptPresets.ts';

export const CUSTOM_PRESETS_STORAGE_KEY = 'omnimux:workflow:customPromptPresets:v1';
export const RECENT_PRESETS_STORAGE_KEY = 'omnimux:workflow:recentPromptPresets:v1';
const MAX_RECENT_PRESETS = 12;

export interface CustomPromptPreset {
  id: string;
  category: PromptPresetCategoryId;
  title: string;
  template: string;
  updatedAt: number;
}

const REF_TOKEN_PATTERN = /@ref\[[^:\]]+:[^:\]]+:[^\]]+\]/g;

/** 提取当前 prompt 中的 `@ref[sourceId:slotIndex:label]` 引用标签（去重并保持首次出现顺序）。 */
export function extractPromptRefTokens(prompt: string): string[] {
  if (!prompt) return [];
  const matches = prompt.match(REF_TOKEN_PATTERN) ?? [];
  return [...new Set(matches)];
}

/** 保存自定义预设时剥离瞬时节点 `@ref` 标签，确保跨节点可复用。 */
export function stripPromptRefTokens(prompt: string): string {
  if (!prompt) return '';
  return prompt
    .replace(REF_TOKEN_PATTERN, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 将预设模板应用到当前 prompt：
 * - `replace`: 保留当前 prompt 内既有 `@ref[...]` 胶囊并去重置于段首，其后接续预设模板；
 * - `append`: 保留完整当前 prompt，在末尾空行追加模板，不重复拼接既有内容。
 */
export function applyPromptPresetPreservingRefs(
  currentPrompt: string,
  template: string,
  mode: 'replace' | 'append' = 'replace',
): string {
  const cleanTemplate = template.trim();
  if (!cleanTemplate) return currentPrompt;
  if (mode === 'append') {
    const base = currentPrompt.trimEnd();
    return base ? `${base}\n\n${cleanTemplate}` : cleanTemplate;
  }
  const refs = extractPromptRefTokens(currentPrompt);
  return refs.length > 0 ? `${refs.join(' ')} ${cleanTemplate}` : cleanTemplate;
}

function getStorage(storage?: Pick<Storage, 'getItem' | 'setItem'>): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  if (storage) return storage;
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return undefined;
}

function isPresetCategory(value: unknown): value is PromptPresetCategoryId {
  return (
    value === 'ecommerce-hero'
    || value === 'ugc-script'
    || value === 'storyboard'
    || value === 'product-i2v'
    || value === 'keyframe-motion'
  );
}

export function readCustomPresets(storage?: Pick<Storage, 'getItem' | 'setItem'>): CustomPromptPreset[] {
  const target = getStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(CUSTOM_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is CustomPromptPreset => (
        Boolean(item)
        && typeof item === 'object'
        && typeof (item as CustomPromptPreset).id === 'string'
        && typeof (item as CustomPromptPreset).title === 'string'
        && typeof (item as CustomPromptPreset).template === 'string'
        && isPresetCategory((item as CustomPromptPreset).category)
      ))
      .map((item) => ({
        ...item,
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
      }));
  } catch (err) {
    console.warn('[promptPresetStore] failed to read custom presets:', err);
    return [];
  }
}

export function saveCustomPreset(
  input: { title: string; template: string; category?: PromptPresetCategoryId },
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): CustomPromptPreset[] {
  const title = input.title.trim();
  const template = stripPromptRefTokens(input.template);
  if (!title || !template) return readCustomPresets(storage);

  const existing = readCustomPresets(storage);
  const nextItem: CustomPromptPreset = {
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    category: isPresetCategory(input.category) ? input.category : 'ecommerce-hero',
    title,
    template,
    updatedAt: Date.now(),
  };
  const nextList = [nextItem, ...existing];
  const target = getStorage(storage);
  if (target) {
    try {
      target.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(nextList));
    } catch (err) {
      console.warn('[promptPresetStore] failed to persist custom preset:', err);
    }
  }
  return nextList;
}

export function deleteCustomPreset(
  presetId: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): CustomPromptPreset[] {
  const nextList = readCustomPresets(storage).filter((item) => item.id !== presetId);
  const target = getStorage(storage);
  if (target) {
    try {
      target.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(nextList));
    } catch (err) {
      console.warn('[promptPresetStore] failed to delete custom preset:', err);
    }
  }
  return nextList;
}

export function readRecentPresetIds(storage?: Pick<Storage, 'getItem' | 'setItem'>): string[] {
  const target = getStorage(storage);
  if (!target) return [];
  try {
    const raw = target.getItem(RECENT_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === 'string' && Boolean(id)).slice(0, MAX_RECENT_PRESETS);
  } catch (err) {
    console.warn('[promptPresetStore] failed to read recent presets:', err);
    return [];
  }
}

export function recordRecentPreset(
  presetId: string,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): string[] {
  if (!presetId) return readRecentPresetIds(storage);
  const next = [presetId, ...readRecentPresetIds(storage).filter((id) => id !== presetId)].slice(
    0,
    MAX_RECENT_PRESETS,
  );
  const target = getStorage(storage);
  if (target) {
    try {
      target.setItem(RECENT_PRESETS_STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
      console.warn('[promptPresetStore] failed to persist recent preset:', err);
    }
  }
  return next;
}

export function resolveBuiltinPresetCopy(preset: BuiltinPromptPreset, locale: string): {
  title: string;
  template: string;
} {
  return locale === 'en'
    ? { title: preset.titleEn, template: preset.templateEn }
    : { title: preset.titleZh, template: preset.templateZh };
}

export { BUILTIN_PROMPT_PRESETS };
