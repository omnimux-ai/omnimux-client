import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bindDirectorServices,
  clearDirectorServices,
  useDirectorAssets,
} from './services.ts';
import {
  DIRECTOR_TASK_ORIGINS,
  buildDirectorTaskCompletePatch,
  buildDirectorTaskFailPatch,
  buildDirectorTaskNodeAndEdge,
  clearAllDirectorTasks,
  isDirectorTaskActive,
  isDirectorTaskOrigin,
  registerDirectorTask,
  releaseDirectorTask,
  selfHealDirectorTaskNodes,
} from '../canvas/components/director-panel/directorTaskActivity.ts';

const here = dirname(fileURLToPath(import.meta.url));

function makeProps(assets = []) {
  return {
    identity: { userId: 'u1', projectId: 'p1', nodeId: 'n1', sceneId: 's1', epoch: 1 },
    scene: { id: 's1' },
    revision: 1,
    assets,
    imageNodes: [],
    onChange() {},
    onClose() {},
    adapters: {
      resolveResource: async (v) => v,
      importImage: async () => ({ storageKey: 'a.png', url: 'a.png', mimeType: 'image/png', bytes: 1, width: 1, height: 1 }),
      persistAsset: async () => ({ assetId: 'ast_1', created: true, confirmed: true }),
    },
  };
}

test('bindDirectorServices tracks lastAssets independently so mutated props still notify asset listeners', (t) => {
  t.after(clearDirectorServices);
  const props = makeProps([{ id: 'a1', kind: 'image', title: 'Initial', tags: [], data: {} }]);
  const controller = new AbortController();
  bindDirectorServices(props, {}, controller);

  assert.equal(useDirectorAssets.getState().assets.length, 1);

  // Even if a caller replaces props.assets in-place on the same props reference,
  // independent lastAssets detects the new array reference cleanly.
  const nextAssets = [
    ...props.assets,
    { id: 'm1', kind: 'model', title: 'Chair.glb', tags: ['3D模型'], data: {} },
  ];
  props.assets = nextAssets;
  bindDirectorServices(props, {}, controller);
  assert.equal(useDirectorAssets.getState().assets.length, 2);
  assert.equal(useDirectorAssets.getState().assets[1].kind, 'model');

  // Verify services.ts tracks lastAssets independently of active.props.
  const servicesSrc = readFileSync(join(here, 'services.ts'), 'utf8');
  assert.match(servicesSrc, /let lastAssets:\s*DirectorAsset\[\]\s*\|\s*null\s*=\s*null/);
  assert.match(servicesSrc, /const changed = lastAssets !== props\.assets;/);
  assert.match(servicesSrc, /lastAssets = props\.assets;/);
});

test('DirectorPanel refreshes props.assets with new object including 3D models and self-heals orphans', () => {
  const panelSrc = readFileSync(join(here, '../canvas/components/director-panel/DirectorPanel.tsx'), 'utf8');
  const materialSrc = readFileSync(join(here, '../canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
  const indexSrc = readFileSync(join(here, 'index.tsx'), 'utf8');

  // Shallow clone initial props in director/index.tsx
  assert.match(indexSrc, /let props = \{ \.\.\.initial \};/);

  // mapDirectorLedgerAssets includes image, video, AND 3D models
  assert.match(panelSrc, /function mapDirectorLedgerAssets/);
  assert.match(panelSrc, /\\\.?\(glb\|gltf\)/i);
  assert.match(panelSrc, /const kind: DirectorAsset\['kind'\] \| null = isModel/);
  assert.match(panelSrc, /refreshPropsAssetsAndImageNodes/);
  assert.doesNotMatch(panelSrc, /props\.assets\s*=/);

  // MaterialNode dispatches DIRECTOR_RETRY_EVENT instead of falling through to handleGenerate
  assert.match(materialSrc, /if \(isDirectorTaskOrigin\(nodeData\.origin\)\)/);
  assert.match(materialSrc, /DIRECTOR_RETRY_EVENT/);
});

test('directorTaskActivity provisions task nodes, settles in-place, and self-heals only orphaned tasks', (t) => {
  t.after(clearAllDirectorTasks);
  assert.deepEqual([...DIRECTOR_TASK_ORIGINS], [
    'director_clay_video',
    'director_screenshot',
    'director_panorama',
    'director_scene_layout',
  ]);
  for (const origin of DIRECTOR_TASK_ORIGINS) {
    assert.equal(isDirectorTaskOrigin(origin), true);
  }
  assert.equal(isDirectorTaskOrigin('video_trim'), false);

  const { node, edge } = buildDirectorTaskNodeAndEdge({
    taskNodeId: 'task_pano_1',
    sourceNodeId: 'dir_1',
    origin: 'director_panorama',
    label: '全景图',
    materialType: 'image',
    position: { x: 420, y: 0 },
    payload: { sceneId: 'scene_1', requestId: 'req_1' },
  });
  assert.equal(node.type, 'material');
  assert.equal(node.data.nodeKind, 'import');
  assert.equal(node.data.origin, 'director_panorama');
  assert.equal(node.data.status, 'generating');
  assert.equal(node.data.executionStatus, 'running');
  assert.equal(edge.source, 'dir_1');
  assert.equal(edge.target, 'task_pano_1');

  const completed = buildDirectorTaskCompletePatch({ assetId: 'ast_pano_1' });
  assert.equal(completed.status, 'completed');
  assert.equal(completed.executionStatus, 'succeeded');
  assert.equal(completed.assetId, 'ast_pano_1');

  const failed = buildDirectorTaskFailPatch('timeout');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.executionStatus, 'failed');
  assert.equal(failed.errorMessage, 'timeout');

  // Register active task vs orphan task vs non-director task
  registerDirectorTask('director_panorama', 'task_active');
  assert.equal(isDirectorTaskActive('director_panorama', 'task_active'), true);

  const healed = selfHealDirectorTaskNodes([
    { id: 'task_active', type: 'material', data: { origin: 'director_panorama', status: 'generating', executionStatus: 'running' } },
    { id: 'task_orphan', type: 'material', data: { origin: 'director_clay_video', status: 'generating', executionStatus: 'running', directorTaskMeta: { shotId: 's1' } } },
    { id: 'task_other', type: 'material', data: { origin: 'video_trim', status: 'generating', executionStatus: 'running' } },
  ]);
  assert.deepEqual(healed.healedIds, ['task_orphan']);
  assert.equal(healed.nodes[0].data.status, 'generating', 'active task must not be self-healed');
  assert.equal(healed.nodes[1].data.status, 'failed', 'orphan task must settle to failed, not be deleted');
  assert.deepEqual(healed.nodes[1].data.directorTaskMeta, { shotId: 's1' }, 'retry metadata must be preserved');
  assert.equal(healed.nodes[2].data.status, 'generating', 'non-director node must remain untouched');

  releaseDirectorTask('director_panorama', 'task_active');
  assert.equal(isDirectorTaskActive('director_panorama', 'task_active'), false);
});

test('director_scene_layout stores storageKey (never dataUrl) and retries through DIRECTOR_OPEN_EVENT', () => {
  const workbenchSrc = readFileSync(join(here, 'vendor/components/canvas-director-workbench.tsx'), 'utf8');
  const panelSrc = readFileSync(join(here, '../canvas/components/director-panel/DirectorPanel.tsx'), 'utf8');

  const startCall = workbenchSrc.match(/taskTracker\?\.start\("director_scene_layout"[\s\S]{0,260}\)/)?.[0] ?? '';
  assert.ok(startCall, 'expected director_scene_layout taskTracker.start call');
  assert.match(startCall, /sceneReferenceImage\.storageKey/);
  assert.doesNotMatch(startCall, /imageRef:\s*dataUrl/);

  const retryBlock = panelSrc.slice(
    panelSrc.indexOf('const onRetry ='),
    panelSrc.indexOf('window.addEventListener(DIRECTOR_RETRY_EVENT'),
  );
  assert.match(retryBlock, /origin === 'director_clay_video' \|\| origin === 'director_screenshot' \|\| origin === 'director_scene_layout'/);
  assert.doesNotMatch(retryBlock, /\/analyze/);
});
