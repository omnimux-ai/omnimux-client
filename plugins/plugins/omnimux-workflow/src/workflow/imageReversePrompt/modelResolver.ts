/**
 * Select an image-capable text analysis model strictly from the Hub model catalog seam.
 * Mirrors `analyzeModel.ts` without pinning any hardcoded model identifier.
 */
import type { ModelExecutionStatus } from '../../shared/api.ts';

interface AnalysisCatalogView {
  text?: unknown;
  models?: unknown;
  defaults?: { analysis?: unknown };
  toolModel?: unknown;
}

export type ImageAnalyzeModelSource = 'image-modality' | 'analysis-default' | 'tool-model';
export type ImageAnalyzeModelFailure = 'catalog-unavailable' | 'no-image-model';

export interface ImageAnalyzeModelResolution {
  ok: boolean;
  modelId: string;
  source: ImageAnalyzeModelSource | '';
  reason: ImageAnalyzeModelFailure | '';
  deferToHub?: boolean;
}

const NO_MODEL: ImageAnalyzeModelResolution = { ok: false, modelId: '', source: '', reason: 'no-image-model' };
const NO_CATALOG: ImageAnalyzeModelResolution = { ok: false, modelId: '', source: '', reason: 'catalog-unavailable' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function rowId(row: unknown): string {
  return isRecord(row) ? text(row.id) : '';
}

function isExecutable(row: unknown): boolean {
  if (!isRecord(row)) return false;
  if (row.selectable === false) return false;
  const status = text(row.executionStatus) as ModelExecutionStatus | '';
  return status !== 'unverified' && status !== 'unsupported';
}

function acceptsImage(row: unknown): boolean {
  if (!isRecord(row)) return false;
  const capability = row.inputCapability;
  if (!isRecord(capability) || !Array.isArray(capability.modalities)) return false;
  return capability.modalities.some((item) => typeof item === 'string' && item.trim() === 'image');
}

function analysisRows(catalog: AnalysisCatalogView): unknown[] {
  if (Array.isArray(catalog.text) && catalog.text.length > 0) return catalog.text;
  if (!Array.isArray(catalog.models)) return [];
  return catalog.models.filter((row) => {
    if (!isRecord(row) || !Array.isArray(row.operations)) return false;
    return row.operations.some((op) => isRecord(op) && isRecord(op.output) && text(op.output.type) === 'text');
  });
}

function validConfiguredToolModel(raw: unknown): string {
  const trimmed = text(raw);
  if (!trimmed || trimmed === 'auto') return '';
  const sep = trimmed.indexOf(':');
  if (sep <= 0) return '';
  const provider = trimmed.slice(0, sep).trim();
  const model = trimmed.slice(sep + 1).trim();
  return provider && model ? `${provider}:${model}` : '';
}

export function selectImageAnalyzeModel(catalog: unknown): ImageAnalyzeModelResolution {
  if (!isRecord(catalog)) return NO_CATALOG;
  const view: AnalysisCatalogView = catalog;
  const toolModel = validConfiguredToolModel(view.toolModel);
  if (toolModel) {
    return { ok: true, modelId: toolModel, source: 'tool-model', reason: '', deferToHub: true };
  }
  const rows = analysisRows(view);
  const executable = rows.filter(isExecutable);
  if (executable.length === 0) return rows.length > 0 ? NO_MODEL : NO_CATALOG;

  const recommended = isRecord(view.defaults) ? text(view.defaults.analysis) : '';
  const withImage = executable.filter(acceptsImage);
  if (withImage.length > 0) {
    const preferred = recommended ? withImage.find((row) => rowId(row) === recommended) : undefined;
    return { ok: true, modelId: rowId((preferred ?? withImage[0])!), source: 'image-modality', reason: '' };
  }

  if (recommended) {
    const recRow = executable.find((row) => rowId(row) === recommended);
    if (recRow) return { ok: true, modelId: rowId(recRow), source: 'analysis-default', reason: '' };
  }
  return NO_MODEL;
}

export function resolveImageAnalyzeModel(
  getSeam?: (name: string) => unknown,
): ImageAnalyzeModelResolution {
  if (typeof getSeam !== 'function') return NO_CATALOG;
  try {
    const seam = getSeam('modelCatalog');
    if (!isRecord(seam) || typeof seam.list !== 'function') return NO_CATALOG;
    return selectImageAnalyzeModel((seam.list as () => unknown)());
  } catch (error) {
    console.warn('[omnimux-workflow/image-reverse-prompt] modelCatalog unavailable:', error);
    return NO_CATALOG;
  }
}

export function describeImageAnalyzeModelFailure(resolution: ImageAnalyzeModelResolution): string {
  if (resolution.reason === 'catalog-unavailable') {
    return '未读取到可用的模型目录，请先在「模型设置」中同步模型目录后重试';
  }
  return '模型目录中没有可执行且支持图片输入的文本模型，请先在「模型设置」中启用支持图片输入的模型后重试';
}
