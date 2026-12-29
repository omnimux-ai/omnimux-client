import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const here = fileURLToPath(new URL('.', import.meta.url));
const bundle = buildSync({
  stdin: {
    contents: [
      "export { ExecutionContext } from './ExecutionContext.ts';",
      "export { ExecutionScheduler } from './ExecutionScheduler.ts';",
      "export { isNonExecutingLineageEdge, resolveExecutionSubgraph } from './subgraph.ts';",
    ].join('\n'),
    resolveDir: here,
    sourcefile: 'subgraph-runtime.ts',
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
});
const {
  ExecutionContext,
  ExecutionScheduler,
  isNonExecutingLineageEdge,
  resolveExecutionSubgraph,
} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

function buildFixture() {
  const vid = {
    id: 'vid_1',
    type: 'material',
    data: { materialType: 'video', nodeKind: 'generate', selectedTool: 'video-generation' },
  };
  const cap = {
    id: 'cap_1',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'import',
      selectedTool: 'import',
      origin: 'video_frame_capture',
    },
  };
  const img = {
    id: 'img_2',
    type: 'material',
    data: { materialType: 'image', nodeKind: 'generate', selectedTool: 'image-to-image' },
  };
  const lineageEdge = { id: 'edge_vid_cap', source: 'vid_1', target: 'cap_1', sourceHandle: 'out', targetHandle: 'in' };
  const downstreamEdge = { id: 'edge_cap_img', source: 'cap_1', target: 'img_2', sourceHandle: 'out', targetHandle: 'in' };
  return {
    nodes: [vid, cap, img],
    edges: [lineageEdge, downstreamEdge],
    lineageEdge,
    downstreamEdge,
  };
}

test('isNonExecutingLineageEdge only matches material image import nodes with video_frame_capture origin', () => {
  const { nodes, lineageEdge, downstreamEdge } = buildFixture();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  assert.equal(isNonExecutingLineageEdge(lineageEdge, nodeMap), true);
  assert.equal(isNonExecutingLineageEdge(downstreamEdge, nodeMap), false);

  const genCaptureMap = new Map([
    ...nodeMap,
    ['cap_gen', {
      id: 'cap_gen',
      type: 'material',
      data: {
        materialType: 'image',
        nodeKind: 'generate',
        selectedTool: 'image-to-image',
        origin: 'video_frame_capture',
      },
    }],
  ]);
  assert.equal(isNonExecutingLineageEdge({ source: 'vid_1', target: 'cap_gen' }, genCaptureMap), false);
});

test('resolveExecutionSubgraph excludes source video across subset, full, and single modes', () => {
  const { nodes, edges } = buildFixture();

  const subsetCap = resolveExecutionSubgraph({ nodes, edges, executionMode: 'subset', nodeIds: ['cap_1'] });
  assert.deepEqual(subsetCap.nodes.map((n) => n.id), ['cap_1']);
  assert.deepEqual(subsetCap.edges, []);

  const subsetDownstream = resolveExecutionSubgraph({ nodes, edges, executionMode: 'subset', nodeIds: ['img_2'] });
  assert.deepEqual(subsetDownstream.nodes.map((n) => n.id), ['cap_1', 'img_2']);
  assert.deepEqual(subsetDownstream.edges.map((e) => e.id), ['edge_cap_img']);

  const full = resolveExecutionSubgraph({ nodes, edges, executionMode: 'full', nodeIds: [] });
  assert.deepEqual(full.nodes.map((n) => n.id), ['vid_1', 'cap_1', 'img_2']);
  assert.deepEqual(full.edges.map((e) => e.id), ['edge_cap_img']);

  const singleCap = resolveExecutionSubgraph({ nodes, edges, executionMode: 'single', nodeIds: ['cap_1'] });
  assert.deepEqual(singleCap.nodes.map((n) => n.id), ['cap_1']);
  assert.deepEqual(singleCap.edges, []);
});

test('ExecutionScheduler does not block video_frame_capture import image on source video', () => {
  const { nodes, edges } = buildFixture();
  const context = new ExecutionContext({
    id: 'exec-lineage',
    workspaceId: 'ws-test',
  });
  const scheduler = new ExecutionScheduler({
    nodes,
    edges,
    context,
    nodeExecutor: async () => ({}),
  });

  const groups = scheduler.getTopologicalGroups();
  assert.deepEqual(groups[0]?.slice().sort(), ['cap_1', 'vid_1']);
  assert.deepEqual(groups[1], ['img_2']);
  assert.equal(scheduler.canExecute('cap_1'), true);
  assert.equal(scheduler.canExecute('img_2'), false);
});

test('ordinary import image edge remains an execution dependency in subgraph and scheduler', () => {
  const imgSrc = {
    id: 'img_src',
    type: 'material',
    data: { materialType: 'image', nodeKind: 'import', selectedTool: 'import' },
  };
  const imgTarget = {
    id: 'img_2',
    type: 'material',
    data: { materialType: 'image', nodeKind: 'generate', selectedTool: 'image-to-image' },
  };
  const edge = { id: 'edge_src_img', source: 'img_src', target: 'img_2' };

  const subset = resolveExecutionSubgraph({
    nodes: [imgSrc, imgTarget],
    edges: [edge],
    executionMode: 'subset',
    nodeIds: ['img_2'],
  });
  assert.deepEqual(subset.nodes.map((n) => n.id), ['img_src', 'img_2']);
  assert.deepEqual(subset.edges.map((e) => e.id), ['edge_src_img']);

  const scheduler = new ExecutionScheduler({
    nodes: [imgSrc, imgTarget],
    edges: [edge],
    context: new ExecutionContext({ id: 'exec-control', workspaceId: 'ws-test' }),
    nodeExecutor: async () => ({}),
  });
  assert.deepEqual(scheduler.getTopologicalGroups(), [['img_src'], ['img_2']]);
  assert.equal(scheduler.canExecute('img_2'), false);
});

test('audio derived lineage edges (speech_to_text, audio_separate_stems, audio_translate) are non-executing', () => {
  const audioSrc = {
    id: 'aud_1',
    type: 'material',
    data: { materialType: 'audio', nodeKind: 'import', selectedTool: 'import' },
  };
  const stt = {
    id: 'stt_1',
    type: 'material',
    data: { materialType: 'text', nodeKind: 'import', selectedTool: 'text-editor', origin: 'speech_to_text' },
  };
  const stem = {
    id: 'stem_1',
    type: 'material',
    data: { materialType: 'audio', nodeKind: 'import', selectedTool: 'import', origin: 'audio_separate_stems' },
  };
  const trans = {
    id: 'tr_1',
    type: 'material',
    data: { materialType: 'text', nodeKind: 'import', selectedTool: 'text-editor', origin: 'audio_translate' },
  };
  const nodeMap = new Map([audioSrc, stt, stem, trans].map((n) => [n.id, n]));
  assert.equal(isNonExecutingLineageEdge({ source: 'aud_1', target: 'stt_1' }, nodeMap), true);
  assert.equal(isNonExecutingLineageEdge({ source: 'aud_1', target: 'stem_1' }, nodeMap), true);
  assert.equal(isNonExecutingLineageEdge({ source: 'aud_1', target: 'tr_1' }, nodeMap), true);

  const subset = resolveExecutionSubgraph({
    nodes: [audioSrc, stt],
    edges: [{ id: 'e_aud_stt', source: 'aud_1', target: 'stt_1' }],
    executionMode: 'subset',
    nodeIds: ['stt_1'],
  });
  assert.deepEqual(subset.nodes.map((n) => n.id), ['stt_1']);
  assert.deepEqual(subset.edges, []);
});

test('image_slideshow derived lineage edges (image|audio -> video import) are non-executing', () => {
  const imgSrc = {
    id: 'img_1',
    type: 'material',
    data: { materialType: 'image', nodeKind: 'import', selectedTool: 'import' },
  };
  const audSrc = {
    id: 'aud_1',
    type: 'material',
    data: { materialType: 'audio', nodeKind: 'import', selectedTool: 'import' },
  };
  const slideshow = {
    id: 'ss_1',
    type: 'material',
    data: { materialType: 'video', nodeKind: 'import', selectedTool: 'import', origin: 'image_slideshow' },
  };
  const ordinaryVideo = {
    id: 'vid_gen',
    type: 'material',
    data: { materialType: 'video', nodeKind: 'generate', selectedTool: 'video-generation' },
  };
  const nodeMap = new Map([imgSrc, audSrc, slideshow, ordinaryVideo].map((n) => [n.id, n]));
  assert.equal(isNonExecutingLineageEdge({ source: 'img_1', target: 'ss_1' }, nodeMap), true);
  assert.equal(isNonExecutingLineageEdge({ source: 'aud_1', target: 'ss_1' }, nodeMap), true);
  assert.equal(isNonExecutingLineageEdge({ source: 'img_1', target: 'vid_gen' }, nodeMap), false);

  const subset = resolveExecutionSubgraph({
    nodes: [imgSrc, audSrc, slideshow],
    edges: [
      { id: 'e_i', source: 'img_1', target: 'ss_1' },
      { id: 'e_a', source: 'aud_1', target: 'ss_1' },
    ],
    executionMode: 'subset',
    nodeIds: ['ss_1'],
  });
  assert.deepEqual(subset.nodes.map((n) => n.id), ['ss_1']);
  assert.deepEqual(subset.edges, []);

  const full = resolveExecutionSubgraph({
    nodes: [imgSrc, audSrc, slideshow],
    edges: [
      { id: 'e_i', source: 'img_1', target: 'ss_1' },
      { id: 'e_a', source: 'aud_1', target: 'ss_1' },
    ],
    executionMode: 'full',
    nodeIds: [],
  });
  assert.deepEqual(full.edges, []);
});
