/**
 * Style reference contract and prompt concatenation helpers shared between canvas UI and execution.
 * Keeping style context separate from `data.prompt` preserves a clean user prompt editor while
 * deterministically injecting style guidance during readiness checks and generation submission.
 */

export interface NodeStyleRef {
  id: string;
  source: 'cloud' | 'local';
  name: string;
  revision?: string;
  variant?: string;
  promptText: string;
  coverUrl?: string;
  subCategory?: string;
  subCategoryLabel?: string;
  pack?: string;
  tags?: string[];
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const tags = raw
    .map((item) => cleanText(item))
    .filter(Boolean);
  return tags.length > 0 ? [...new Set(tags)] : undefined;
}

/**
 * Strip internal catalog metadata lines appended by omnimux-assets cloud save
 * so they never leak into model generation prompts.
 */
export function stripCloudMetadataLines(description: unknown): string {
  const raw = typeof description === 'string' ? description : '';
  if (!raw.trim()) return '';
  return raw
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('云端分类：') && !trimmed.startsWith('云端来源：');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Extract the original cloud catalog id from a local saved asset if present. */
export function extractCloudSourceIdFromAsset(asset: { source?: unknown; description?: unknown }): string | null {
  const source = cleanText(asset.source);
  if (source.startsWith('cloud:')) {
    const [id] = source.slice('cloud:'.length).split(':', 1);
    if (id?.trim()) return id.trim();
  }
  const description = typeof asset.description === 'string' ? asset.description : '';
  const match = description.match(/^云端来源：\s*(\S+)/m);
  return match?.[1]?.trim() || null;
}

/** Normalize persisted `node.data.styleRefs` into deduplicated, validated entries. */
export function normalizeNodeStyleRefs(raw: unknown): NodeStyleRef[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: NodeStyleRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = cleanText(row.id);
    const name = cleanText(row.name);
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const source: 'cloud' | 'local' = row.source === 'local' ? 'local' : 'cloud';
    const rawPrompt = stripCloudMetadataLines(row.promptText);
    const promptText = rawPrompt || name;
    const revision = cleanText(row.revision);
    const variant = cleanText(row.variant);
    const coverUrl = cleanText(row.coverUrl);
    const subCategory = cleanText(row.subCategory);
    const subCategoryLabel = cleanText(row.subCategoryLabel);
    const pack = cleanText(row.pack);
    const tags = cleanTags(row.tags);
    out.push({
      id,
      source,
      name,
      promptText,
      ...(revision ? { revision, variant } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      ...(subCategory ? { subCategory } : {}),
      ...(subCategoryLabel ? { subCategoryLabel } : {}),
      ...(pack ? { pack } : {}),
      ...(tags ? { tags } : {}),
    });
  }
  return out;
}

/** Join unique style prompt context lines for attached styles. */
export function formatStylePromptContext(styleRefs: unknown): string {
  const normalized = normalizeNodeStyleRefs(styleRefs);
  if (normalized.length === 0) return '';
  const prompts: string[] = [];
  const seen = new Set<string>();
  for (const ref of normalized) {
    const text = ref.promptText.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    prompts.push(text);
  }
  return prompts.join('\n');
}

/** Concatenate local user prompt instructions with style prompt context without polluting the UI input. */
export function composeLocalPromptWithStyles(localInstruction: string, styleRefs: unknown): string {
  const userText = localInstruction.trim();
  const styleContext = formatStylePromptContext(styleRefs);
  if (!styleContext) return userText;
  if (!userText) return styleContext;
  return `${userText}\n\n${styleContext}`;
}
