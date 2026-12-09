import type { TextComposition } from '../api.ts';
import { composeLocalPromptWithStyles } from './styleContext.ts';

/** Select available nonempty current text once, preserving connection order. */
export function selectGenerationTextSources<T extends { sourceNodeId: string; type: string; textContent?: string; url?: string; availability?: string }>(sources: readonly T[]): T[] {
  const seen = new Set<string>();
  return sources.filter((source) => {
    const text = source.type === 'text' || source.type === 'table' || source.type === 'document'
      || (Boolean(source.textContent) && !source.url);
    if (!text || seen.has(source.sourceNodeId)) return false;
    seen.add(source.sourceNodeId);
    return Boolean(source.textContent?.trim()) && (!source.availability || source.availability === 'ready');
  });
}

/** Project saved mentions against the inputs consumed by this operation. */
export function retainAssignedPromptReferences(prompt: string, assigned: readonly { sourceNodeId: string }[]): string {
  const ids = new Set(assigned.map(asset => asset.sourceNodeId));
  return prompt.replace(/@ref\[([^:]+):[^:]+:[^\]]+\]/g, (token, sourceNodeId: string) => ids.has(sourceNodeId) ? token : '');
}

/** Compose ordered source content, local instructions, and attached style prompt context. */
export function resolveGenerationPrompt(
  data: { prompt?: unknown; content?: unknown; materialType?: unknown; selectedTool?: unknown; styleRefs?: unknown },
  upstreamTexts: unknown[] = [],
  composition?: TextComposition,
): string {
  const local = [data.prompt, data.content].find((value) => typeof value === 'string' && value.trim());
  // Text references annotate connected content; they are not additional instructions.
  const baseInstruction = typeof local === 'string'
    ? local.replace(/@ref\[([^:]+):-1:([^\]]+)\]/g, '').trim()
    : '';
  const ignoresStyleContext = data.materialType === 'audio' || data.selectedTool === 'audio-transcription';
  const instruction = ignoresStyleContext
    ? baseInstruction
    : composeLocalPromptWithStyles(baseInstruction, data.styleRefs);
  const texts = upstreamTexts.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map((value) => value.trim());
  if (composition?.kind === 'single_body') return [...texts, instruction].filter(Boolean).join('\n\n');
  if (texts.length === 0) return instruction;
  // Audio text is a script/description, so source labels must never be spoken.
  if (!composition && data.materialType === 'audio') return texts.join('\n\n');
  if (texts.length === 1 && !instruction) return texts[0]!;
  const sources = texts.map((text, index) => `来源 ${index + 1}：\n${text}`).join('\n\n');
  return instruction ? `${sources}\n\n补充要求：\n${instruction}` : sources;
}
