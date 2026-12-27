import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import { resolveVideoAbsolutePath } from '../videoDeconstruct/service.ts';
import { AudioExtractError } from './errors.ts';
import type { ExtractAudioRequest, ExtractAudioResult } from './schema.ts';

export interface AudioExtractServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  /** Optional project-local persister; moves extracted audio into `<ProjectRoot>/artifacts/`. */
  persistProjectMedia?: PersistProjectMediaFn;
}

export function createAudioExtractService(deps: AudioExtractServiceDeps) {
  return async (workspaceId: string, input: Required<ExtractAudioRequest>): Promise<ExtractAudioResult> => {
    // 1. 验证工作区有效性
    deps.store.get(workspaceId);

    // 2. 解析源视频物理绝对路径
    const absVideoPath = resolveVideoAbsolutePath(deps, workspaceId, input.videoPath);
    if (!absVideoPath || !existsSync(absVideoPath)) {
      throw new AudioExtractError('video-not-found', '未找到指定视频文件', 404);
    }

    // 3. 准备目标音频目录与文件路径
    let audioDir: string;
    let getMediaUrl: (filename: string) => string;
    if (deps.mediaDir) {
      audioDir = join(deps.mediaDir, 'extracted-audio', workspaceId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/extracted-audio/${workspaceId}/${filename}`;
    } else {
      const baseDir = deps.store.workspacesDir || process.cwd();
      audioDir = join(baseDir, workspaceId, '.omnimux', 'media', 'extracted-audio');
      getMediaUrl = (filename: string) => localFileMediaUrl(join(audioDir, filename));
    }

    if (!existsSync(audioDir)) {
      try {
        mkdirSync(audioDir, { recursive: true });
      } catch {}
    }

    const filename = `audio_${Date.now()}_${randomUUID().slice(0, 8)}.${input.outputFormat}`;
    const destAudioPath = join(audioDir, filename);

    // 4. 获取视频处理执行器
    const videoProcess = deps.getSeam?.('videoProcess') as
      | { execute?: (args: Record<string, unknown>) => Promise<any> }
      | undefined;

    if (!videoProcess || typeof videoProcess.execute !== 'function') {
      throw new AudioExtractError('service-unavailable', '视频处理服务不可用，请检查视频插件配置', 503);
    }

    // 5. 调用 capability: 'audio_extract'
    let extractResult: any;
    try {
      extractResult = await videoProcess.execute({
        capability: 'audio_extract',
        input: {
          videoUrl: absVideoPath,
          outputFormat: input.outputFormat,
        },
        dest: destAudioPath,
      });
    } catch (err) {
      throw new AudioExtractError(
        'extract-failed',
        `音频提取执行失败: ${err instanceof Error ? err.message : String(err)}`,
        502,
      );
    }

    // 6. 检查无音轨边界场景
    if (extractResult?.result?.no_audio_stream === true) {
      return {
        noAudioStream: true,
        title: input.title,
      };
    }

    // 7. 成功返回产物信息（绑定项目时移入项目 artifacts/ 并返回项目文件 URL）
    const duration = typeof extractResult?.result?.duration === 'number'
      ? extractResult.result.duration
      : undefined;
    const hintMime = input.outputFormat === 'm4a' ? 'audio/mp4' : 'audio/mpeg';

    if (deps.persistProjectMedia) {
      let persisted;
      try {
        persisted = await deps.persistProjectMedia({
          workspaceId,
          sourcePath: destAudioPath,
          mode: 'move',
          bucket: 'artifacts',
          materialType: 'audio',
          filename: input.title || filename,
          mimeType: hintMime,
          durationSec: duration,
          lineage: {
            kind: 'audio_extract',
            sourceVideoNodeId: input.nodeId,
            format: input.outputFormat,
          },
        });
      } catch (err) {
        try {
          if (existsSync(destAudioPath)) unlinkSync(destAudioPath);
        } catch (unlinkErr) {
          console.debug?.('[audioExtract] Failed to remove staging audio:', unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr));
        }
        throw err;
      }
      if (persisted) {
        return {
          noAudioStream: false,
          audioPath: persisted.destAbs,
          mediaUrl: persisted.url,
          previewUrl: persisted.url,
          relativePath: persisted.relativePath,
          relPath: persisted.relPath,
          sha256: persisted.sha256,
          assetId: persisted.assetId,
          sizeBytes: persisted.sizeBytes,
          mimeType: persisted.mimeType,
          duration,
          format: input.outputFormat,
          title: input.title,
        };
      }
    }

    const mediaUrl = getMediaUrl(filename);
    const previewUrl = localFileMediaUrl(destAudioPath);

    return {
      noAudioStream: false,
      audioPath: destAudioPath,
      mediaUrl,
      previewUrl,
      duration,
      format: input.outputFormat,
      title: input.title,
    };
  };
}
