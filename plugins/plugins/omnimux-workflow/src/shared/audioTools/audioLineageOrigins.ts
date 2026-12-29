/**
 * Shared registry of origin tags for non-executing audio-derived import nodes.
 *
 * Edges from a source audio node to a material node whose `origin` is listed
 * here represent visual lineage only and are excluded by ExecutionScheduler
 * from upstream execution dependencies.
 */

export const AUDIO_LINEAGE_ORIGINS = [
  'speech_to_text',
  'audio_separate_stems',
  'audio_translate',
] as const;

export type AudioLineageOrigin = (typeof AUDIO_LINEAGE_ORIGINS)[number];

const AUDIO_LINEAGE_ORIGIN_SET: ReadonlySet<string> = new Set(AUDIO_LINEAGE_ORIGINS);

const AUDIO_LINEAGE_MATERIAL_TYPES: Readonly<Record<AudioLineageOrigin, ReadonlyArray<'text' | 'audio'>>> = {
  speech_to_text: ['text'],
  audio_separate_stems: ['audio'],
  audio_translate: ['text'],
};

export function isAudioLineageOrigin(origin: unknown): origin is AudioLineageOrigin {
  return typeof origin === 'string' && AUDIO_LINEAGE_ORIGIN_SET.has(origin);
}

/**
 * Returns true for an active `audio -> derived import material` lineage edge.
 */
export function isAudioDerivedLineageTarget(
  targetType: unknown,
  targetData: Record<string, unknown> | undefined | null,
  expectedMaterialType?: 'text' | 'audio',
): boolean {
  if (targetType !== 'material' || !targetData || typeof targetData !== 'object') return false;
  if (!isAudioLineageOrigin(targetData.origin)) return false;
  const allowedTypes = AUDIO_LINEAGE_MATERIAL_TYPES[targetData.origin];
  if (typeof targetData.materialType !== 'string') return false;
  if (!allowedTypes.includes(targetData.materialType as 'text' | 'audio')) return false;
  if (expectedMaterialType && targetData.materialType !== expectedMaterialType) return false;
  return true;
}
