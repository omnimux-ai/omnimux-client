import { randomUUID } from 'node:crypto';
import { mkdir, rm, rmdir, stat, unlink } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import {
  type HTableAttachment,
  type HTableCellValue,
  type HTableColumn,
  type HTableDocument,
  type HTableRow,
  newColumnId,
  newRowId,
} from '../../shared/types/htable.ts';
import { TablePathError, resolveTableAbsPath, resolveTableRelativePath } from '../storage/tablePath.ts';
import { TableStorageService } from '../storage/TableStorageService.ts';
import { mutateWorkspaceGraph } from '../graph/GraphMutator.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import { resolveSafeProjectPath } from '../../projects/paths.ts';
import type { CanvasInputMutation, CanvasNode } from '../../shared/graph/canvasInputMutationGateway.ts';
import type { CanvasWorkspaceSnapshot, SerializedCanvasEdge } from '../../shared/canvasTypes.ts';
import {
  findTargetNodeReuseBlock,
  readTargetNodeId,
  type TargetNodeReuseBlock,
} from '../videoDeconstruct/service.ts';
import { WORKFLOW_VIDEO_DECONSTRUCT_SKILL } from '../workflowSkills.ts';
import { describeVideoAnalyzeFailure } from '../videoAnalyzeFailure.ts';
import { describeVideoAnalyzeModelFailure, resolveVideoAnalyzeModel } from '../analyzeModel.ts';
import type { HeadlessSkillSeam } from '../videoAnalysisSchema.ts';
import { parseTimeRangeSeconds } from '../videoStoryboard/service.ts';
import {
  computeAsyncVideoFingerprint,
  isPublicRemoteVideoUrl,
  resolveContainedVideoRef,
} from '../videoReversePrompt/service.ts';
import {
  VIDEO_BREAKDOWN_SCHEMA,
  buildBreakdownColumns,
  buildVideoBreakdownInput,
  formatBreakdownShotCell,
  normalizeVideoBreakdownShots,
  type BreakdownAudioSummary,
  type BreakdownForensicsSummary,
  type BreakdownSceneSummary,
} from '../../shared/videoTools/breakdownContract.ts';
import { VideoBreakdownError } from './errors.ts';
import type { BreakdownVideoResult, ParsedBreakdownVideoRequest } from './schema.ts';

export interface VideoBreakdownServiceDeps {
  store: WorkspaceStore;
  mediaDir?: string;
  getSeam?: (name: string) => unknown;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  persistProjectMedia?: PersistProjectMediaFn;
  resolveVideoPath?: (workspaceId: string, videoPath: string) => Promise<string | null> | string | null;
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const BREAKDOWN_ORIGIN = 'video_frame_breakdown';
const logger = createWorkflowLogger('video-breakdown');

const TARGET_NODE_REUSE_MESSAGES: Record<TargetNodeReuseBlock, string> = {
  'non-table': 'targetNodeId 已被非表格节点占用',
  'foreign-origin': 'targetNodeId 已被其它来源的节点占用',
  'foreign-source': 'targetNodeId 已被其它视频节点的下游表格占用',
};

function isSingleLabelHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    return !host || (!host.includes('.') && !host.includes(':'));
  } catch {
    return true;
  }
}

async function fileSizeIfExists(absPath: string): Promise<number> {
  try {
    const info = await stat(absPath);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
}

async function extractBreakdownFrame(
  videoPath: string,
  timeSec: number,
  destPath: string,
  videoProcess?: { execute?: (args: Record<string, unknown>) => Promise<any> },
): Promise<boolean> {
  if (typeof videoProcess?.execute !== 'function') return false;
  try {
    await videoProcess.execute({
      capability: 'video_thumbnail_extract',
      input: {
        videoUrl: videoPath,
        timeSeconds: Math.max(0, timeSec),
        maxEdge: 640,
      },
      dest: destPath,
    });
    return (await fileSizeIfExists(destPath)) > 500;
  } catch {
    return false;
  }
}

function summarizeForensics(raw: unknown): BreakdownForensicsSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = (raw as { result?: Record<string, unknown> }).result ?? (raw as Record<string, unknown>);
  const shots = Array.isArray(r.shots) ? r.shots : [];
  const shotCount = shots.length || (typeof r.shotCount === 'number' ? r.shotCount : undefined);
  let avgShotDurationSec: number | undefined;
  if (shots.length > 0) {
    const durations = shots
      .map((s) => (s && typeof s === 'object' ? Number((s as Record<string, unknown>).durationSeconds ?? (s as Record<string, unknown>).duration) : Number.NaN))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (durations.length > 0) {
      avgShotDurationSec = durations.reduce((a, b) => a + b, 0) / durations.length;
    }
  }
  const summary: BreakdownForensicsSummary = {
    ...(typeof shotCount === 'number' ? { shotCount } : {}),
    ...(typeof avgShotDurationSec === 'number' ? { avgShotDurationSec } : {}),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

function summarizeAudio(raw: unknown): BreakdownAudioSummary | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = (raw as { result?: Record<string, unknown> }).result ?? (raw as Record<string, unknown>);
  const hasAudio = typeof r.hasAudio === 'boolean'
    ? r.hasAudio
    : typeof r.audioPresent === 'boolean'
      ? r.audioPresent
      : undefined;
  const bpm = typeof r.bpm === 'number' && Number.isFinite(r.bpm)
    ? r.bpm
    : typeof r.tempoBpm === 'number' && Number.isFinite(r.tempoBpm)
      ? r.tempoBpm
      : undefined;
  const summary: BreakdownAudioSummary = {
    ...(hasAudio !== undefined ? { hasAudio } : {}),
    ...(bpm !== undefined ? { bpm } : {}),
  };
  return Object.keys(summary).length > 0 ? summary : undefined;
}

export function createVideoBreakdownService(deps: VideoBreakdownServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedBreakdownVideoRequest,
    signal?: AbortSignal,
  ): Promise<BreakdownVideoResult> => {
    signal?.throwIfAborted();
    if (!WORKSPACE_ID_RE.test(workspaceId)) {
      throw new VideoBreakdownError('invalid-id', '工作区标识无效', 400);
    }
    const snapshot = deps.store.get(workspaceId);

    const targetNodeId = readTargetNodeId(input);
    if (targetNodeId) {
      const block = findTargetNodeReuseBlock(
        (snapshot.nodes || []) as CanvasNode[],
        targetNodeId,
        input.nodeId,
        BREAKDOWN_ORIGIN,
      );
      if (block) {
        throw new VideoBreakdownError('invalid-request', TARGET_NODE_REUSE_MESSAGES[block], 400);
      }
    }

    let absVideoPath: string;
    if (deps.resolveVideoPath) {
      const resolved = await deps.resolveVideoPath(workspaceId, input.videoPath);
      if (!resolved) {
        throw new VideoBreakdownError('video-not-found', '未找到指定视频文件', 404);
      }
      if (/^https?:\/\//i.test(resolved) && (!isPublicRemoteVideoUrl(resolved) || isSingleLabelHost(resolved))) {
        throw new VideoBreakdownError('path-denied', '不支持内网或回环地址视频链接', 400);
      }
      absVideoPath = resolved;
    } else {
      if (/^https?:\/\//i.test(input.videoPath.trim()) && isSingleLabelHost(input.videoPath.trim())) {
        throw new VideoBreakdownError('path-denied', '不支持内网或回环地址视频链接', 400);
      }
      const ref = await resolveContainedVideoRef(deps, workspaceId, input.nodeId, input.videoPath, snapshot, signal);
      absVideoPath = ref.pathOrUrl;
    }

    const headlessSkill = deps.getSeam?.('headlessSkill') as HeadlessSkillSeam | undefined;
    if (!headlessSkill || typeof headlessSkill.run !== 'function') {
      throw new VideoBreakdownError(
        'analyze-unavailable',
        '视频理解能力不可用，请确认已启用执行中枢无头技能服务后重试',
        502,
      );
    }

    const analyzeModel = resolveVideoAnalyzeModel(deps.getSeam);
    if (!analyzeModel.ok || !analyzeModel.modelId) {
      throw new VideoBreakdownError(
        'analyze-model-unavailable',
        describeVideoAnalyzeModelFailure(analyzeModel),
        502,
      );
    }

    const currentNodes = (snapshot.nodes || []) as CanvasNode[];
    const existingNode = targetNodeId
      ? currentNodes.find((node) => {
          if (node.type !== 'table') return false;
          const d = node.data as Record<string, unknown> | undefined;
          return node.id === targetNodeId || d?.tableId === targetNodeId;
        })
      : undefined;
    const existingTableId = (existingNode?.data as Record<string, unknown> | undefined)?.tableId;
    const tableId = typeof existingTableId === 'string' && existingTableId.trim()
      ? existingTableId.trim()
      : (targetNodeId || `tbl_${randomUUID().slice(0, 8)}`);

    let tablePath: string;
    let tableAbsPath: string;
    try {
      tablePath = resolveTableRelativePath(tableId);
      tableAbsPath = resolveTableAbsPath(deps.store, workspaceId, tableId);
    } catch (err) {
      if (err instanceof TablePathError && err.code === 'invalid-id') {
        throw new VideoBreakdownError('invalid-request', '目标表格标识无效', 400);
      }
      throw err;
    }
    const title = input.title || '逐帧拉片';

    const runId = randomUUID().slice(0, 8);
    const tableFramesDir = deps.mediaDir
      ? join(deps.mediaDir, 'breakdown', tableId)
      : join(deps.store.workspacesDir, workspaceId, '.omnimux', 'media', 'breakdown', tableId);
    const framesDir = join(tableFramesDir, runId);
    const getMediaUrl = (relPath: string) =>
      deps.mediaDir
        ? `/omnimux-workflow/media/breakdown/${tableId}/${runId}/${relPath}`
        : localFileMediaUrl(join(framesDir, relPath));

    let createdStagingDir = false;
    let savedTable = false;
    const consumedStagingPaths = new Set<string>();
    const detectedFrames: Array<{ path: string; filename: string; url: string; timeSeconds: number }> = [];
    const scenes: BreakdownSceneSummary[] = [];
    let forensicsSummary: BreakdownForensicsSummary | undefined;
    let audioSummary: BreakdownAudioSummary | undefined;
    let persistedAnyFrame = false;

    try {
      await mkdir(framesDir, { recursive: true });
      createdStagingDir = true;

      const videoProcess = deps.getSeam?.('videoProcess') as
        | { execute?: (args: Record<string, unknown>) => Promise<any> }
        | undefined;

      if (typeof videoProcess?.execute === 'function') {
        try {
          const detectRes = await videoProcess.execute({
            capability: 'video_scene_detect',
            input: {
              videoUrl: absVideoPath,
              threshold: 0.35,
              classifyTransitions: true,
              extractFrames: true,
            },
            dest: framesDir,
          });
          if (Array.isArray(detectRes?.files)) {
            for (const f of detectRes.files) {
              if (!f || typeof f.path !== 'string') continue;
              let safePath: string;
              try {
                safePath = await resolveSafeProjectPath(f.path, framesDir, signal, { rejectSymlinks: true });
              } catch {
                continue;
              }
              const relFromFrames = relative(framesDir, safePath).split(sep).join('/');
              if (!relFromFrames || relFromFrames.startsWith('..') || relFromFrames.includes('/../')) {
                continue;
              }
              if ((await fileSizeIfExists(safePath)) > 500) {
                detectedFrames.push({
                  path: safePath,
                  filename: relFromFrames,
                  url: getMediaUrl(relFromFrames),
                  timeSeconds: typeof f.meta?.timeSeconds === 'number' ? f.meta.timeSeconds : 0,
                });
              }
            }
          }
          if (Array.isArray(detectRes?.result?.scenes)) {
            for (const sc of detectRes.result.scenes) {
              if (sc && typeof sc.start === 'number' && Number.isFinite(sc.start)) {
                scenes.push({
                  start: sc.start,
                  ...(typeof sc.end === 'number' && Number.isFinite(sc.end) ? { end: sc.end } : {}),
                  ...(typeof sc.transition === 'string' ? { transition: sc.transition } : {}),
                });
              }
            }
          }
        } catch (err) {
          logger.debug('optional video_scene_detect failed', { error: err instanceof Error ? err.message : String(err) });
        }

        if (input.dimensions.includes('motion')) {
          try {
            const fRes = await videoProcess.execute({
              capability: 'video_forensics',
              input: { videoUrl: absVideoPath, classifyTransitions: true },
            });
            forensicsSummary = summarizeForensics(fRes);
          } catch (err) {
            logger.debug('optional video_forensics failed', { error: err instanceof Error ? err.message : String(err) });
          }
        }

        if (input.dimensions.includes('music')) {
          try {
            const aRes = await videoProcess.execute({
              capability: 'audio_analyze',
              input: { mediaUrl: absVideoPath },
            });
            audioSummary = summarizeAudio(aRes);
          } catch (err) {
            logger.debug('optional audio_analyze failed', { error: err instanceof Error ? err.message : String(err) });
          }
        }
      }

      const inputFingerprint = await computeAsyncVideoFingerprint({
        workspaceId,
        nodeId: input.nodeId,
        mediaPathOrUrl: absVideoPath,
        model: analyzeModel.modelId,
      });
      const verifyFingerprint = async () => {
        const latestModel = analyzeModel.deferToHub ? resolveVideoAnalyzeModel(deps.getSeam) : analyzeModel;
        if (!latestModel.ok || !latestModel.modelId) return false;
        return (await computeAsyncVideoFingerprint({
          workspaceId,
          nodeId: input.nodeId,
          mediaPathOrUrl: absVideoPath,
          model: latestModel.modelId,
        })) === inputFingerprint;
      };

      let structuredData: unknown;
      let usedModel = analyzeModel.modelId;
      try {
        const res = await headlessSkill.run({
          skillName: WORKFLOW_VIDEO_DECONSTRUCT_SKILL,
          input: buildVideoBreakdownInput({
            title,
            dimensions: input.dimensions,
            locale: input.locale,
            scenes,
            forensics: forensicsSummary,
            audio: audioSummary,
          }),
          references: [{ type: 'video', pathOrUrl: absVideoPath }],
          outputSchema: VIDEO_BREAKDOWN_SCHEMA,
          modality: 'video',
          label: `逐帧拉片：${title}`,
          ownerPlugin: 'omnimux-workflow',
          targetId: `${workspaceId}:${input.nodeId}:breakdown`,
          inputFingerprint,
          verifyFingerprint,
          ...(analyzeModel.deferToHub ? {} : { model: analyzeModel.modelId }),
          ...(signal ? { signal } : {}),
        });
        const candidateModel = typeof res?.model === 'string' ? res.model.trim() : '';
        if (candidateModel) usedModel = candidateModel;
        if (res && 'mode' in res && res.mode !== undefined && res.mode !== 'live') {
          throw new VideoBreakdownError(
            'analyze-unavailable',
            '视频理解服务未处于实时执行模式，请检查执行中枢配置后重试',
            502,
          );
        }
        if (res?.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
          structuredData = res.data;
        }
      } catch (err) {
        if (err instanceof VideoBreakdownError) throw err;
        const errCode = err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
        if (errCode === 'headless-skill-stale-input') {
          throw new VideoBreakdownError('stale-input', '视频内容在拉片过程中发生变化，请重试', 409);
        }
        const failure = describeVideoAnalyzeFailure(err);
        logger.error('headlessSkill video breakdown failed', {
          code: failure.code,
          error: err instanceof Error ? err.message : String(err),
        });
        throw new VideoBreakdownError(failure.code, failure.message, 502);
      }

      signal?.throwIfAborted();
      if (!(await verifyFingerprint())) {
        throw new VideoBreakdownError('stale-input', '视频内容在拉片过程中发生变化，请重试', 409);
      }

      const shots = normalizeVideoBreakdownShots(structuredData);
      if (shots.length === 0) {
        throw new VideoBreakdownError('shots-empty', '未能从拉片结果中提取出有效镜头，请重试', 502);
      }

      const safeTableSubdir = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(tableId) ? tableId : 'breakdown';
      const persistFrame = async (
        sourcePath: string,
        shotNo: number,
        preferredName: string,
        fallbackUrl: string,
      ): Promise<HTableAttachment> => {
        consumedStagingPaths.add(sourcePath);
        if (deps.persistProjectMedia) {
          const persisted = await deps.persistProjectMedia({
            workspaceId,
            sourcePath,
            mode: 'move',
            bucket: 'artifacts',
            subdir: `breakdown/${safeTableSubdir}`,
            materialType: 'image',
            filename: preferredName,
            mimeType: 'image/jpeg',
            lineage: {
              kind: BREAKDOWN_ORIGIN,
              tableId,
              sourceVideoNodeId: input.nodeId,
              shotNo,
            },
          });
          if (persisted) {
            persistedAnyFrame = true;
            return {
              assetId: persisted.assetId,
              name: persisted.name,
              kind: 'image',
              relativePath: persisted.relativePath,
              sha256: persisted.sha256,
              url: persisted.url,
              thumbnailUrl: persisted.url,
            };
          }
        }
        return {
          assetId: `ast_${randomUUID().slice(0, 8)}`,
          name: preferredName,
          kind: 'image',
          path: sourcePath,
          url: fallbackUrl,
          thumbnailUrl: fallbackUrl,
        };
      };

      const attachmentsByShot: Array<HTableAttachment | undefined> = [];
      for (let i = 0; i < shots.length; i += 1) {
        const frame = detectedFrames[i];
        const shot = shots[i]!;
        const fname = `frame-${String(i + 1).padStart(3, '0')}.jpg`;
        const fpath = join(framesDir, fname);
        if (frame && (await fileSizeIfExists(frame.path)) > 500) {
          attachmentsByShot.push(await persistFrame(frame.path, i + 1, frame.filename, frame.url));
        } else {
          const sec = parseTimeRangeSeconds(shot.timeRange, i * 3 + 1);
          const ok = await extractBreakdownFrame(absVideoPath, sec, fpath, videoProcess);
          if (ok) {
            attachmentsByShot.push(await persistFrame(fpath, i + 1, fname, getMediaUrl(fname)));
          } else {
            attachmentsByShot.push(undefined);
          }
        }
      }

      const colDefs = buildBreakdownColumns(input.dimensions);
      const columns: HTableColumn[] = colDefs.map((def) => ({
        id: newColumnId(),
        title: input.locale === 'en' ? def.titleEn : def.title,
        type: def.type,
        visible: true,
        width: def.width,
      }));

      const rows: HTableRow[] = shots.map((shot, idx) => {
        const cells: Record<string, HTableCellValue> = {};
        for (let c = 0; c < colDefs.length; c += 1) {
          const def = colDefs[c]!;
          const colId = columns[c]!.id;
          if (def.key === 'frame') {
            cells[colId] = attachmentsByShot[idx] ? [attachmentsByShot[idx]!] : [];
          } else {
            cells[colId] = formatBreakdownShotCell(def.key, shot, {
              hasAudio: audioSummary?.hasAudio,
              locale: input.locale,
            });
          }
        }
        return { id: newRowId(), cells };
      });

      const doc: HTableDocument = {
        version: 1,
        title,
        columns,
        rows,
        rowHeight: 'low',
        origin: BREAKDOWN_ORIGIN,
        sourceVideoNodeId: input.nodeId,
      };

      signal?.throwIfAborted();
      try {
        await TableStorageService.saveTable(tableAbsPath, doc);
        savedTable = true;
      } catch (saveErr) {
        logger.error('breakdown table save failed', {
          error: saveErr instanceof Error ? saveErr.message : String(saveErr),
        });
        throw new VideoBreakdownError('table-save-failed', '拉片表格保存失败，请稍后重试', 500);
      }

      const previewRows = shots.slice(0, 3).map((shot) => {
        const summary = shot.visualDescription || shot.cameraMotion || shot.dialogue || shot.timeRange;
        return summary ? `镜头 ${shot.shotNo}：${summary}` : `镜头 ${shot.shotNo}`;
      });

      signal?.throwIfAborted();
      let workspaceSnapshot: CanvasWorkspaceSnapshot | undefined;
      try {
        const latestSnapshot = deps.store.get(workspaceId);
        const latestNodes = (latestSnapshot.nodes || []) as CanvasNode[];
        const latestEdges = (latestSnapshot.edges || []) as SerializedCanvasEdge[];
        const targetMatch = latestNodes.find((node) => {
          if (node.type !== 'table') return false;
          const d = node.data as Record<string, unknown> | undefined;
          return node.id === tableId || d?.tableId === tableId || (targetNodeId ? node.id === targetNodeId : false);
        });

        // Never resurrect a client-supplied targetNodeId that was deleted mid-flight.
        if (!targetMatch && targetNodeId) {
          return {
            tableId,
            tablePath,
            title,
            columnCount: doc.columns.length,
            rowCount: doc.rows.length,
            previewRows,
            shotCount: shots.length,
            dimensions: input.dimensions,
            ...(audioSummary?.hasAudio !== undefined ? { hasAudio: audioSummary.hasAudio } : {}),
            model: usedModel,
          };
        }

        const targetId = targetMatch?.id ?? tableId;
        const videoNode = latestNodes.find(
          (n) => n.id === input.nodeId && n.type !== 'table' && n.id !== targetId,
        );
        const canConnectEdge = Boolean(videoNode && videoNode.id !== targetId);
        const existingSourceId =
          typeof (targetMatch?.data as Record<string, unknown> | undefined)?.sourceVideoNodeId === 'string'
            ? String((targetMatch?.data as Record<string, unknown>).sourceVideoNodeId).trim()
            : '';
        const safeSourceId = canConnectEdge
          ? input.nodeId
          : (existingSourceId && existingSourceId !== targetId ? existingSourceId : undefined);

        const nodeData: Record<string, unknown> = {
          label: title,
          title,
          tableId,
          tablePath,
          columnCount: doc.columns.length,
          rowCount: doc.rows.length,
          previewRows,
          origin: BREAKDOWN_ORIGIN,
          ...(safeSourceId ? { sourceVideoNodeId: safeSourceId } : {}),
          breakdownDimensions: input.dimensions,
          status: 'ready',
          executionStatus: 'completed',
          executionError: undefined,
          executionUpstream: undefined,
          executionProgress: undefined,
          executionProgressMessage: undefined,
        };

        let mutation: CanvasInputMutation;
        if (targetMatch) {
          const hasEdge = latestEdges.some(
            (e) =>
              e.source === input.nodeId
              && e.target === targetMatch.id
              && (e.sourceHandle === undefined || e.sourceHandle === null || e.sourceHandle === 'out')
              && (e.targetHandle === undefined || e.targetHandle === null || e.targetHandle === 'in'),
          );
          mutation = {
            nodePatches: [{ nodeId: targetMatch.id, data: nodeData }],
            addEdges:
              hasEdge || !canConnectEdge
                ? []
                : [{ id: `edge_${input.nodeId}_${targetMatch.id}`, source: input.nodeId, target: targetMatch.id, sourceHandle: 'out', targetHandle: 'in' }],
          };
        } else {
          const videoPos = videoNode?.position ?? { x: 0, y: 0 };
          const rawWidth = (videoNode?.data as Record<string, unknown> | undefined)?.nodeWidth;
          const videoWidth = typeof rawWidth === 'number' && rawWidth > 0 ? rawWidth : 350;
          mutation = {
            addNodes: [{ id: tableId, type: 'table', position: { x: videoPos.x + videoWidth + 120, y: videoPos.y }, data: nodeData }],
            addEdges: canConnectEdge
              ? [{ id: `edge_${input.nodeId}_${tableId}`, source: input.nodeId, target: tableId, sourceHandle: 'out', targetHandle: 'in' }]
              : [],
          };
        }
        const mutResult = mutateWorkspaceGraph(deps.store, workspaceId, mutation);
        if (mutResult.ok) workspaceSnapshot = mutResult.snapshot;
      } catch (err) {
        logger.debug('graph mutation after breakdown table save skipped', {
          error: err instanceof Error ? err.message : String(err),
        });
      }

      return {
        tableId,
        tablePath,
        title,
        columnCount: doc.columns.length,
        rowCount: doc.rows.length,
        previewRows,
        shotCount: shots.length,
        dimensions: input.dimensions,
        ...(audioSummary?.hasAudio !== undefined ? { hasAudio: audioSummary.hasAudio } : {}),
        model: usedModel,
        workspace: workspaceSnapshot,
      };
    } finally {
      if (persistedAnyFrame) {
        for (const frame of detectedFrames) {
          if (!consumedStagingPaths.has(frame.path)) {
            await unlink(frame.path).catch(() => undefined);
          }
        }
      }
      if (createdStagingDir && (persistedAnyFrame || !savedTable)) {
        await rm(framesDir, { recursive: true, force: true }).catch(() => undefined);
        await rmdir(tableFramesDir).catch(() => undefined);
      }
    }
  };
}
