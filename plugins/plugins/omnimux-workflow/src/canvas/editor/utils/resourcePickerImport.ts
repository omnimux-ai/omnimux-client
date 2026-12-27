/**
 * 本地/项目素材入图校验、上游导入节点构建与独立/原地导入计划（L1）。
 */

import type { Edge } from '@xyflow/react';
import type { MaterialType } from '../../types/materialNode.ts';
import { createImportNode } from '../../../shared/graph/nodeFactory.ts';
import type {
  CanvasInputMutation,
  CanvasInputNodePatch,
  CanvasNode,
} from '../../../shared/graph/canvasInputMutationGateway.ts';
import {
  buildImportedMediaData,
  looksAbsolutePath,
  normalizeSha256,
  projectFileMediaUrl,
} from '../../../shared/localMedia.ts';
import { buildMediaMetadata } from '../../../shared/mediaMetadata.ts';
import { forbiddenRelativePathCode } from '../../../shared/projectAssets.ts';
import { getDefaultNodeHeight, getDefaultNodeWidth } from './nodeSizeConfig.ts';
import {
  IMPORTABLE_TYPES,
  IMPORT_STACK_Y,
  UPSTREAM_GAP_X,
  UPSTREAM_STACK_Y,
  type ImportFileDraft,
  type ResourcePickerCommitPlan,
  type ResourcePickerRejection,
} from './resourcePickerShared.ts';

function mediaPatch(file: ImportFileDraft): Record<string, unknown> {
  if ('relativePath' in file) {
    const sha256 = normalizeSha256(file.sha256);
    const url = projectFileMediaUrl(file.workspaceId, file.relativePath, sha256);
    return {
      ...buildMediaMetadata({ mime: file.mime, size: file.size, durationSec: file.durationSec, name: file.name }),
      relativePath: file.relativePath,
      relPath: file.relativePath,
      ...(sha256 ? { sha256 } : {}),
      assetId: file.assetId,
      mediaUrl: url,
      status: 'ready',
      content: file.name,
      originalName: file.name,
      isMissing: false,
      mediaAssets: [{
        type: file.materialType,
        url,
        relativePath: file.relativePath,
        relPath: file.relativePath,
        ...(sha256 ? { sha256 } : {}),
        assetId: file.assetId,
      }],
      ...(file.documentText !== undefined ? { documentText: file.documentText } : {}),
    };
  }
  return {
    ...buildImportedMediaData({
      realPath: file.realPath,
      name: file.name,
      materialType: file.materialType,
      mime: file.mime,
      size: file.size,
      durationSec: file.durationSec,
      relPath: file.relPath,
      sha256: file.sha256,
    }),
    ...(file.documentText !== undefined ? { documentText: file.documentText } : {}),
  };
}

function placeUpstream(
  target: CanvasNode,
  index: number,
  materialType: MaterialType,
): { x: number; y: number } {
  const width = getDefaultNodeWidth(materialType);
  const height = getDefaultNodeHeight(materialType);
  return {
    x: target.position.x - width - UPSTREAM_GAP_X,
    y: target.position.y + index * (height + UPSTREAM_STACK_Y),
  };
}

export function createPickerImportNode(target: CanvasNode, index: number, file: ImportFileDraft): CanvasNode {
  return createImportNode(file.materialType, placeUpstream(target, index, file.materialType), {
    ...mediaPatch(file),
    label: file.name.replace(/\.[^.]+$/, '') || file.name,
  });
}

export function usableMediaFiles(
  files: ImportFileDraft[],
  rejected: ResourcePickerRejection[],
): ImportFileDraft[] {
  return files.filter((file) => {
    const hasPath = 'relativePath' in file
      ? typeof file.workspaceId === 'string' && file.workspaceId.trim() !== '' && !forbiddenRelativePathCode(file.relativePath)
      : looksAbsolutePath(file.realPath);
    if (!hasPath || !IMPORTABLE_TYPES.includes(file.materialType)) {
      rejected.push({ id: file.id, reason: 'unsupported' });
      return false;
    }
    return true;
  });
}

function importNodeFromFile(
  file: ImportFileDraft,
  position: { x: number; y: number },
  selected = false,
): CanvasNode {
  const node = createImportNode(file.materialType, position, {
    ...mediaPatch(file),
    label: file.name.replace(/\.[^.]+$/, '') || file.name,
  });
  return selected ? ({ ...node, selected: true } as CanvasNode) : node;
}

/**
 * 画布「导入素材」入口：先选文件，再按文件落导入节点。
 * 取消选择 / 无可用文件时 hasWork=false，调用方不得创建空节点。
 */
export function planStandaloneImportNodes(input: {
  files: ImportFileDraft[];
  origin: { x: number; y: number };
}): ResourcePickerCommitPlan {
  const rejected: ResourcePickerRejection[] = [];
  const usable = usableMediaFiles(input.files, rejected);
  const addNodes: CanvasNode[] = [];
  let y = input.origin.y;

  usable.forEach((file, index) => {
    const height = getDefaultNodeHeight(file.materialType);
    addNodes.push(importNodeFromFile(
      file,
      { x: input.origin.x, y },
      index === usable.length - 1,
    ));
    y += height + IMPORT_STACK_Y;
  });

  return {
    hasWork: addNodes.length > 0,
    rejected,
    addNodes: addNodes.length > 0 ? addNodes : undefined,
  };
}

/**
 * 已有导入节点的填充 / 替换，或空状态生成节点的就地蜕变：
 * 首个文件写入当前节点（可改 materialType，转为 import 节点），
 * 其余文件在下方落成独立导入节点，不连线、不生成。
 * 导入素材节点不接受上游输入做模型生成，自动断开所有连入该节点的边（edge.target === targetNodeId），
 * 下游输出边（edge.source === targetNodeId）完整保留。
 */
export function planImportNodeFill(input: {
  nodes: CanvasNode[];
  targetNodeId: string;
  files: ImportFileDraft[];
  edges?: Edge[];
}): ResourcePickerCommitPlan {
  const rejected: ResourcePickerRejection[] = [];
  const target = input.nodes.find((node) => node.id === input.targetNodeId);
  if (!target) {
    return { hasWork: false, rejected: [{ id: input.targetNodeId, reason: 'missing' }] };
  }

  const usable = usableMediaFiles(input.files, rejected);
  const first = usable[0];
  if (!first) {
    return { hasWork: false, rejected };
  }

  const nodePatches: NonNullable<CanvasInputMutation['nodePatches']> = [{
    nodeId: input.targetNodeId,
    data: {
      // Clear stale source/execution fields before merging the replacement draft so
      // local files never retain old relPath/sha256 and project files retain theirs.
      realPath: undefined,
      real_path: undefined,
      relativePath: undefined,
      relPath: undefined,
      sha256: undefined,
      assetId: undefined,
      filePath: undefined,
      previewUrl: undefined,
      documentText: undefined,
      documentError: undefined,
      generatedContent: undefined,
      taskId: undefined,
      executionStatus: undefined,
      executionError: undefined,
      errorMessage: undefined,
      fileMissing: undefined,
      fileCorrupted: undefined,
      isOffline: undefined,
      probeStatus: undefined,
      outputCapabilityId: undefined,
      ...mediaPatch(first),
      materialType: first.materialType,
      nodeKind: 'import',
      selectedTool: 'import',
      nodeWidth: getDefaultNodeWidth(first.materialType),
      nodeHeight: getDefaultNodeHeight(first.materialType),
      label: first.name.replace(/\.[^.]+$/, '') || first.name,
    },
  }];

  const addNodes: CanvasNode[] = [];
  let y = target.position.y + getDefaultNodeHeight(first.materialType) + IMPORT_STACK_Y;
  usable.slice(1).forEach((file, index, rest) => {
    const height = getDefaultNodeHeight(file.materialType);
    addNodes.push(importNodeFromFile(
      file,
      { x: target.position.x, y },
      index === rest.length - 1,
    ));
    y += height + IMPORT_STACK_Y;
  });

  const removeEdgeIds = (input.edges ?? [])
    .filter((edge) => edge.target === input.targetNodeId)
    .map((edge) => edge.id);

  return {
    hasWork: true,
    rejected,
    nodePatches,
    addNodes: addNodes.length > 0 ? addNodes : undefined,
    removeEdgeIds: removeEdgeIds.length > 0 ? removeEdgeIds : undefined,
  };
}
