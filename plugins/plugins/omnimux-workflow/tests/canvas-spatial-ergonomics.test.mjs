/**
 * CI-included integration & E2E verification for PR #607:
 * Canvas spatial ergonomics (DAG tidy layout, hidden resting edges,
 * zoom & grid snap popover, multi-select toolbar + fan-in handle + send-to-clip,
 * ⌘F outline search + Tab cursor spawn + Option+Drag single-step undo + ⌘L + ⌘Enter).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

import { planDagTidyLayout } from '../src/canvas/editor/utils/planDagTidyLayout.ts';
import {
  planBatchConversationPayloads,
  planMultiSelectFanInMutation,
  planQuickConnectEdges,
  planQuickSendToClip,
  resolveMultiSelectFanInOptions,
} from '../src/canvas/editor/utils/planMultiSelectActions.ts';
import { resolveKeyboardShortcutAction } from '../src/canvas/editor/hooks/useKeyboardShortcuts.ts';
import { CANVAS_ZOOM_CONFIG } from '../src/shared/graph/nodeSizeConfig.ts';
import zh from '../src/canvas/i18n/dict.zh.ts';
import en from '../src/canvas/i18n/dict.en.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const pluginRequire = createRequire(join(pluginRoot, 'package.json'));

function compileCode(relEntry) {
  const result = buildSync({
    entryPoints: [join(pluginRoot, relEntry)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    packages: 'external',
  });
  return result.outputFiles[0].text;
}

const storeCode = compileCode('src/canvas/store/canvasStore.ts');
const convCode = compileCode('src/canvas/hooks/useAddToConversation.ts');

function evalCjs(code) {
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', code)(pluginRequire, mod, mod.exports);
  return mod.exports;
}

async function loadRuntimeWithStorage(initialStorage = new Map()) {
  const prevWindow = globalThis.window;
  const mockLocalStorage = {
    getItem: (k) => (initialStorage.has(k) ? initialStorage.get(k) : null),
    setItem: (k, v) => initialStorage.set(k, String(v)),
    removeItem: (k) => initialStorage.delete(k),
  };
  const dispatched = [];
  const attachedPayloads = [];
  globalThis.window = {
    localStorage: mockLocalStorage,
    dispatchEvent: (ev) => { dispatched.push(ev); return true; },
    CustomEvent: class MockCustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    __omnimuxAttachments: {
      addAttachment: (_target, payload) => {
        attachedPayloads.push(payload);
        return { ok: true };
      },
    },
  };
  try {
    const { useCanvasStore } = evalCjs(storeCode);
    const { deliverToConversation } = evalCjs(convCode);
    return {
      useCanvasStore,
      deliverToConversation,
      dispatched,
      attachedPayloads,
      restore: () => {
        globalThis.window = prevWindow;
      },
    };
  } catch (err) {
    globalThis.window = prevWindow;
    throw err;
  }
}

test('AC-1 & AC-2 & AC-3: DAG tidy layout, hidden resting edges, zoom max 200%, and persisted 24px snapToGrid', async (t) => {
  const storage = new Map([['omnimux:workflow:snapToGrid', 'true']]);
  const runtime = await loadRuntimeWithStorage(storage);
  t.after(() => {
    runtime.useCanvasStore.getState().resetStore();
    runtime.restore();
  });

  const store = runtime.useCanvasStore;
  assert.equal(CANVAS_ZOOM_CONFIG.maxZoom, 2, 'zoom upper bound must permit 200%');
  assert.equal(store.getState().snapToGrid, true, 'snapToGrid hydrates from localStorage');

  const nodes = [
    { id: 'src', type: 'material', position: { x: 900, y: 500 }, data: { materialType: 'text', content: 'prompt' } },
    { id: 'img', type: 'material', position: { x: 40, y: 120 }, data: { materialType: 'image', status: 'ready', previewUrl: 'https://example.com/a.png' } },
    { id: 'vid', type: 'material', position: { x: 80, y: 40 }, data: { materialType: 'video', nodeKind: 'generate', status: 'empty' } },
    { id: 'iso', type: 'material', position: { x: 50, y: 50 }, data: { materialType: 'audio', status: 'empty' } },
  ];
  const edges = [
    { id: 'e1', source: 'src', target: 'img', sourceHandle: 'out', targetHandle: 'in' },
    { id: 'e2', source: 'img', target: 'vid', sourceHandle: 'out', targetHandle: 'in' },
  ];
  store.getState().hydrateGraph(nodes, edges);

  store.getState().toggleEdgesHidden();
  assert.equal(store.getState().edgesHidden, true);
  store.getState().setHoveredNodeId('img');
  assert.equal(store.getState().hoveredNodeId, 'img');

  store.getState().toggleSnapToGrid();
  assert.equal(store.getState().snapToGrid, false);
  assert.equal(storage.get('omnimux:workflow:snapToGrid'), 'false');

  const arranged = planDagTidyLayout(store.getState().nodes, store.getState().edges);
  const pos = new Map(arranged.map((n) => [n.id, n.position]));
  assert.ok(pos.get('src').x < pos.get('img').x, 'layer 0 strictly left of layer 1');
  assert.ok(pos.get('img').x < pos.get('vid').x, 'layer 1 strictly left of layer 2');
  assert.ok(pos.get('iso').y > Math.max(pos.get('src').y, pos.get('img').y, pos.get('vid').y), 'isolated node placed below connected component');

  const secondPass = planDagTidyLayout(arranged, store.getState().edges);
  assert.deepEqual(secondPass.map((n) => n.position), arranged.map((n) => n.position));

  assert.equal(
    resolveKeyboardShortcutAction({ key: 'Ï', code: 'KeyF', altKey: true, shiftKey: true, metaKey: false, ctrlKey: false }),
    'tidyLayout',
  );
});

test('AC-4: Multi-select fan-in (+), quick send-to-clip, and batch add-to-chat via store mutation', async (t) => {
  const runtime = await loadRuntimeWithStorage();
  t.after(() => {
    runtime.useCanvasStore.getState().resetStore();
    runtime.restore();
  });

  const store = runtime.useCanvasStore;
  const imgA = {
    id: 'img-a',
    type: 'material',
    position: { x: 100, y: 120 },
    selected: true,
    data: { materialType: 'image', nodeKind: 'import', status: 'ready', label: '主图', previewUrl: '/assets/a.png', realPath: '/tmp/a.png' },
  };
  const emptyText = {
    id: 'txt-empty',
    type: 'material',
    position: { x: 100, y: 520 },
    selected: true,
    data: { materialType: 'text', nodeKind: 'generate', status: 'empty', label: '草稿' },
  };
  const readyText = {
    id: 'txt-ready',
    type: 'material',
    position: { x: 100, y: 920 },
    selected: true,
    data: { materialType: 'text', nodeKind: 'generate', status: 'ready', label: '卖点文案', content: '透气网面跑鞋' },
  };

  store.getState().hydrateGraph([imgA, emptyText, readyText], []);

  const fanInOptions = resolveMultiSelectFanInOptions(store.getState().nodes);
  assert.equal(fanInOptions.find((o) => o.kind === 'video')?.disabled, false);
  assert.equal(fanInOptions.find((o) => o.kind === 'audio')?.disabled, true);

  const fanPlan = planMultiSelectFanInMutation({
    selectedNodes: store.getState().nodes,
    targetKind: 'video',
  });
  assert.ok(fanPlan);
  const applied = store.getState().applyCanvasInputMutation(
    {
      addNodes: fanPlan.addNodes,
      addEdges: fanPlan.addEdges,
      nodePatches: store.getState().nodes.map((n) => ({ nodeId: n.id, data: {}, node: { selected: false } })),
    },
    { undoStep: true },
  );
  assert.equal(applied.status, 'allowed');
  assert.equal(store.getState().edges.length, 3);
  assert.ok(store.getState().nodes.some((n) => n.id === fanPlan.newNodeId && n.selected));

  const clipPlan = planQuickSendToClip([imgA, readyText]);
  assert.equal(clipPlan.ok, true);
  assert.equal(clipPlan.wiredCount, 2);

  const batchChat = planBatchConversationPayloads([imgA, emptyText, readyText]);
  assert.equal(batchChat.payloads.length, 2);
  assert.equal(batchChat.skippedCount, 1);

  for (const payload of batchChat.payloads) {
    const res = runtime.deliverToConversation(payload, undefined, { silentToast: true });
    assert.equal(res.attached, true);
  }
  assert.equal(runtime.attachedPayloads.length, 2);
});

test('AC-5, AC-6, AC-7: Shortcut guards (Tab/⌘F/⌘L/⌘Enter), Option+Drag single undo step, and quick connect', async (t) => {
  const inputTarget = { tagName: 'INPUT', isContentEditable: false, closest: () => null };
  const btnTarget = { tagName: 'BUTTON', isContentEditable: false, closest: (sel) => (sel.includes('button') ? {} : null) };
  const canvasTarget = { tagName: 'DIV', isContentEditable: false, closest: (sel) => sel.includes('.wf-canvas-root') };

  assert.equal(resolveKeyboardShortcutAction({ key: 'Tab', code: 'Tab', target: inputTarget }, {}, true), null);
  assert.equal(resolveKeyboardShortcutAction({ key: 'Tab', code: 'Tab', target: btnTarget }, {}, true), null);
  assert.equal(resolveKeyboardShortcutAction({ key: 'Tab', code: 'Tab', target: canvasTarget }, {}, true), 'quickAddAtCursor');
  assert.equal(resolveKeyboardShortcutAction({ key: 'f', metaKey: true, target: canvasTarget }, {}, true), 'focusNodeSearch');
  assert.equal(resolveKeyboardShortcutAction({ key: 'l', metaKey: true, target: canvasTarget }, {}, true), 'quickConnect');
  assert.equal(resolveKeyboardShortcutAction({ key: 'Enter', metaKey: true, target: canvasTarget }, {}, true), 'runSelectedNode');
  assert.equal(resolveKeyboardShortcutAction({ key: 'f', ctrlKey: true, target: canvasTarget }, {}, false), 'focusNodeSearch');
  assert.equal(resolveKeyboardShortcutAction({ key: 'l', ctrlKey: true, target: canvasTarget }, {}, false), 'quickConnect');
  assert.equal(resolveKeyboardShortcutAction({ key: 'Enter', ctrlKey: true, target: canvasTarget }, {}, false), 'runSelectedNode');

  const a = { id: 'a', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image' } };
  const b = { id: 'b', type: 'material', position: { x: 40, y: 380 }, data: { materialType: 'text' } };
  const c = { id: 'c', type: 'material', position: { x: 480, y: 160 }, data: { materialType: 'video' } };
  const connectPlan = planQuickConnectEdges([a, b, c], [a, b, c], []);
  assert.deepEqual(
    connectPlan.addEdges.map((e) => `${e.source}->${e.target}`),
    ['a->c', 'b->c'],
  );

  // Verify Option+Drag flow collapses clone + final move into ONE undo entry
  const runtime = await loadRuntimeWithStorage();
  t.after(() => {
    runtime.useCanvasStore.getState().resetStore();
    runtime.restore();
  });
  const store = runtime.useCanvasStore;
  const orig = { id: 'orig-1', type: 'material', position: { x: 100, y: 100 }, selected: true, data: { materialType: 'text', content: 'hi' } };
  store.getState().hydrateGraph([orig], []);
  assert.equal(store.getState().past.length, 0);

  // Drag start adds stationary clone without pushing separate undo entry
  const clone = { id: 'clone-1', type: 'material', position: { x: 100, y: 100 }, selected: false, data: { materialType: 'text', content: 'hi' } };
  store.getState().applyCanvasInputMutation({ addNodes: [clone] }, { undoStep: false });
  // Drag updates original node position while intermediate auto-pushes are suppressed
  store.getState().onNodesChange([{ id: 'orig-1', type: 'position', position: { x: 460, y: 240 }, dragging: false }]);
  // Drag stop pushes once forcefully
  store.getState().pushHistory(true);

  assert.equal(store.getState().past.length, 1, 'Option+Drag gesture produces exactly 1 undo step');
  assert.equal(store.getState().nodes.length, 2);

  store.getState().undo();
  assert.equal(store.getState().nodes.length, 1, 'Single undo removes clone');
  assert.deepEqual(store.getState().nodes[0].position, { x: 100, y: 100 }, 'Single undo restores original node position');
});

test('Design & copy gates: Component wiring, unclipped dropdown bar, modal guards, and zero middle dot', () => {
  const watchedFiles = [
    'src/canvas/editor/CanvasEditor.tsx',
    'src/canvas/editor/components/HeaderControls.tsx',
    'src/canvas/editor/components/FloatingSelectionToolbar.tsx',
    'src/canvas/editor/components/MultiSelectOutputHandle.tsx',
    'src/canvas/editor/components/ShortcutsModal.tsx',
    'src/canvas/editor/components/AnimatedEdge.tsx',
    'src/canvas/editor/components/assets/views/CanvasOutlineView.tsx',
  ];
  for (const rel of watchedFiles) {
    const src = readFileSync(join(pluginRoot, rel), 'utf8');
    assert.equal(src.includes('·'), false, `${rel} must not contain middle dot (·)`);
  }

  const newKeys = [
    'header.tidyLayout',
    'header.hideEdges',
    'header.showEdges',
    'header.zoomPresets',
    'header.zoomInputLabel',
    'header.zoomApply',
    'header.showMinimap',
    'header.snapToGrid',
    'group.float.duplicate',
    'group.float.addToConversation',
    'group.float.sendToClip',
    'multiSelect.fanIn.trigger',
    'multiSelect.fanIn.title',
    'assets.addToConversation',
  ];
  for (const key of newKeys) {
    assert.ok(key in zh, `Missing zh key: ${key}`);
    assert.ok(key in en, `Missing en key: ${key}`);
    assert.equal(String(zh[key]).includes('·'), false, `zh[${key}] contains middle dot`);
    assert.equal(String(en[key]).includes('·'), false, `en[${key}] contains middle dot`);
  }

  const editorSrc = readFileSync(join(pluginRoot, 'src/canvas/editor/CanvasEditor.tsx'), 'utf8');
  const overlaySrc = readFileSync(join(pluginRoot, 'src/canvas/editor/components/MultiSelectOverlay.tsx'), 'utf8');
  assert.match(editorSrc, /<MultiSelectOverlay/);
  assert.match(overlaySrc, /MultiSelectOutputHandle/);
  assert.match(editorSrc, /snapToGrid=\{snapToGrid\}/);
  assert.match(editorSrc, /const SNAP_GRID:\s*\[number,\s*number\]\s*=\s*\[24,\s*24\]/);
  assert.match(editorSrc, /snapGrid=\{SNAP_GRID\}/);
  assert.match(editorSrc, /omnimux:workflow:trigger-generate/);

  const floatBarSrc = readFileSync(join(pluginRoot, 'src/canvas/editor/components/FloatingSelectionToolbar.tsx'), 'utf8');
  assert.match(floatBarSrc, /wf-floating-selection-bar__items/);

  const shortcutsSrc = readFileSync(join(pluginRoot, 'src/canvas/editor/components/ShortcutsModal.tsx'), 'utf8');
  assert.match(shortcutsSrc, /aria-modal="true"/);

  const shortcutsHookSrc = readFileSync(join(pluginRoot, 'src/canvas/editor/hooks/useKeyboardShortcuts.ts'), 'utf8');
  assert.match(shortcutsHookSrc, /\.wf-stage-overlay\[data-visible="true"\]/);
  assert.match(shortcutsHookSrc, /\.wf-text-stage-overlay\[data-visible="true"\]/);

  const headerSrc = readFileSync(join(pluginRoot, 'src/canvas/editor/components/HeaderControls.tsx'), 'utf8');
  assert.match(headerSrc, /const trimmed = zoomInput\.trim\(\);\s*if \(!trimmed\) return;/);
});
