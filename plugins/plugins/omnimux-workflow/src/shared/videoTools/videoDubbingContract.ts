/**
 * Shared contract, 18-language catalog, and live CapabilityCatalog voice-model
 * resolver for the video node `多语种翻配` (`multilingual-dub`) tool.
 *
 * Pure module (zero React/DOM/Node imports). Never hardcodes model IDs and never
 * fakes availability when the live catalog exposes no usable voice model.
 */

import type {
  CapabilityCatalog,
  CatalogChannelGroupDto,
  CatalogModelDto,
  OperationContractDto,
} from '../api.ts';
import {
  findDefaultChannelGroup,
  isByokGroup,
  isChannelGroupAvailable,
} from '../validation/channelRouting.ts';

export type DubVoiceMode = 'clone' | 'tts';

export interface DubbingLanguageOption {
  readonly code: string;
  readonly labelZh: string;
  readonly labelEn: string;
}

export const DUBBING_LANGUAGES: readonly DubbingLanguageOption[] = [
  { code: 'zh', labelZh: '中文', labelEn: 'Chinese' },
  { code: 'en', labelZh: '英语', labelEn: 'English' },
  { code: 'ja', labelZh: '日语', labelEn: 'Japanese' },
  { code: 'ko', labelZh: '韩语', labelEn: 'Korean' },
  { code: 'es', labelZh: '西班牙语', labelEn: 'Spanish' },
  { code: 'fr', labelZh: '法语', labelEn: 'French' },
  { code: 'de', labelZh: '德语', labelEn: 'German' },
  { code: 'pt', labelZh: '葡萄牙语', labelEn: 'Portuguese' },
  { code: 'ru', labelZh: '俄语', labelEn: 'Russian' },
  { code: 'ar', labelZh: '阿拉伯语', labelEn: 'Arabic' },
  { code: 'hi', labelZh: '印地语', labelEn: 'Hindi' },
  { code: 'th', labelZh: '泰语', labelEn: 'Thai' },
  { code: 'vi', labelZh: '越南语', labelEn: 'Vietnamese' },
  { code: 'id', labelZh: '印尼语', labelEn: 'Indonesian' },
  { code: 'it', labelZh: '意大利语', labelEn: 'Italian' },
  { code: 'nl', labelZh: '荷兰语', labelEn: 'Dutch' },
  { code: 'tr', labelZh: '土耳其语', labelEn: 'Turkish' },
  { code: 'pl', labelZh: '波兰语', labelEn: 'Polish' },
] as const;

export const DUBBING_MIN_LANGUAGES = 1;
export const DUBBING_MAX_LANGUAGES = 8;
export const DUBBING_MIN_DURATION_SECONDS = 1;
export const DUBBING_MAX_DURATION_SECONDS = 360;
export const DUBBING_MAX_TEXT_LENGTH = 5000;
export const DUBBING_DEFAULT_BGM_VOLUME = 0.35;

const DUBBING_LANG_MAP: ReadonlyMap<string, DubbingLanguageOption> = new Map(
  DUBBING_LANGUAGES.map((item) => [item.code, item]),
);

export function isDubbingLanguageCode(code: unknown): code is string {
  return typeof code === 'string' && DUBBING_LANG_MAP.has(code);
}

export function getDubbingLanguageLabel(code: string, locale: 'zh' | 'en' = 'zh'): string {
  const entry = DUBBING_LANG_MAP.get(code);
  if (!entry) return code;
  return locale === 'en' ? entry.labelEn : entry.labelZh;
}

export interface DubVoiceOption {
  value: string;
  label: string;
}

export interface ResolvedDubVoiceModel {
  modelId: string;
  label: string;
  operationId: 'voice_clone' | 'text_to_speech';
  mode: DubVoiceMode;
  requiresReferenceAudio: boolean;
  routing?: { mode: 'gateway'; groupId: string };
  voiceOptions: DubVoiceOption[];
}

export interface DubVoiceCatalogSelection {
  cloneModels: ResolvedDubVoiceModel[];
  ttsModels: ResolvedDubVoiceModel[];
  defaultClone: ResolvedDubVoiceModel | null;
  defaultTts: ResolvedDubVoiceModel | null;
  preferredMode: DubVoiceMode | null;
}

function readVoiceOptions(
  op: OperationContractDto,
  model: CatalogModelDto,
): DubVoiceOption[] {
  const opParams = op.parameters && typeof op.parameters === 'object'
    ? (op.parameters as Record<string, unknown>)
    : undefined;
  const modelParams = model.parameters && typeof model.parameters === 'object'
    ? (model.parameters as Record<string, unknown>)
    : undefined;
  const rawVoice = (opParams?.voice ?? modelParams?.voice) as
    | { options?: Array<{ value?: unknown; label?: unknown }> }
    | undefined;
  if (!rawVoice || !Array.isArray(rawVoice.options)) return [];
  const options: DubVoiceOption[] = [];
  for (const item of rawVoice.options) {
    if (!item || typeof item.value !== 'string' || !item.value.trim()) continue;
    const value = item.value.trim();
    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : value;
    options.push({ value, label });
  }
  return options;
}

function requiresAudioReference(op: OperationContractDto, targetOp: 'voice_clone' | 'text_to_speech'): boolean {
  if (targetOp === 'voice_clone') return true;
  return (op.inputs ?? []).some((slot) => slot?.type === 'audio' && (slot.min ?? 0) > 0);
}

function matchesAudioOperation(
  op: OperationContractDto,
  targetOp: 'voice_clone' | 'text_to_speech',
): boolean {
  if (op.listed === false) return false;
  if (op.output?.type !== 'audio') return false;
  if (op.id === targetOp) return true;
  return Array.isArray(op.aliases) && op.aliases.includes(targetOp);
}

function isSelectableAudioModel(model: CatalogModelDto): boolean {
  if (model.selectable === false) return false;
  if (model.visible === false) return false;
  if (model.executionStatus === 'unsupported') return false;
  return true;
}

function pickCompatibleGroup(
  model: CatalogModelDto,
  matchedOp: OperationContractDto,
  targetOp: 'voice_clone' | 'text_to_speech',
): { ok: boolean; group?: CatalogChannelGroupDto } {
  const groups = Array.isArray(model.channelGroups) ? model.channelGroups : [];
  if (groups.length === 0) return { ok: true };
  const available = groups.filter((g) => isChannelGroupAvailable(g) && !isByokGroup(g));
  if (available.length === 0) return { ok: false };
  const compatible = available.filter((g) => {
    const allowed = g.constraints?.operations;
    if (!Array.isArray(allowed)) return true;
    return allowed.includes(targetOp)
      || allowed.includes(matchedOp.id)
      || (Array.isArray(matchedOp.aliases) && matchedOp.aliases.some((alias) => allowed.includes(alias)));
  });
  if (compatible.length === 0) return { ok: false };
  return { ok: true, group: findDefaultChannelGroup(compatible) ?? compatible[0] };
}

/**
 * List all live catalog audio models serving `voice_clone` (`clone`) or
 * `text_to_speech` (`tts`). Never injects hardcoded fallback models.
 */
export function listCloudDubVoiceModels(
  catalog: CapabilityCatalog | null | undefined,
  mode: DubVoiceMode,
): ResolvedDubVoiceModel[] {
  const targetOp: 'voice_clone' | 'text_to_speech' = mode === 'clone' ? 'voice_clone' : 'text_to_speech';
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const results: ResolvedDubVoiceModel[] = [];

  for (const model of models) {
    if (!model || !isSelectableAudioModel(model)) continue;
    const ops = Array.isArray(model.operations) ? model.operations : [];
    const matchedOp = ops.find((op) => matchesAudioOperation(op, targetOp));
    if (!matchedOp) continue;
    const groupPick = pickCompatibleGroup(model, matchedOp, targetOp);
    if (!groupPick.ok) continue;
    const group = groupPick.group;
    const useGatewayRouting = Boolean(group && !isByokGroup(group));

    results.push({
      modelId: model.id,
      label: model.label || model.id,
      operationId: targetOp,
      mode,
      requiresReferenceAudio: requiresAudioReference(matchedOp, targetOp),
      ...(useGatewayRouting && group ? { routing: { mode: 'gateway' as const, groupId: group.id } } : {}),
      voiceOptions: readVoiceOptions(matchedOp, model),
    });
  }
  return results;
}

/**
 * Resolve available clone/TTS models and default preferred mode from live catalog.
 * Returns `preferredMode: null` when neither mode has a selectable live model.
 */
export function resolveDefaultDubVoiceSelection(
  catalog: CapabilityCatalog | null | undefined,
): DubVoiceCatalogSelection {
  const cloneModels = listCloudDubVoiceModels(catalog, 'clone');
  const ttsModels = listCloudDubVoiceModels(catalog, 'tts');
  const defaultAudioId = catalog?.defaults?.audio;

  const defaultClone = (defaultAudioId
    ? cloneModels.find((m) => m.modelId === defaultAudioId)
    : undefined) ?? cloneModels[0] ?? null;
  const defaultTts = (defaultAudioId
    ? ttsModels.find((m) => m.modelId === defaultAudioId)
    : undefined) ?? ttsModels[0] ?? null;

  const preferredMode: DubVoiceMode | null = defaultClone ? 'clone' : defaultTts ? 'tts' : null;
  return { cloneModels, ttsModels, defaultClone, defaultTts, preferredMode };
}

export function buildDubbingNodeLabel(
  baseLabel: string | undefined,
  langLabel: string,
  suffix: string,
): string {
  const trimmed = String(baseLabel ?? '').trim();
  const base = trimmed ? `${trimmed} ` : '';
  return `${base}${langLabel}${suffix}`.trim().slice(0, 64);
}
