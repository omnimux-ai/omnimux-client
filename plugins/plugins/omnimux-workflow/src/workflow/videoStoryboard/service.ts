import { existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { WorkspaceStore } from '../workspace/WorkspaceStore.ts';
import type { PersistProjectMediaFn } from '../ingest/persistProjectMedia.ts';
import { localFileMediaUrl } from '../../shared/localMedia.ts';
import type { ParsedStoryboardVideoRequest, StoryboardVideoResult } from './schema.ts';
import { VideoStoryboardError } from './errors.ts';
import { describeVideoAnalyzeFailure } from '../videoAnalyzeFailure.ts';
import { describeVideoAnalyzeModelFailure, resolveVideoAnalyzeModel } from '../analyzeModel.ts';
import {
  type HTableColumn,
  type HTableDocument,
  type HTableRow,
  type HTableAttachment,
  type HTableCellValue,
  defaultColumnWidth,
  newColumnId,
  newRowId,
} from '../../shared/types/htable.ts';
import { resolveTableAbsPath, resolveTableRelativePath } from '../storage/tablePath.ts';
import { TableStorageService } from '../storage/TableStorageService.ts';
import { mutateWorkspaceGraph } from '../graph/GraphMutator.ts';
import { createWorkflowLogger } from '../execution/logger.ts';
import type { CanvasInputMutation, CanvasNode } from '../../shared/graph/canvasInputMutationGateway.ts';
import type { CanvasWorkspaceSnapshot, SerializedCanvasEdge } from '../../shared/canvasTypes.ts';
import {
  resolveVideoAbsolutePath,
  readTargetNodeId,
  findTargetNodeReuseBlock,
  type TargetNodeReuseBlock,
} from '../videoDeconstruct/service.ts';
import { WORKFLOW_VIDEO_DECONSTRUCT_SKILL } from '../workflowSkills.ts';
import {
  VIDEO_STORYBOARD_SCHEMA,
  buildVideoStoryboardInput,
  computeMediaInputFingerprint,
  normalizeStoryboardShots,
  type HeadlessSkillSeam,
} from '../videoAnalysisSchema.ts';

export interface VideoStoryboardServiceDeps {
  store: WorkspaceStore;
  getSeam?: (name: string) => unknown;
  mediaDir?: string;
  resolveProjectFile?: (workspaceId: string, rel: string) => string;
  /** Optional project-local persister; moves storyboard frames into `<ProjectRoot>/artifacts/storyboard/<tableId>/`. */
  persistProjectMedia?: PersistProjectMediaFn;
}

export interface ExtractedShotItem {
  shotNo: number;
  timeRange: string;
  shotType: string;
  description: string;
  dialogue: string;
  imageAttachment?: HTableAttachment;
}

/**
 * 格式化秒数为 MM:SS 格式
 */
function formatSeconds(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 解析分镜时间段字符串并返回中心截图秒数
 * 支持格式：00:00 - 00:02, 02-05s, 05-08, 00:05 等
 */
export function parseTimeRangeSeconds(timeRange: string, fallbackSec = 0): number {
  if (!timeRange || typeof timeRange !== 'string') return fallbackSec;
  const cleaned = timeRange.trim();

  // 匹配 MM:SS - MM:SS 或 M:SS - M:SS
  const rangeColonMatch = /(\d{1,2}):(\d{2})(?:\.(\d+))?\s*[-~至到]\s*(\d{1,2}):(\d{2})(?:\.(\d+))?/.exec(cleaned);
  if (rangeColonMatch) {
    const s1 = Number(rangeColonMatch[1]) * 60 + Number(rangeColonMatch[2]) + (rangeColonMatch[3] ? Number('0.' + rangeColonMatch[3]) : 0);
    const s2 = Number(rangeColonMatch[4]) * 60 + Number(rangeColonMatch[5]) + (rangeColonMatch[6] ? Number('0.' + rangeColonMatch[6]) : 0);
    return Math.max(0, (s1 + s2) / 2);
  }

  // 匹配单纯数字区间，如 00-02s, 03-05s, 00-02
  const rangeSecMatch = /(\d+(?:\.\d+)?)\s*[-~至到]\s*(\d+(?:\.\d+)?)/.exec(cleaned);
  if (rangeSecMatch) {
    const s1 = Number(rangeSecMatch[1]);
    const s2 = Number(rangeSecMatch[2]);
    return Math.max(0, (s1 + s2) / 2);
  }

  // 单个时间点 MM:SS
  const singleColonMatch = /(\d{1,2}):(\d{2})(?:\.(\d+))?/.exec(cleaned);
  if (singleColonMatch) {
    return Number(singleColonMatch[1]) * 60 + Number(singleColonMatch[2]) + (singleColonMatch[3] ? Number('0.' + singleColonMatch[3]) : 0);
  }

  const singleSecMatch = /^(\d+(?:\.\d+)?)/.exec(cleaned);
  if (singleSecMatch) {
    return Number(singleSecMatch[1]);
  }

  return fallbackSec;
}

/**
 * 抽取视频指定时间秒数处的一帧作为分镜画面图片
 */
export async function extractVideoFrame(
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
    return existsSync(destPath) && statSync(destPath).size > 500;
  } catch {
    // 分镜文字可独立使用，抽帧失败时保持画面单元格为空。
    return false;
  }
}

const logger = createWorkflowLogger('video-storyboard');

const STORYBOARD_ORIGIN = 'video_storyboard';

const TARGET_NODE_REUSE_MESSAGES: Record<TargetNodeReuseBlock, string> = {
  'non-table': 'targetNodeId 已被非表格节点占用',
  'foreign-origin': 'targetNodeId 已被其它来源的节点占用',
  'foreign-source': 'targetNodeId 已被其它视频节点的下游表格占用',
};

export function createVideoStoryboardService(deps: VideoStoryboardServiceDeps) {
  return async (
    workspaceId: string,
    input: ParsedStoryboardVideoRequest,
  ): Promise<StoryboardVideoResult> => {
    // 1. 校验工作区存在性
    deps.store.get(workspaceId);

    // 1.1 targetNodeId 占用校验前置：避免先花大代价做视频理解再拒绝非法复用
    const targetNodeId = readTargetNodeId(input);
    if (targetNodeId) {
      const earlySnapshot = deps.store.get(workspaceId);
      const block = findTargetNodeReuseBlock(
        (earlySnapshot.nodes || []) as CanvasNode[],
        targetNodeId,
        input.nodeId,
        STORYBOARD_ORIGIN,
      );
      if (block) {
        throw new VideoStoryboardError('invalid-request', TARGET_NODE_REUSE_MESSAGES[block], 400);
      }
    }

    // 2. 解析视频绝对路径或远端 URL；媒体内联传输准备与分流统一由 Hub headlessSkill 承接
    const absVideoPath = resolveVideoAbsolutePath(deps, workspaceId, input.videoPath);

    // 3. 寻找源视频节点并检查是否已有专属分镜表节点（严格匹配 origin === 'video_storyboard' && sourceVideoNodeId === input.nodeId）
    let existingNode: CanvasNode | undefined;
    let videoNode: CanvasNode | undefined;
    let currentEdges: SerializedCanvasEdge[] = [];
    try {
      const currentSnapshot = deps.store.get(workspaceId);
      const currentNodes = (currentSnapshot.nodes || []) as CanvasNode[];
      currentEdges = (currentSnapshot.edges || []) as SerializedCanvasEdge[];
      videoNode = currentNodes.find((n) => n.id === input.nodeId);

      existingNode = currentNodes.find((node) => {
        if (node.type !== 'table') return false;
        const d = node.data as Record<string, unknown> | undefined;
        // 显式传 targetNodeId 时只匹配目标节点本身，避免并发多次生成分镜表互相覆盖旧表
        if (targetNodeId) {
          return node.id === targetNodeId || d?.tableId === targetNodeId;
        }
        if (d?.origin === 'video_storyboard' && d?.sourceVideoNodeId === input.nodeId) {
          return true;
        }
        return false;
      });
    } catch {
      // ignore
    }

    const existingTableId = (existingNode?.data as Record<string, unknown> | undefined)?.tableId;
    // 显式传 targetNodeId 时锁定该目标节点；未传时保留旧版同源下游复用逻辑
    const tableId = typeof existingTableId === 'string' && existingTableId.trim()
      ? existingTableId.trim()
      : (targetNodeId || existingNode?.id || `tbl_${randomUUID().slice(0, 8)}`);
    const tablePath = resolveTableRelativePath(tableId);
    const tableAbsPath = resolveTableAbsPath(deps.store, workspaceId, tableId);
    const title = input.title?.trim() || '视频分镜表';

    // 图片存储物理目录：优先使用 mediaDir/storyboard/tableId，若无则存储在工作区下
    let framesDir: string;
    let getMediaUrl: (filename: string) => string;
    if (deps.mediaDir) {
      framesDir = join(deps.mediaDir, 'storyboard', tableId);
      getMediaUrl = (filename: string) => `/omnimux-workflow/media/storyboard/${tableId}/${filename}`;
    } else {
      framesDir = join(deps.store.workspacesDir, workspaceId, '.omnimux', 'media', 'storyboard', tableId);
      getMediaUrl = (filename: string) => localFileMediaUrl(join(framesDir, filename));
    }

    if (!existsSync(framesDir)) {
      try {
        mkdirSync(framesDir, { recursive: true });
      } catch {}
    }

    // 4. 调用 videoProcess (capability: 'video_scene_detect') 进行分镜切分与图片抽取
    const videoProcess = deps.getSeam?.('videoProcess') as
      | { execute?: (args: Record<string, unknown>) => Promise<any> }
      | undefined;

    interface DetectedFrameInfo {
      path: string;
      filename: string;
      url: string;
      timeSeconds: number;
    }
    const detectedFrames: DetectedFrameInfo[] = [];
    const scenes: Array<{ start: number; end?: number }> = [];

    if (videoProcess && typeof videoProcess.execute === 'function') {
      try {
        const detectRes = await videoProcess.execute({
          capability: 'video_scene_detect',
          input: {
            videoUrl: absVideoPath,
            threshold: 0.35,
            extractFrames: true,
          },
          dest: framesDir,
        });

        if (Array.isArray(detectRes?.files)) {
          for (const f of detectRes.files) {
            if (f && typeof f.path === 'string' && existsSync(f.path)) {
              const fname = basename(f.path);
              detectedFrames.push({
                path: f.path,
                filename: fname,
                url: getMediaUrl(fname),
                timeSeconds: typeof f.meta?.timeSeconds === 'number' ? f.meta.timeSeconds : 0,
              });
            }
          }
        }

        if (Array.isArray(detectRes?.result?.scenes)) {
          scenes.push(...detectRes.result.scenes);
        }
      } catch {
        // 抽帧异常容错降级
      }
    }

    // 5. 通过 Hub headlessSkill 接缝执行结构化逐镜头脚本分析（失败即报错，不做保底降级）
    const headlessSkill = deps.getSeam?.('headlessSkill') as HeadlessSkillSeam | undefined;

    if (!headlessSkill || typeof headlessSkill.run !== 'function') {
      throw new VideoStoryboardError(
        'analyze-unavailable',
        '视频理解能力不可用，请确认已启用执行中枢无头技能服务后重试',
        502,
      );
    }

    // The analysis model comes from the hub catalog, never a pinned id: the
    // gateway decides which model exists and which one it recommends.
    const analyzeModel = resolveVideoAnalyzeModel(deps.getSeam);
    if (!analyzeModel.ok || !analyzeModel.modelId) {
      throw new VideoStoryboardError(
        'analyze-model-unavailable',
        describeVideoAnalyzeModelFailure(analyzeModel),
        502,
      );
    }

    const inputFingerprint = computeMediaInputFingerprint({
      operation: 'video-storyboard',
      workspaceId,
      nodeId: input.nodeId,
      mediaPathOrUrl: absVideoPath,
      model: analyzeModel.modelId,
    });

    let structuredData: unknown;
    try {
      const res = await headlessSkill.run({
        skillName: WORKFLOW_VIDEO_DECONSTRUCT_SKILL,
        input: buildVideoStoryboardInput(title, scenes),
        references: [{ type: 'video', pathOrUrl: absVideoPath }],
        outputSchema: VIDEO_STORYBOARD_SCHEMA,
        modality: 'video',
        label: `视频分镜：${title}`,
        ownerPlugin: 'omnimux-workflow',
        targetId: `${workspaceId}:${input.nodeId}:storyboard`,
        inputFingerprint,
        verifyFingerprint: () => {
          const latestModel = analyzeModel.deferToHub ? resolveVideoAnalyzeModel(deps.getSeam) : analyzeModel;
          if (!latestModel.ok || !latestModel.modelId) return false;
          return computeMediaInputFingerprint({
            operation: 'video-storyboard',
            workspaceId,
            nodeId: input.nodeId,
            mediaPathOrUrl: absVideoPath,
            model: latestModel.modelId,
          }) === inputFingerprint;
        },
        ...(analyzeModel.deferToHub ? {} : { model: analyzeModel.modelId }),
      });
      if (res?.mode === 'live' && res.data && typeof res.data === 'object' && !Array.isArray(res.data)) {
        structuredData = res.data;
      }
    } catch (err) {
      const failure = describeVideoAnalyzeFailure(err);
      logger.error('headlessSkill video storyboard invocation failed', {
        code: failure.code,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new VideoStoryboardError(failure.code, failure.message, 502, failure.upstream);
    }

    if (!structuredData) {
      throw new VideoStoryboardError(
        'analyze-empty',
        '视频理解未返回可用的分析内容，请重试',
        502,
      );
    }

    // 6. 直接消费结构化分镜镜头数组（解析不到真实镜头即报错，不再做 Markdown 表格正则解析）
    const scriptShots: ExtractedShotItem[] = normalizeStoryboardShots(structuredData);

    if (scriptShots.length === 0) {
      throw new VideoStoryboardError(
        'shots-empty',
        '未能从视频理解结果中解析出分镜镜头，请重试',
        502,
      );
    }

    // 7. 逐镜头抽取关键帧配图：行由真实分镜脚本驱动，抽帧失败留空（不写占位图）
    const finalShots: ExtractedShotItem[] = [];
    const safeTableSubdir = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(tableId) ? tableId : 'storyboard';
    const consumedStagingPaths = new Set<string>();
    let persistedAnyFrame = false;

    const persistShotFrame = async (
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
          subdir: `storyboard/${safeTableSubdir}`,
          materialType: 'image',
          filename: preferredName,
          mimeType: 'image/jpeg',
          lineage: {
            kind: 'video_storyboard',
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

    for (let i = 0; i < scriptShots.length; i++) {
      const frame = detectedFrames[i];
      const script = scriptShots[i]!;

      let timeRange = script.timeRange;
      if (!timeRange && frame) {
        const startSec = frame.timeSeconds;
        const endSec = (detectedFrames[i + 1]?.timeSeconds) ?? (startSec + 3);
        timeRange = `${formatSeconds(startSec)} - ${formatSeconds(endSec)}`;
      }
      const effectiveTimeRange = timeRange || '';

      const shotItem: ExtractedShotItem = {
        shotNo: i + 1,
        timeRange: effectiveTimeRange,
        shotType: script.shotType,
        description: script.description,
        dialogue: script.dialogue,
      };

      const fname = `frame-${String(i + 1).padStart(3, '0')}.jpg`;
      const fpath = join(framesDir, fname);

      // 1. 若 scene_detect 抽出的 frame 存在且有效 (> 500 bytes)，优先复用
      if (frame && existsSync(frame.path) && statSync(frame.path).size > 500) {
        shotItem.imageAttachment = await persistShotFrame(frame.path, i + 1, frame.filename, frame.url);
      } else {
        // 2. 按照分镜时间区间计算最佳中心截取秒数并抽取真实视频关键帧
        const captureSec = parseTimeRangeSeconds(effectiveTimeRange, i * 3 + 1);
        const extracted = await extractVideoFrame(absVideoPath, captureSec, fpath, videoProcess);
        if (extracted && existsSync(fpath) && statSync(fpath).size > 500) {
          shotItem.imageAttachment = await persistShotFrame(fpath, i + 1, fname, getMediaUrl(fname));
        }
      }

      finalShots.push(shotItem);
    }

    if (persistedAnyFrame) {
      for (const frame of detectedFrames) {
        if (!consumedStagingPaths.has(frame.path) && existsSync(frame.path)) {
          try {
            unlinkSync(frame.path);
          } catch (unlinkErr) {
            logger.debug('failed to remove unused storyboard staging frame', {
              error: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
            });
          }
        }
      }
    }

    // 9. 构造 HTable 列与行模型
    const colShotNo: HTableColumn = {
      id: newColumnId(),
      title: '镜头',
      type: 'text',
      visible: true,
      width: 70,
    };
    const colImage: HTableColumn = {
      id: newColumnId(),
      title: '分镜画面',
      type: 'attachment',
      visible: true,
      width: 180,
    };
    const colTime: HTableColumn = {
      id: newColumnId(),
      title: '时间码',
      type: 'text',
      visible: true,
      width: 130,
    };
    const colType: HTableColumn = {
      id: newColumnId(),
      title: '景别运镜',
      type: 'text',
      visible: true,
      width: 140,
    };
    const colDesc: HTableColumn = {
      id: newColumnId(),
      title: '画面脚本描述',
      type: 'text',
      visible: true,
      width: 380,
    };
    const colDialogue: HTableColumn = {
      id: newColumnId(),
      title: '台词/声音',
      type: 'text',
      visible: true,
      width: 260,
    };

    const columns: HTableColumn[] = [
      colShotNo,
      colImage,
      colTime,
      colType,
      colDesc,
      colDialogue,
    ];

    const rows: HTableRow[] = finalShots.map((shot) => {
      const cells: Record<string, HTableCellValue> = {
        [colShotNo.id]: String(shot.shotNo),
        [colImage.id]: shot.imageAttachment ? [shot.imageAttachment] : [],
        [colTime.id]: shot.timeRange,
        [colType.id]: shot.shotType,
        [colDesc.id]: shot.description,
        [colDialogue.id]: shot.dialogue,
      };
      return {
        id: newRowId(),
        cells,
      };
    });

    const doc: HTableDocument = {
      version: 1,
      title,
      columns,
      rows,
      rowHeight: 'low', // 默认标准行高 36px，微缩缩略图 + 鼠标悬停大图跟随预览
      origin: 'video_storyboard',
      sourceVideoNodeId: input.nodeId,
    };

    // 10. 持久化存储 .htable
    try {
      await TableStorageService.saveTable(tableAbsPath, doc);
    } catch (saveErr) {
      throw new VideoStoryboardError(
        'table-save-failed',
        `分镜表格保存失败: ${saveErr instanceof Error ? saveErr.message : String(saveErr)}`,
        500,
      );
    }

    // 11. 构造预览行列表
    const previewRows: string[] = doc.rows.slice(0, 3).map((r) => {
      const descVal = r.cells[colDesc.id];
      const shotVal = r.cells[colShotNo.id];
      if (typeof descVal === 'string' && descVal.trim()) {
        return `镜头 ${shotVal || ''}：${descVal.trim()}`;
      }
      return `镜头 ${shotVal || ''}`;
    });

    // 12. 服务端图变更：单一下游约束 (origin === 'video_storyboard')
    let workspaceSnapshot: CanvasWorkspaceSnapshot | undefined;
    try {
      const currentSnapshot = deps.store.get(workspaceId);
      const currentNodes = (currentSnapshot.nodes || []) as CanvasNode[];
      const currentEdges = currentSnapshot.edges || [];

      // 寻找源视频节点
      const videoNode = currentNodes.find((n) => n.id === input.nodeId);
      const videoPos = videoNode?.position ?? { x: 0, y: 0 };
      const rawWidth = (videoNode?.data as Record<string, unknown> | undefined)?.nodeWidth;
      const videoWidth = typeof rawWidth === 'number' && rawWidth > 0 ? rawWidth : 350;

      const existingNode = currentNodes.find((node) => {
        if (node.type !== 'table') return false;
        const d = node.data as Record<string, unknown> | undefined;
        if (targetNodeId) {
          return node.id === targetNodeId || d?.tableId === targetNodeId || node.id === tableId || d?.tableId === tableId;
        }
        if (d?.origin === 'video_storyboard' && d?.sourceVideoNodeId === input.nodeId) {
          return true;
        }
        if (node.id === tableId || d?.tableId === tableId) {
          return true;
        }
        return false;
      });

      const nodeData: Record<string, unknown> = {
        label: title,
        title,
        tableId,
        tablePath,
        columnCount: doc.columns.length,
        rowCount: doc.rows.length,
        previewRows,
        origin: 'video_storyboard',
        sourceVideoNodeId: input.nodeId,
        status: 'ready',
        executionStatus: 'completed',
        executionError: undefined,
        executionUpstream: undefined,
        executionProgress: undefined,
        executionProgressMessage: undefined,
      };

      let mutation: CanvasInputMutation;
      const canConnectEdge = Boolean(videoNode);

      if (existingNode) {
        // 已有分镜表节点：就地更新，补连缺线
        const hasEdge = currentEdges.some(
          (e) =>
            e.source === input.nodeId &&
            e.target === existingNode.id &&
            (e.sourceHandle === undefined || e.sourceHandle === null || e.sourceHandle === 'out') &&
            (e.targetHandle === undefined || e.targetHandle === null || e.targetHandle === 'in'),
        );
        mutation = {
          nodePatches: [
            {
              nodeId: existingNode.id,
              data: nodeData,
            },
          ],
          addEdges: (hasEdge || !canConnectEdge)
            ? []
            : [
                {
                  id: `edge_${input.nodeId}_${existingNode.id}`,
                  source: input.nodeId,
                  target: existingNode.id,
                  sourceHandle: 'out',
                  targetHandle: 'in',
                },
              ],
        };
      } else {
        // 避免与可能已存在的内容拆解节点 (y + 0) 重叠：
        // 分镜表默认放置在右下方偏移 320px 处，形成一上一下独立两行规整排列
        const position = {
          x: videoPos.x + videoWidth + 120,
          y: videoPos.y + 320,
        };

        const newNode: CanvasNode = {
          id: tableId,
          type: 'table',
          position,
          data: nodeData,
        };

        mutation = {
          addNodes: [newNode],
          addEdges: canConnectEdge
            ? [
                {
                  id: `edge_${input.nodeId}_${tableId}`,
                  source: input.nodeId,
                  target: tableId,
                  sourceHandle: 'out',
                  targetHandle: 'in',
                },
              ]
            : [],
        };
      }

      const mutResult = mutateWorkspaceGraph(deps.store, workspaceId, mutation);
      if (mutResult.ok) {
        workspaceSnapshot = mutResult.snapshot;
      }
    } catch {
      // 容错处理：图变更若异常，不阻断拆解核心产物返回
    }

    return {
      tableId,
      tablePath,
      title,
      columnCount: doc.columns.length,
      rowCount: doc.rows.length,
      previewRows,
      shotCount: finalShots.length,
      workspace: workspaceSnapshot,
    };
  };
}
