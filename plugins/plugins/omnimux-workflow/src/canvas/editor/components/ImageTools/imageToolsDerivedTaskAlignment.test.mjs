import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  DERIVED_TASK_ORIGINS,
  IMAGE_ANNOTATE_ORIGIN,
  IMAGE_CROP_ORIGIN,
  IMAGE_GRID_SPLIT_ORIGIN,
  IMAGE_REMOVE_WATERMARK_ORIGIN,
  IMAGE_ROTATE_ORIGIN,
  clearDerivedTaskActivity,
  isDerivedTaskActive,
  registerDerivedTask,
  releaseDerivedTask,
  shouldSelfHealDerivedTaskNode,
} from '../../utils/derivedTaskActivity.ts';
import { planDerivedImageNode, planDerivedImageSettlement } from '../../../../shared/imageTools/derivedNodeLayout.ts';
import { planGridSplitDownstream } from '../../../../shared/imageTools/gridSplitPlanner.ts';

const here = dirname(fileURLToPath(import.meta.url));
const runnerSrc = readFileSync(join(here, 'derivedImageNodeRunner.ts'), 'utf8');
const materialNodeSrc = readFileSync(join(here, '../MaterialNode/index.tsx'), 'utf8');
const processorSrc = readFileSync(join(here, 'imageCanvasProcessor.ts'), 'utf8');

test('all four image tool origins participate in derived task registration and reload self-heal', () => {
  clearDerivedTaskActivity();
  const imageOrigins = [
    IMAGE_ROTATE_ORIGIN,
    IMAGE_CROP_ORIGIN,
    IMAGE_GRID_SPLIT_ORIGIN,
    IMAGE_ANNOTATE_ORIGIN,
  ];
  for (const origin of imageOrigins) {
    assert.ok(DERIVED_TASK_ORIGINS.includes(origin), `${origin} must be registered in DERIVED_TASK_ORIGINS`);
    const nodeId = `img_node_${origin}`;
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, status: 'generating', executionStatus: 'running' }, nodeId), origin);
    registerDerivedTask(origin, nodeId);
    assert.equal(isDerivedTaskActive(origin, nodeId), true);
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, status: 'generating', executionStatus: 'running' }, nodeId), null);
    releaseDerivedTask(origin, nodeId);
    assert.equal(shouldSelfHealDerivedTaskNode({ origin, status: 'generating', executionStatus: 'running' }, nodeId), origin);
  }
});

test('planDerivedImageNode reuses existingNodeId in place for retry without adding duplicate nodes or edges', () => {
  const retryPlan = planDerivedImageNode({
    sourceNodeId: 'src_1',
    sourcePosition: { x: 10, y: 20 },
    sourceNodeWidth: 350,
    origin: IMAGE_CROP_ORIGIN,
    label: 'Crop Retry',
    existingNodeId: 'derived_existing',
    extraData: { sourceImageUrl: '/file.png', __workspaceId: 'ws_1' },
    currentNodes: [],
  });
  assert.equal(retryPlan.targetNodeId, 'derived_existing');
  assert.equal(retryPlan.addNodes.length, 0);
  assert.equal(retryPlan.addEdges.length, 0);
  assert.equal(retryPlan.nodePatches.length, 1);
  assert.equal(retryPlan.nodePatches[0].nodeId, 'derived_existing');
  assert.equal(retryPlan.nodePatches[0].data.status, 'generating');
  assert.equal(retryPlan.nodePatches[0].data.executionStatus, 'running');
  assert.equal(retryPlan.nodePatches[0].data.__workspaceId, 'ws_1');
});

test('planGridSplitDownstream stamps retry metadata and workspaceId onto every placeholder tile', () => {
  const plan = planGridSplitDownstream({
    sourceNodeId: 'src_grid',
    sourcePosition: { x: 0, y: 0 },
    sourceNodeWidth: 350,
    baseLabel: 'Tile',
    imageWidth: 1024,
    imageHeight: 1024,
    rows: 2,
    cols: 2,
    sourceImageUrl: '/omnimux/sample.png',
    workspaceId: 'ws_grid',
    currentNodes: [],
    createNodeId: (r, c) => `tile_${r}_${c}`,
  });
  assert.equal(plan.tiles.length, 4);
  for (const tile of plan.tiles) {
    assert.equal(tile.node.data.origin, IMAGE_GRID_SPLIT_ORIGIN);
    assert.equal(tile.node.data.sourceImageNodeId, 'src_grid');
    assert.equal(tile.node.data.sourceImageUrl, '/omnimux/sample.png');
    assert.equal(tile.node.data.__workspaceId, 'ws_grid');
    assert.equal(tile.node.data.gridRows, 2);
    assert.equal(tile.node.data.gridCols, 2);
    assert.equal(tile.node.data.gridRow, tile.row);
    assert.equal(tile.node.data.gridCol, tile.col);
    assert.equal(tile.node.data.status, 'generating');
  }

  const settled = planDerivedImageSettlement({
    targetNodeId: 'tile_0_0',
    nodeWidth: plan.tileWidth,
    result: { mediaUrl: '/tile.png', width: 512, height: 512 },
  });
  assert.equal(settled[0].data.status, 'ready');
  assert.deepEqual(settled[0].data.dimensions, { width: 512, height: 512 });
});

test('runLocalGridSplitTool provisions placeholder nodes before sliceImageToGridBlobs and supports abort/retry', () => {
  const gridFnIdx = runnerSrc.indexOf('export async function runLocalGridSplitTool');
  assert.ok(gridFnIdx > 0);
  const gridFnSrc = runnerSrc.slice(gridFnIdx, runnerSrc.indexOf('export async function retryLocalDerivedImageNode'));
  const provisionIdx = gridFnSrc.indexOf('applyCanvasInputMutation');
  const sliceIdx = gridFnSrc.indexOf('await sliceImageToGridBlobs(');
  assert.ok(provisionIdx > 0 && sliceIdx > provisionIdx, 'placeholders must be provisioned before slicing starts');
  assert.match(gridFnSrc, /registerDerivedTask\(IMAGE_GRID_SPLIT_ORIGIN, tile\.nodeId\)/);
  assert.match(gridFnSrc, /controller\.signal/);
  assert.match(processorSrc, /throwIfAborted\(signal\)/);

  // MaterialNode wires all four origins into self-heal, offline recovery, and handleMediaRetry
  for (const sym of [
    'IMAGE_ROTATE_ORIGIN',
    'IMAGE_CROP_ORIGIN',
    'IMAGE_GRID_SPLIT_ORIGIN',
    'IMAGE_ANNOTATE_ORIGIN',
  ]) {
    assert.ok(materialNodeSrc.includes(`[${sym}]:`), `interruptedKeyMap must include ${sym}`);
  }
  assert.match(materialNodeSrc, /handleRetryDerivedImage/);
});

test('image_remove_watermark origin participates in derived task registration, reload self-heal, and retry', () => {
  clearDerivedTaskActivity();
  assert.ok(DERIVED_TASK_ORIGINS.includes(IMAGE_REMOVE_WATERMARK_ORIGIN));
  const nodeId = 'img_node_remove_watermark';
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: IMAGE_REMOVE_WATERMARK_ORIGIN, status: 'generating', executionStatus: 'running' }, nodeId), IMAGE_REMOVE_WATERMARK_ORIGIN);
  registerDerivedTask(IMAGE_REMOVE_WATERMARK_ORIGIN, nodeId);
  assert.equal(isDerivedTaskActive(IMAGE_REMOVE_WATERMARK_ORIGIN, nodeId), true);
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: IMAGE_REMOVE_WATERMARK_ORIGIN, status: 'generating', executionStatus: 'running' }, nodeId), null);
  releaseDerivedTask(IMAGE_REMOVE_WATERMARK_ORIGIN, nodeId);
  assert.equal(shouldSelfHealDerivedTaskNode({ origin: IMAGE_REMOVE_WATERMARK_ORIGIN, status: 'generating', executionStatus: 'running' }, nodeId), IMAGE_REMOVE_WATERMARK_ORIGIN);
  assert.ok(materialNodeSrc.includes('[IMAGE_REMOVE_WATERMARK_ORIGIN]:'), 'interruptedKeyMap must include IMAGE_REMOVE_WATERMARK_ORIGIN');
  assert.match(runnerSrc, /export async function runLocalWatermarkRemoveTool/);
});
