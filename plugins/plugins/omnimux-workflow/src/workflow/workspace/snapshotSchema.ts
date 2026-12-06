/**
 * Workspace snapshot zod schema.
 *
 * - Read side is lenient: unknown fields are stripped, defaults applied.
 * - Write side is strict: the canonical shape is re-validated before flush.
 *
 * zod is a *build-time* dependency: esbuild bundles it into dist/index.js,
 * so the installed host runtime has zero third-party requires.
 */
import { z } from 'zod';
import {
  DEFAULT_CANVAS_SETTINGS,
  SNAPSHOT_SCHEMA_VERSION,
} from '../../shared/canvasTypes.ts';
import { normalizeSafeRelPath, normalizeSha256 } from '../../shared/localMedia.ts';

export const sha256HexSchema = z
  .string()
  .transform((value, ctx) => {
    const normalized = normalizeSha256(value);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'sha256 must be a 64-character hexadecimal digest',
      });
      return z.NEVER;
    }
    return normalized;
  });

export const safeRelPathSchema = z
  .string()
  .transform((value, ctx) => {
    const normalized = normalizeSafeRelPath(value);
    if (!normalized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'path must be a non-empty project-relative POSIX path without traversal',
      });
      return z.NEVER;
    }
    return normalized;
  });

export const persistedMediaAssetSchema = z.object({
  type: z.string().min(1).optional(),
  url: z.string().optional(),
  path: z.string().optional(),
  relativePath: z.unknown().optional(),
  relPath: z.unknown().optional(),
  sha256: z.unknown().optional(),
  assetId: z.string().optional(),
  mimeType: z.string().nullable().optional(),
  sizeBytes: z.number().nullable().optional(),
  durationSec: z.number().nullable().optional(),
}).passthrough();

function isBlankOrAbsent(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function normalizeDurableMediaFields(
  record: Record<string, unknown>,
  ctx: z.RefinementCtx,
  prefix: Array<string | number> = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...record };

  const hasRelativePath = !isBlankOrAbsent(record.relativePath);
  const hasRelPath = !isBlankOrAbsent(record.relPath);
  let normRelative: string | undefined;
  let normRel: string | undefined;

  if (hasRelativePath) {
    normRelative = normalizeSafeRelPath(record.relativePath);
    if (!normRelative) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...prefix, 'relativePath'],
        message: 'relativePath must be a safe project-relative POSIX path',
      });
    }
  }
  if (hasRelPath) {
    normRel = normalizeSafeRelPath(record.relPath);
    if (!normRel) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...prefix, 'relPath'],
        message: 'relPath must be a safe project-relative POSIX path',
      });
    }
  }
  if (normRelative && normRel && normRelative !== normRel) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [...prefix, 'relPath'],
      message: 'relPath must match relativePath when both are specified',
    });
  }

  const canonicalRel = normRelative ?? normRel;
  if (canonicalRel) {
    out.relativePath = canonicalRel;
    out.relPath = canonicalRel;
  } else if (!hasRelativePath && !hasRelPath) {
    delete out.relativePath;
    delete out.relPath;
  }

  if (!isBlankOrAbsent(record.sha256)) {
    const normDigest = normalizeSha256(record.sha256);
    if (!normDigest) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...prefix, 'sha256'],
        message: 'sha256 must be a 64-character hexadecimal digest',
      });
    } else {
      out.sha256 = normDigest;
    }
  } else {
    delete out.sha256;
  }

  return out;
}

const canvasNodeDataSchema = z
  .record(z.string(), z.unknown())
  .default({})
  .transform((data, ctx) => {
    const next = normalizeDurableMediaFields(data, ctx);
    if (Array.isArray(data.mediaAssets)) {
      next.mediaAssets = data.mediaAssets.map((entry, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return entry;
        }
        return normalizeDurableMediaFields(
          entry as Record<string, unknown>,
          ctx,
          ['mediaAssets', index],
        );
      });
    }
    return next;
  });

export const canvasNodeSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  position: z.object({
    x: z.number(),
    y: z.number(),
  }),
  data: canvasNodeDataSchema,
  selected: z.boolean().optional(),
  draggable: z.boolean().optional(),
  selectable: z.boolean().optional(),
  deletable: z.boolean().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  parentId: z.string().optional(),
  extent: z.union([
    z.literal('parent'),
    z.tuple([z.number(), z.number(), z.number(), z.number()]),
  ]).optional(),
  zIndex: z.number().optional(),
  style: z.record(z.string(), z.unknown()).optional(),
});

export const canvasEdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z.string().nullish(),
  targetHandle: z.string().nullish(),
  type: z.string().optional(),
  animated: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()).optional(),
  style: z.record(z.string(), z.unknown()).optional(),
});

export const canvasSettingsSchema = z.object({
  maxParallel: z.number().int().min(1).max(16),
  failStrategy: z.enum(['fail-fast', 'continue']),
});

export const workspaceSnapshotSchema = z.object({
  schemaVersion: z.union([z.literal(2), z.literal(SNAPSHOT_SCHEMA_VERSION)]),
  id: z.string().min(1),
  name: z.string().min(1).max(200),
  version: z.number().int().min(0),
  nodes: z.array(canvasNodeSchema),
  edges: z.array(canvasEdgeSchema),
  settings: canvasSettingsSchema.default({ ...DEFAULT_CANVAS_SETTINGS }),
  metadata: z.object({
    createdAt: z.string(),
    updatedAt: z.string(),
    nodeCount: z.number().int().min(0),
  }),
});

export type ParsedWorkspaceSnapshot = z.infer<typeof workspaceSnapshotSchema>;


/** Client-supplied execution graph snapshot (create request without save barrier). */
export const executionGraphSchema = z.object({
  nodes: z.array(canvasNodeSchema),
  edges: z.array(canvasEdgeSchema),
});
