import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  DEFAULT_VIDEO_RETIME_DRAFT,
} from '../../../shared/videoTools/videoRetimeContract.ts';
import {
  VIDEO_RETIME_ORIGIN,
  planVideoRetimeDraft,
  planVideoRetimeProvisioning,
} from './planVideoRetimeDownstream.ts';

describe('planVideoRetimeDraft', () => {
  it('creates an empty idle import-kind video draft node with lineage edge and parent group patch', () => {
    const srcNodes = [
      { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
    ];
    const plan = planVideoRetimeDraft({
      videoNodeId: 'vid_1',
      videoPosition: { x: 20, y: 20 },
      videoNodeWidth: 350,
      parentGroupId: 'grp_1',
      label: '片头 0.5x 变速',
      sourceBaseLabel: '片头',
      sourceVideoPath: '/tmp/sample.mp4',
      sourceDurationSeconds: 6,
      sourceFps: 30,
      aspectWidth: 1280,
      aspectHeight: 720,
      currentNodes: srcNodes,
      createNodeId: () => 'retime_draft_1',
    });

    assert.equal(plan.mode, 'create');
    assert.equal(plan.targetNodeId, 'retime_draft_1');
    const created = plan.addNodes[0];
    assert.equal(created.parentId, 'grp_1');
    assert.equal(created.extent, 'parent');
    assert.equal(created.selected, true);
    assert.equal(created.data.origin, VIDEO_RETIME_ORIGIN);
    assert.equal(created.data.nodeKind, 'import');
    assert.equal(created.data.status, 'empty');
    assert.equal(created.data.executionStatus, 'idle');
    assert.equal(created.data.sourceVideoNodeId, 'vid_1');
    assert.equal(created.data.sourceVideoPath, '/tmp/sample.mp4');
    assert.equal(created.data.sourceVideoLabel, '片头');
    assert.equal(created.data.sourceVideoDuration, 6);
    assert.equal(created.data.sourceVideoFps, 30);
    assert.deepEqual(created.data.sourceVideoDimensions, { width: 1280, height: 720 });
    assert.deepEqual(created.data.retimeDraft, DEFAULT_VIDEO_RETIME_DRAFT);
    assert.equal(created.data.retimeManualMode, false);
    assert.equal(plan.addEdges.length, 1);
    assert.equal(plan.addEdges[0].source, 'vid_1');
    assert.equal(plan.addEdges[0].target, 'retime_draft_1');
    assert.equal(plan.nodePatches.length, 1);
    assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
  });

  it('updates an idle draft node in place when provisioning runs with existingNodeId', () => {
    const draftPlan = planVideoRetimeDraft({
      videoNodeId: 'vid_1',
      videoPosition: { x: 0, y: 0 },
      videoNodeWidth: 320,
      label: '片头 0.5x 变速',
      sourceVideoPath: '/tmp/sample.mp4',
      sourceDurationSeconds: 4,
      currentNodes: [{ id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 320, data: { materialType: 'video' } }],
      createNodeId: () => 'retime_draft_2',
    });
    const provision = planVideoRetimeProvisioning({
      videoNodeId: 'vid_1',
      videoPosition: { x: 0, y: 0 },
      videoNodeWidth: 320,
      draft: { speed: 2, mode: 'even', keepAudio: false },
      label: '片头 2x 变速',
      runningMessage: '正在变速',
      sourceVideoPath: '/tmp/sample.mp4',
      sourceDurationSeconds: 4,
      existingNodeId: 'retime_draft_2',
      currentNodes: [
        { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 320, data: { materialType: 'video' } },
        draftPlan.addNodes[0],
      ],
      currentEdges: draftPlan.addEdges,
      isNodeActive: () => false,
    });
    assert.equal(provision.mode, 'update');
    assert.equal(provision.targetNodeId, 'retime_draft_2');
    assert.equal(provision.addNodes.length, 0);
    assert.equal(provision.addEdges.length, 0);
    assert.equal(provision.nodePatches[0].data.status, 'generating');
    assert.equal(provision.nodePatches[0].data.executionStatus, 'running');
    assert.deepEqual(provision.nodePatches[0].data.retimeDraft, { speed: 2, mode: 'even', keepAudio: false });
  });
});
