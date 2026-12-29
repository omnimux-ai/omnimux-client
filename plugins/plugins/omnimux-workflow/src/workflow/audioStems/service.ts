import { copyFile, lstat, mkdir, rename, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import type {
  AudioStemKind,
  AudioStemsResult,
  SeparatedStemAsset,
} from '../../shared/audioTools/audioStemsContract.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import { resolveStrictAudioSource } from '../media/resolveSafeAudioSource.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { AudioStemsError, audioStemsFailure } from './errors.ts';
import type { ParsedAudioStemsRequest } from './schema.ts';

export interface AudioStemsServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  persistProjectMedia?: PersistProjectMediaFn;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const RETRYABLE_RM_CODES = new Set(['EBUSY', 'ENOTEMPTY', 'EPERM']);
const logger = createWorkflowLogger('audio-stems');

async function removeDirWithRetry(dirPath: string): Promise<void> {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await rm(dirPath, { recursive: true, force: true });
      return;
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : '';
      if (attempt >= maxAttempts || !RETRYABLE_RM_CODES.has(code)) {
        logger.debug('failed to remove audio stems staging dir', { code: code || 'unknown', attempt });
        return;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 40 * attempt));
    }
  }
}

async function safeUnlink(filePath: string): Promise<void> {
  await unlink(filePath).catch((err) => {
    logger.debug('failed to unlink staging stem file', {
      code: err instanceof Error ? err.name : 'unknown',
    });
  });
}

async function ensureRegularNonEmptyFile(filePath: string, label: string): Promise<number> {
  try {
    const info = await lstat(filePath);
    if (info.isSymbolicLink() || !info.isFile() || info.size <= 0) {
      throw new Error('invalid stem output');
    }
    return info.size;
  } catch {
    throw new AudioStemsError('separate-failed', `人声分离未生成有效的${label}文件，请重试`, 502);
  }
}

async function moveFileAcrossOrSameFs(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
      await copyFile(src, dest);
      await safeUnlink(src);
      return;
    }
    throw err;
  }
}

export function createAudioStemsService(deps: AudioStemsServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedAudioStemsRequest,
    signal?: AbortSignal,
  ): Promise<AudioStemsResult> => {
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new AudioStemsError('invalid-id', '工作区标识无效', 400);
    }
    const workspace = deps.store.get(workspaceId);

    const videoProcess = deps.getSeam?.('videoProcess') as
      | {
          execute?: (args: Record<string, unknown>) => Promise<{
            result?: { no_audio_stream?: boolean; durationSeconds?: number };
          }>;
        }
      | undefined;
    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new AudioStemsError('service-unavailable', '音频处理服务不可用，请检查视频插件配置', 503);
    }

    const resolved = await resolveStrictAudioSource(
      deps,
      workspaceId,
      input.nodeId,
      input.audioPath,
      workspace,
      signal,
    );
    if (!resolved.ok) {
      throw new AudioStemsError(resolved.code, resolved.message, resolved.status);
    }

    let containmentRoot: string;
    let stemsBaseDir: string;
    let getMediaUrl: (filename: string) => string;
    let isManagedMediaDir = false;
    if (deps.mediaDir) {
      containmentRoot = deps.mediaDir;
      stemsBaseDir = join(deps.mediaDir, 'audio-stems', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/audio-stems/${workspaceId}/${filename}`;
      isManagedMediaDir = true;
    } else {
      const baseDir = deps.store.workspacesDir;
      if (!baseDir) {
        throw new AudioStemsError('service-unavailable', '工作区存储目录未配置，无法保存分离结果', 503);
      }
      containmentRoot = join(baseDir, workspaceId);
      stemsBaseDir = join(containmentRoot, '.omnimux', 'media', 'audio-stems');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(stemsBaseDir, filename));
    }

    let safeBaseDir: string;
    try {
      safeBaseDir = await resolveSafeProjectPath(stemsBaseDir, containmentRoot, signal, { rejectSymlinks: true });
      await mkdir(safeBaseDir, { recursive: true });
    } catch {
      throw new AudioStemsError('separate-failed', '人声分离输出目录创建失败', 500);
    }

    const stamp = `${Date.now()}_${randomUUID().slice(0, 8)}`;
    let safeStagingDir: string;
    try {
      safeStagingDir = await resolveSafeProjectPath(
        join(stemsBaseDir, `staging_${stamp}`),
        containmentRoot,
        signal,
        { rejectSymlinks: true },
      );
    } catch {
      throw new AudioStemsError('separate-failed', '人声分离临时目录路径不安全', 500);
    }

    const wantedKinds: AudioStemKind[] =
      input.mode === 'both' ? ['vocals', 'music'] : [input.mode];
    const stagedDestByKind = new Map<AudioStemKind, { filename: string; destPath: string }>();
    const persistedPaths: string[] = [];

    try {
      signal?.throwIfAborted();
      await mkdir(safeStagingDir, { recursive: true });

      let stemRes: { result?: { no_audio_stream?: boolean; durationSeconds?: number } } | undefined;
      try {
        stemRes = await videoProcess.execute({
          capability: 'audio_stems',
          input: { audioUrl: resolved.pathOrUrl },
          dest: safeStagingDir,
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (error instanceof AudioStemsError) throw error;
        const mapped = audioStemsFailure(error);
        throw new AudioStemsError(mapped.body.code, mapped.body.message, mapped.status);
      }

      signal?.throwIfAborted();
      if (stemRes?.result?.no_audio_stream === true) {
        throw new AudioStemsError('no-audio-stream', '源音频未检测到有效音轨，无法分离', 422);
      }

      const stemDuration =
        typeof stemRes?.result?.durationSeconds === 'number' && Number.isFinite(stemRes.result.durationSeconds)
          ? stemRes.result.durationSeconds
          : input.durationSeconds;

      const sizeByKind = new Map<AudioStemKind, number>();
      for (const kind of wantedKinds) {
        const pickedSource = await resolveSafeProjectPath(
          join(safeStagingDir, `${kind}.wav`),
          safeStagingDir,
          signal,
          { rejectSymlinks: true },
        ).catch(() => {
          throw new AudioStemsError('separate-failed', '分轨输出路径不安全', 500);
        });
        const label = kind === 'vocals' ? '人声' : '伴奏';
        const sizeBytes = await ensureRegularNonEmptyFile(pickedSource, label);
        const filename = `stem_${kind}_${stamp}.wav`;
        const destPath = await resolveSafeProjectPath(
          join(stemsBaseDir, filename),
          containmentRoot,
          signal,
          { rejectSymlinks: true },
        );
        await moveFileAcrossOrSameFs(pickedSource, destPath);
        stagedDestByKind.set(kind, { filename, destPath });
        sizeByKind.set(kind, sizeBytes);
      }

      const assets: Partial<Record<AudioStemKind, SeparatedStemAsset>> = {};
      for (const kind of wantedKinds) {
        const target = stagedDestByKind.get(kind)!;
        const sizeBytes = sizeByKind.get(kind)!;
        if (deps.persistProjectMedia) {
          const persisted = await deps.persistProjectMedia({
            workspaceId,
            sourcePath: target.destPath,
            mode: 'move',
            bucket: 'artifacts',
            materialType: 'audio',
            filename: target.filename,
            mimeType: 'audio/wav',
            ...(stemDuration !== undefined ? { durationSec: stemDuration } : {}),
            ...(signal ? { signal } : {}),
            lineage: {
              kind: 'audio_separate_stems',
              stemKind: kind,
              sourceAudioNodeId: input.nodeId,
            },
          });
          if (persisted) {
            persistedPaths.push(target.destPath);
            assets[kind] = {
              kind,
              path: persisted.destAbs,
              mediaUrl: persisted.url,
              previewUrl: persisted.url,
              relativePath: persisted.relativePath,
              relPath: persisted.relPath,
              sha256: persisted.sha256,
              assetId: persisted.assetId,
              mimeType: 'audio/wav',
              sizeBytes: persisted.sizeBytes ?? sizeBytes,
              ...(stemDuration !== undefined ? { duration: stemDuration } : {}),
              format: 'wav',
            };
            continue;
          }
        }
        const mediaUrl = getMediaUrl(target.filename);
        assets[kind] = {
          kind,
          path: target.destPath,
          mediaUrl,
          previewUrl: isManagedMediaDir ? mediaUrl : localFileMediaUrl(target.destPath),
          mimeType: 'audio/wav',
          sizeBytes,
          ...(stemDuration !== undefined ? { duration: stemDuration } : {}),
          format: 'wav',
        };
      }

      return {
        mode: input.mode,
        ...(assets.vocals ? { vocals: assets.vocals } : {}),
        ...(assets.music ? { music: assets.music } : {}),
        ...(input.title ? { title: input.title } : {}),
      };
    } catch (error) {
      for (const [, target] of stagedDestByKind) {
        if (!persistedPaths.includes(target.destPath)) {
          await safeUnlink(target.destPath);
        }
      }
      throw error;
    } finally {
      await removeDirWithRetry(safeStagingDir);
    }
  };
}
