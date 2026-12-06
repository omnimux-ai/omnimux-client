/**
 * Move a settled generation tmp file into `<ProjectRoot>/artifacts/`
 * and register it on the project assets ledger. Never writes the global library.
 */
import { existsSync, openSync, readSync, closeSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { projectFileMediaUrl, sniffMediaExtension, sniffMimeType } from '../../shared/localMedia.ts';
import { assertProjectWriteSafe, resolveProjectPaths, toProjectRelativePath } from '../../projects/paths.ts';
import { readMediaContentDigest } from '../../projects/mediaRevision.ts';
import { moveFileIntoDir, uniqueImportedName } from '../ingest/IngestionPipeline.ts';
import { WorkflowStoreError } from '../workspace/WorkflowStoreError.ts';
import type { RegisterGeneratedAssetPayload } from '../workspace/ProjectAssetsStore.ts';
import type { ProjectAssetFileType } from '../../shared/projectAssets.ts';
import { buildMediaMetadata } from '../../shared/mediaMetadata.ts';
import { createWorkflowLogger } from './logger.ts';

export interface PersistGeneratedArtifactOpts {
  workspaceId: string;
  nodeId: string;
  nodeType: string;
  tmpAbs: string;
  materialType: 'image' | 'video' | 'audio';
  resolveProjectRoot: (workspaceId: string) => { path: string } | null;
  registerGenerated: (workspaceId: string, payload: RegisterGeneratedAssetPayload) => {
    items: Array<{ id: string; relative_path: string }>;
  };
  prompt?: string;
  modelId?: string;
  signal?: AbortSignal;
}

export interface PersistedGeneratedArtifact {
  relativePath: string;
  relPath: string;
  sha256: string;
  assetId: string;
  url: string;
  destAbs: string;
  name: string;
  /** Canonical MIME; null when unknown. */
  mimeType: string | null;
  /** Byte size; null when unknown. */
  sizeBytes: number | null;
  /** Duration seconds; null when unknown (generation path rarely measures). */
  durationSec: number | null;
}

const SNIFF_HEAD_BYTES = 512;
const logger = createWorkflowLogger('persistGeneratedArtifact');

function readTmpHead(tmpAbs: string): Uint8Array | undefined {
  if (!tmpAbs || !existsSync(tmpAbs)) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(tmpAbs, 'r');
    const buf = new Uint8Array(SNIFF_HEAD_BYTES);
    const n = readSync(fd, buf, 0, SNIFF_HEAD_BYTES, 0);
    if (n <= 0) return undefined;
    return n === SNIFF_HEAD_BYTES ? buf : buf.subarray(0, n);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close races
      }
    }
  }
}

function artifactFileName(nodeId: string, original: string, sniffedExt?: string): string {
  const safeNode = nodeId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'node';
  const stamp = Date.now();
  const ext = sniffedExt
    ? `.${sniffedExt.replace(/^\./, '')}`
    : (() => {
        const base = basename(original);
        const dot = base.lastIndexOf('.');
        return dot > 0 ? base.slice(dot) : '';
      })();
  return `${stamp}_${safeNode}${ext}`;
}

export async function persistGeneratedArtifact(
  opts: PersistGeneratedArtifactOpts,
): Promise<PersistedGeneratedArtifact> {
  const signal = opts.signal;
  signal?.throwIfAborted();
  const bound = opts.resolveProjectRoot(opts.workspaceId);
  if (!bound) {
    throw new WorkflowStoreError(
      'project-required',
      `workspace ${opts.workspaceId} is not bound to a local project`,
    );
  }
  const paths = resolveProjectPaths(bound.path);
  const head = readTmpHead(opts.tmpAbs);
  const sniffedExt = head ? sniffMediaExtension(head) : undefined;
  assertProjectWriteSafe(paths.artifactsDir, paths.projectRoot);
  mkdirSync(paths.artifactsDir, { recursive: true });
  const stagingDir = mkdtempSync(join(paths.artifactsDir, '.generated-'));
  try {
    const staged = await moveFileIntoDir({
      projectRoot: paths.projectRoot,
      destDir: stagingDir,
      sourceAbs: opts.tmpAbs,
      originalName: artifactFileName(opts.nodeId, opts.tmpAbs, sniffedExt),
      checkMedia: false,
      signal,
    });
    const digest = await readMediaContentDigest(staged.destAbs, signal);
    const name = uniqueImportedName(paths.artifactsDir, staged.name);
    const destAbs = join(paths.artifactsDir, name);
    const relativePath = toProjectRelativePath(paths.projectRoot, destAbs);
    const meta = buildMediaMetadata({
      mime: head ? sniffMimeType(head) : undefined,
      size: staged.size,
      filename: name,
      path: relativePath,
    });

    // Publishing the file and registering it run in the same turn. An abort
    // during copy or hashing leaves only this operation's private staging dir.
    assertProjectWriteSafe(staged.destAbs, paths.projectRoot);
    assertProjectWriteSafe(destAbs, paths.projectRoot);
    signal?.throwIfAborted();
    renameSync(staged.destAbs, destAbs);
    const document = opts.registerGenerated(opts.workspaceId, {
      relative_path: relativePath,
      name,
      type: opts.materialType as ProjectAssetFileType,
      size: meta.sizeBytes,
      mimeType: meta.mimeType,
      durationSec: meta.durationSec,
      sha256: digest,
      lineage: {
        generatorNodeId: opts.nodeId,
        generatorNodeType: opts.nodeType,
        modelId: opts.modelId || 'unknown',
        prompt: opts.prompt,
        canvasId: opts.workspaceId,
        generatedAt: new Date().toISOString(),
      },
    });
    return {
      relativePath,
      relPath: relativePath,
      sha256: digest,
      assetId: document.items.find((row) => row.relative_path === relativePath)?.id ?? name,
      url: projectFileMediaUrl(opts.workspaceId, relativePath, digest),
      destAbs,
      name,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      durationSec: meta.durationSec,
    };
  } finally {
    try {
      rmSync(stagingDir, { recursive: true, force: true });
    } catch (error) {
      logger.warn('failed to remove generated artifact staging directory', { code: (error as NodeJS.ErrnoException).code });
    }
  }
}
