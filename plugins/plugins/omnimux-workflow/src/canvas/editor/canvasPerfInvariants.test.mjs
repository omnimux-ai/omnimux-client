/**
 * 画布性能回归与架构不变量（Issue #923）：
 * 1. 静态门禁：核心热路径不得退回全量 `useViewport()`、`s.transform` 根订阅、`flowNodes` 全量深拷贝、`state.nodes` 直订或 SVG `feGaussianBlur`。
 * 2. 运行时门禁：`pushHistory()` 在节点处于 `dragging: true` 时必须跳过全图快照，并在松手后落栈；`setHoveredNodeId()` 不改写 `nodes`/`edges` 引用。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const canvasDir = join(here, '..');
const readCanvas = (rel) => readFileSync(join(canvasDir, rel), 'utf8');

const storeBuild = await build({
  entryPoints: [join(canvasDir, 'store/canvasStore.ts')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
});
const storeMod = { exports: {} };
new Function('require', 'module', 'exports', storeBuild.outputFiles[0].text)(
  createRequire(import.meta.url),
  storeMod,
  storeMod.exports,
);
const useCanvasStore = storeMod.exports.useCanvasStore;

describe('canvas perf architecture & store invariants (#923)', () => {
  it('bans full useViewport() subscriptions in hot-path canvas components', () => {
    const hotFiles = [
      'editor/components/CanvasNodeShell.tsx',
      'editor/components/FloatingTopPill.tsx',
      'editor/components/MaterialNode/NodeHeader.tsx',
      'editor/components/GroupNode/GroupHeader.tsx',
      'editor/components/GroupNode/GroupTopBar.tsx',
      'editor/components/GroupNode/GroupResizeHandles.tsx',
      'editor/components/GroupNode/GroupNode.tsx',
      'nodes/definitions/comfyPage.tsx',
    ];
    for (const rel of hotFiles) {
      const src = readCanvas(rel);
      assert.doesNotMatch(src, /\buseViewport\b/, `${rel} must not subscribe to full useViewport()`);
    }
  });

  it('keeps CanvasEditor, ConfigPanel, AnimatedEdge, AnimatedBeam, and CSS free of known perf regressions', () => {
    const editorSrc = readCanvas('editor/CanvasEditor.tsx');
    assert.doesNotMatch(editorSrc, /useStore\(\(s\)\s*=>\s*s\.transform\)/);
    assert.match(editorSrc, /<CanvasRuntimeProvider\b/);
    assert.match(editorSrc, /<CanvasZoomSync\b/);
    assert.match(editorSrc, /selectedRegularNodes\.length\s*>=\s*2\s*&&\s*\(\s*<MultiSelectOverlay/);
    assert.match(editorSrc, /onlyRenderVisibleElements=\{nodes\.length\s*>\s*80\}/);
    assert.match(editorSrc, /projectedNodeCacheRef/);
    assert.match(editorSrc, /data-canvas-interacting/);
    assert.match(editorSrc, /if \(useCanvasStore\.getState\(\)\.edgesHidden\) \{\s*setHoveredNodeId\(node\.id\);/);
    assert.doesNotMatch(editorSrc, /interactionCountRef/);
    assert.match(editorSrc, /isMovingCanvasRef/);
    assert.doesNotMatch(editorSrc, /data:\s*\{\s*\.\.\.node\.data,\s*__catalog/);

    const configSrc = readCanvas('editor/components/MaterialNode/ConfigPanel/index.tsx');
    assert.doesNotMatch(configSrc, /useCanvasStore\(\(state\)\s*=>\s*state\.nodes\)/);
    assert.match(configSrc, /selectStableCanvasNodes/);

    const edgeSrc = readCanvas('editor/components/AnimatedEdge.tsx');
    assert.match(edgeSrc, /state\.edgesHidden\s*&&\s*state\.hoveredNodeId/);
    assert.match(edgeSrc, /showDisconnectControl\s*&&\s*<EdgeDisconnectControl/);

    const beamSrc = readCanvas('editor/components/AnimatedBeam.tsx');
    assert.doesNotMatch(beamSrc, /<feGaussianBlur\b/);
    assert.doesNotMatch(beamSrc, /<style\b/);

    const cssSrc = readCanvas('theme/components.css');
    assert.match(cssSrc, /\.wf-material-node,\s*\.wf-table-node\s*\{[^}]*contain:\s*layout style;/);
    assert.doesNotMatch(cssSrc, /\.wf-material-node[^{]*\{[^}]*contain:\s*(paint|strict)\b/);
  });

  it('skips pushHistory during active node drag and commits once on drag settle', () => {
    const state = useCanvasStore.getState();
    state.resetStore();
    state.hydrateGraph(
      [
        {
          id: 'n1',
          type: 'material',
          position: { x: 100, y: 100 },
          data: { materialType: 'image', label: 'A' },
        },
      ],
      [],
    );

    state.onNodesChange([{ id: 'n1', type: 'position', position: { x: 140, y: 120 }, dragging: true }]);
    state.pushHistory();
    assert.equal(
      useCanvasStore.getState().past.length,
      0,
      'continuous dragging frames must not allocate undo snapshots',
    );

    state.onNodesChange([{ id: 'n1', type: 'position', position: { x: 220, y: 180 }, dragging: false }]);
    state.pushHistory();
    assert.equal(useCanvasStore.getState().past.length, 1, 'drag settle commits one undo step');

    useCanvasStore.getState().undo();
    assert.deepEqual(useCanvasStore.getState().nodes[0].position, { x: 100, y: 100 });
  });

  it('keeps nodes and edges array references identical when toggling hoveredNodeId', () => {
    const state = useCanvasStore.getState();
    state.resetStore();
    state.hydrateGraph(
      [
        {
          id: 'n1',
          type: 'material',
          position: { x: 0, y: 0 },
          data: { materialType: 'image', label: 'A' },
        },
      ],
      [],
    );

    const beforeNodes = useCanvasStore.getState().nodes;
    const beforeEdges = useCanvasStore.getState().edges;
    state.setHoveredNodeId('n1');
    assert.strictEqual(useCanvasStore.getState().nodes, beforeNodes);
    assert.strictEqual(useCanvasStore.getState().edges, beforeEdges);
    assert.equal(useCanvasStore.getState().hoveredNodeId, 'n1');

    state.setHoveredNodeId(null);
    assert.strictEqual(useCanvasStore.getState().nodes, beforeNodes);
    assert.strictEqual(useCanvasStore.getState().edges, beforeEdges);
  });
});
