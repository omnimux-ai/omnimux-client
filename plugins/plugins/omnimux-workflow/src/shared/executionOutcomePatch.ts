/**
 * Shared execution outcome patch contract for canvas nodes.
 *
 * Used by both the Host authoritative writeback (`executionCanvasWriteback.ts`)
 * and the island controller (`useExecutionController.ts`) so both sides produce
 * identical durable fields and persistence signatures.
 */
import type { GenerationErrorDetail } from './api.ts';
import {
  extractProjectFileRevisionDigest,
  isBlobUrl,
  looksAbsolutePath,
  normalizeSafeRelPath,
  normalizeSha256,
} from './localMedia.ts';

export interface ExecutionMediaAsset {
  type: 'image' | 'video' | 'audio';
  url: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number;
  [key: string]: unknown;
}

export interface ExecutionNodeOutput {
  mediaAssets?: Array<ExecutionMediaAsset>;
  text?: string;
  relativePath?: string;
  relPath?: string;
  sha256?: string;
  assetId?: string;
  simulated?: boolean;
}

/**
 * Node `data` keys owned by execution outcome writeback.
 *
 * Frontend version rebase (`rebaseExecutionWrite.ts`) only auto-merges remote
 * advances whose entire diff stays inside this whitelist.
 */
export const EXECUTION_OUTCOME_FIELDS: ReadonlySet<string> = new Set([
  'executionStatus',
  'executionError',
  'executionProgress',
  'executionProgressMessage',
  'executionPreviewUrl',
  'lastExecutionId',
  'taskId',
  'simulated',
  'generatedContent',
  'mediaAssets',
  'mediaUrl',
  'thumbnailUrl',
  'outputThumbnailUrl',
  'coverUrl',
  'relativePath',
  'relPath',
  'sha256',
  'assetId',
  'realPath',
  'real_path',
  'fileMissing',
  'fileCorrupted',
  'isOffline',
  'probeStatus',
  'mimeType',
  'sizeBytes',
  'durationSec',
]);

/** Transient progress fields cleared whenever a node settles. */
export const EXECUTION_PROGRESS_CLEAR_PATCH: Readonly<Record<string, undefined>> = {
  executionProgress: undefined,
  executionProgressMessage: undefined,
  executionPreviewUrl: undefined,
};

/** Extract execution id from a `taskId` written as `exec-<executionId>`. */
export function executionIdFromTaskId(taskId: unknown): string | undefined {
  if (typeof taskId !== 'string' || !taskId.startsWith('exec-') || taskId.length <= 5) {
    return undefined;
  }
  return taskId.slice(5);
}

/**
 * Normalize output media assets for durable canvas persistence.
 *
 * Strips host-private absolute paths and transient `blob:` URLs and aligns
 * `relativePath` / `relPath` / `sha256` with `persistSanitize.ts`.
 */
export function sanitizeOutputMediaAssetsForPersist(
  assets: ReadonlyArray<ExecutionMediaAsset>,
  opts: { relativePath?: string; sha256?: string; assetId?: string } = {},
): Array<Record<string, unknown>> {
  const cleaned: Array<Record<string, unknown>> = [];
  for (const asset of assets) {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) continue;
    const row: Record<string, unknown> = { ...asset };
    delete row.realPath;
    delete row.real_path;
    if (typeof row.path === 'string' && looksAbsolutePath(row.path)) delete row.path;
    if (isBlobUrl(row.url)) delete row.url;
    if (opts.relativePath) {
      row.relativePath = opts.relativePath;
      row.relPath = opts.relativePath;
      if (opts.assetId) row.assetId = opts.assetId;
    } else {
      const rowRel = normalizeSafeRelPath(row.relativePath ?? row.relPath);
      if (rowRel) {
        row.relativePath = rowRel;
        row.relPath = rowRel;
      } else {
        delete row.relativePath;
        delete row.relPath;
      }
    }
    const rowSha256 =
      normalizeSha256(row.sha256)
      ?? opts.sha256
      ?? extractProjectFileRevisionDigest(row.url);
    if (rowSha256) row.sha256 = rowSha256;
    else delete row.sha256;
    if (row.url || row.relativePath || row.relPath || row.sha256) {
      cleaned.push(row);
    }
  }
  return cleaned;
}

/**
 * Map a node execution output payload onto canvas `node.data` fields.
 */
export function buildExecutionNodeOutputPatch(
  output: ExecutionNodeOutput,
  basePatch: Record<string, unknown> = {},
  opts: { forPersist?: boolean } = {},
): { patch: Record<string, unknown>; hasPrimaryAsset: boolean } {
  const patch: Record<string, unknown> = { ...basePatch };
  patch.simulated = output.simulated === true ? true : undefined;
  if (typeof output.text === 'string') patch.generatedContent = output.text;
  const first = output.mediaAssets?.[0];
  if (output.mediaAssets && output.mediaAssets.length > 0 && first) {
    if (first.url && !(opts.forPersist && isBlobUrl(first.url))) {
      patch.mediaUrl = first.url;
      // A new video output must not inherit a poster from the previous output.
      if (first.type === 'video') {
        patch.thumbnailUrl = undefined;
        patch.outputThumbnailUrl = undefined;
        patch.coverUrl = undefined;
      }
    }
    const relativePath = normalizeSafeRelPath(
      output.relativePath ?? output.relPath ?? first.relativePath ?? first.relPath,
    );
    const sha256 = normalizeSha256(
      output.sha256 ?? first.sha256 ?? extractProjectFileRevisionDigest(first.url),
    );
    const assetId = output.assetId || first.assetId;
    if (opts.forPersist) {
      const cleaned = sanitizeOutputMediaAssetsForPersist(output.mediaAssets, { relativePath, sha256, assetId });
      patch.mediaAssets = cleaned.length > 0 ? cleaned : undefined;
    } else {
      patch.mediaAssets = output.mediaAssets;
    }
    patch.relativePath = relativePath;
    patch.relPath = relativePath;
    patch.sha256 = sha256;
    patch.assetId = assetId || undefined;
    patch.realPath = undefined;
    patch.real_path = undefined;
    patch.fileMissing = undefined;
    patch.fileCorrupted = undefined;
    patch.isOffline = undefined;
    patch.probeStatus = undefined;
    if (first.mimeType) patch.mimeType = first.mimeType;
    if (first.sizeBytes !== undefined) patch.sizeBytes = first.sizeBytes;
    if (first.durationSec !== undefined) patch.durationSec = first.durationSec;
  }
  return { patch, hasPrimaryAsset: Boolean(first) };
}

/** Build the durable patch for a completed node execution. */
export function buildNodeCompletedPatch(
  executionId: string,
  output: ExecutionNodeOutput,
  opts: { forPersist?: boolean } = {},
): { patch: Record<string, unknown>; hasPrimaryAsset: boolean } {
  const basePatch: Record<string, unknown> = {
    executionStatus: 'completed',
    executionError: undefined,
    lastExecutionId: executionId,
    taskId: 'exec-' + executionId,
    ...EXECUTION_PROGRESS_CLEAR_PATCH,
  };
  if (!opts.forPersist) {
    basePatch.executionErrorDetail = undefined;
  }
  return buildExecutionNodeOutputPatch(output, basePatch, opts);
}

/**
 * Build the durable patch for a failed node execution.
 *
 * Intentionally leaves `taskId` untouched because feed-slot and text-node
 * contracts treat `taskId` as the completed output identity.
 */
export function buildNodeFailedPatch(
  executionId: string,
  errorMessage: string,
  opts: { errorDetail?: GenerationErrorDetail; forPersist?: boolean } = {},
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    executionStatus: 'error',
    executionError: errorMessage,
    lastExecutionId: executionId,
    ...EXECUTION_PROGRESS_CLEAR_PATCH,
  };
  if (!opts.forPersist) {
    patch.executionErrorDetail = opts.errorDetail;
  }
  return patch;
}

/** Build the durable patch for a skipped or cancelled node execution. */
export function buildNodeSkippedPatch(
  executionId?: string,
  opts: { forPersist?: boolean } = {},
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    executionStatus: 'skipped',
    executionError: undefined,
    ...EXECUTION_PROGRESS_CLEAR_PATCH,
  };
  if (executionId) {
    patch.lastExecutionId = executionId;
  }
  if (!opts.forPersist) {
    patch.executionErrorDetail = undefined;
  }
  return patch;
}

/** Apply a patch onto a shallow clone of `data`, deleting keys mapped to `undefined`. */
export function applyDataPatch(
  data: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...data };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}
