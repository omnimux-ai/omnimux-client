import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { voiceTagLine } from './components/MaterialNode/ConfigPanel/audioParams/voicePickerModel.ts';
import { planFocusCanvasNode, findCollapsedAncestorGroupIds, FOCUS_NODE_OFFSET } from './utils/focusCanvasNode.ts';
import {
  collectVisibleSelectedGraphIds,
  descendantIdsOfGroup,
  formatGroupDeleteConfirmMessage,
  measureRelativeNodeBatchBounds,
  planCanvasSelectionDeletion,
  planSingleNodeDeletion,
  planViewportSpawnPosition,
  resolveNodeDimensions,
  resolveSpawnNodeDimensions,
} from './utils/nodeVisualMath.ts';
import { planStandaloneImportNodes } from './utils/resourcePickerPolicy.ts';
import { createPageRenameTracker } from './components/pageRenameTracker.ts';
import { resolveKeyboardShortcutAction } from './hooks/useKeyboardShortcuts.ts';
import { buildExecutionQueueView } from './components/executionQueue.ts';
import { useTableStore } from '../store/tableStore.ts';
import { tableDocumentCache } from '../store/tableDocumentCache.ts';
import zh from '../i18n/dict.zh.ts';
import en from '../i18n/dict.en.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_ROOT = join(HERE, '../../..');
const read = (rel) => readFileSync(join(WORKFLOW_ROOT, rel), 'utf8');

describe('UX overhaul regression: omnimux-workflow', () => {
  it('ProjectLibraryPage removes disabled featured tab and uses explicit save label', () => {
    const src = read('src/client/projects/ProjectLibraryPage.jsx');
    assert.doesNotMatch(src, /id:\s*'featured'/);
    assert.doesNotMatch(src, /共创项目（即将上线）/);
    assert.match(src, /confirmLabel\s*=\s*'保存'/);
  });

  it('AppTab removes silent KNOWN_OFFICIAL_MODELS fallback, exposes retryable catalog error, guards stale responses, and reconciles selection', () => {
    const src = read('src/client/projects/AppTab.jsx');
    assert.match(src, /catalogSeqRef/);
    assert.match(src, /isLatest\(\)/);
    assert.match(src, /selectedModelObj/);
    assert.match(src, /if\s*\(!selectedModelObj\)\s*return/);
    assert.match(src, /effectiveSelectedModelId/);
    assert.match(src, /setCatalogStatus\('error'\)/);
    assert.match(src, /模型目录暂不可用/);
    assert.match(src, /重试/);
    assert.match(src, /className="omx-apptab-catalog-retry-btn"/);
    assert.doesNotMatch(src, /setModelCatalog\(null\)/);
    assert.doesNotMatch(src, /useState\(\(\)\s*=>\s*KNOWN_OFFICIAL_MODELS\)/);
    assert.doesNotMatch(src, /normalizeCatalogModels\(KNOWN_OFFICIAL_MODELS/);
    assert.doesNotMatch(src, /\.\.\.\(KNOWN_OFFICIAL_MODELS\.video/);
    assert.doesNotMatch(src, /export const KNOWN_OFFICIAL_MODELS/);
  });

  it('CanvasEditor & useCanvasClipboard & HeaderControls enforce undoStep, top-level grid align, viewport spawn, and visible undo/redo', () => {
    const editor = read('src/canvas/editor/CanvasEditor.tsx');
    const overlay = read('src/canvas/editor/components/MultiSelectOverlay.tsx');
    const clip = read('src/canvas/editor/hooks/useCanvasClipboard.ts');
    const header = read('src/canvas/editor/components/HeaderControls.tsx');

    assert.doesNotMatch(editor, /useStore\(\(s\)\s*=>\s*s\.transform\)/);
    assert.match(editor, /<MultiSelectOverlay/);
    assert.match(overlay, /viewportTransform\s*=\s*useStore\(\(s\)\s*=>\s*s\.transform\)/);
    assert.match(overlay, /\[containerRef,\s*reactFlowInstance,\s*selectedRegularNodes,\s*viewportTransform\]/);
    assert.match(editor, /pendingDeleteGroup/);
    assert.doesNotMatch(editor, /window\.confirm/);
    assert.match(editor, /planDagTidyLayout\(/);
    assert.match(editor, /applyCanvasInputMutation\(\{\s*removeNodeIds:\s*nodeIds,\s*removeEdgeIds:\s*edgeIds\s*\},\s*\{\s*undoStep:\s*true\s*\}\)/);
    assert.match(editor, /screenToFlowPosition/);
    assert.match(editor, /deleteKeyCode=\{null\}/);
    assert.match(editor, /findCollapsedAncestorGroupIds/);
    assert.match(editor, /toggleGroupCollapse/);
    assert.match(editor, /canUndo=\{canUndo\}/);
    assert.match(editor, /flowEdges\.some\(\(edge\)\s*=>\s*edge\.selected\)/);
    assert.match(editor, /hasNodeSelection/);
    assert.match(editor, /onFocusNode=\{handleFocusCanvasNode\}/);
    for (const redundantToast of ['group.toast.layout', 'group.toast.execute', 'group.toast.deleted', 'group.toast.ungrouped', 'group.toast.grouped', 'picker.importOk', 'template.toast.inserted']) {
      assert.equal(editor.includes(`toast.success(t('${redundantToast}')`), false, `must not toast redundant outcome: ${redundantToast}`);
    }

    assert.equal((clip.match(/undoStep:\s*true/g) ?? []).length, 2, 'clipboard paste and delete must both record undo steps');
    assert.match(clip, /planCanvasSelectionDeletion\(state\.nodes,\s*state\.edges\)/);
    assert.match(clip, /removeEdgeIds:\s*plan\.removeEdgeIds/);
    assert.match(clip, /removeNodeIds:\s*plan\.removeNodeIds/);
    assert.match(clip, /onConfirmGroupDelete\(plan\.pendingGroupDelete\)/);
    assert.match(clip, /collectVisibleSelectedGraphIds/);
    assert.match(clip, /copyNodesToClipboard\(visibleNodes,\s*visibleEdges\)/);
    assert.match(clip, /if\s*\(!copySelectedNodes\(\)\)\s*return;/);
    assert.match(header, /<Undo2\b/);
    assert.match(header, /<Redo2\b/);
  });

  it('ExecutionQueuePanel & CanvasPageHeader hide raw IDs, enable node focus, unify empty state, and roll back failed renames', () => {
    const queue = read('src/canvas/editor/components/ExecutionQueuePanel.tsx');
    const pageHeader = read('src/canvas/editor/components/CanvasPageHeader.tsx');
    const contextMenuHook = read('src/canvas/editor/hooks/useCanvasContextMenu.ts');

    assert.doesNotMatch(queue, /title=\{row\.nodeId\}/);
    assert.match(queue, /title=\{row\.label\}/);
    assert.match(queue, /existingNodeIds\.has\(row\.nodeId\)/);
    assert.match(queue, /onClick=\{\(\)\s*=>\s*onFocusNode\?\.\(row\.nodeId\)\}/);
    assert.match(queue, /isCompletelyEmpty/);

    assert.doesNotMatch(pageHeader, /pageError/);
    assert.match(pageHeader, /toast\.error/);
    assert.match(pageHeader, /prevTitle/);
    assert.match(pageHeader, /renameTrackerRef/);
    assert.doesNotMatch(pageHeader, /role="alert"/);

    assert.match(read('src/canvas/editor/CanvasEditor.tsx'), /descendantIdsOfGroup\(nodes,\s*groupId\)/);
    assert.match(contextMenuHook, /planSingleNodeDeletion\(state\.nodes,\s*context\.nodeId\)/);
    assert.match(contextMenuHook, /onConfirmGroupDelete\(plan\.pendingGroupDelete\)/);
    assert.match(contextMenuHook, /state\.edges[\s\S]*?state\.onEdgesChange\(selectedEdgeChanges\)/);
  });

  it('VersionDrawer, PopoverFieldConfig, ModalColumnEditor, and AssetsDrawer eliminate native confirm/alert/prompt', () => {
    const ver = read('src/canvas/components/text-stage/VersionDrawer.tsx');
    const fieldCfg = read('src/canvas/components/table-node/stage/popovers/PopoverFieldConfig.tsx');
    const colEd = read('src/canvas/components/table-node/stage/modals/ModalColumnEditor.tsx');
    const drawer = read('src/canvas/editor/components/AssetsDrawer.tsx');
    const importSvc = read('src/canvas/editor/components/assets/drawer/assetsImportService.ts');
    const menuHandlers = read('src/canvas/editor/components/assets/drawer/drawerMenuHandlers.ts');

    for (const [name, src] of [['VersionDrawer', ver], ['PopoverFieldConfig', fieldCfg], ['ModalColumnEditor', colEd], ['AssetsDrawer', drawer], ['assetsImportService', importSvc], ['drawerMenuHandlers', menuHandlers]]) {
      assert.doesNotMatch(src, /\bwindow\.(confirm|alert|prompt)\b/, `${name} must not invoke window dialogs`);
      assert.doesNotMatch(src, /(?<![.\w])(confirm|alert|prompt)\(/, `${name} must not invoke global confirm/alert/prompt`);
    }

    assert.match(ver, /<CustomModal[\s\S]*?pendingAction/);
    assert.match(fieldCfg, /<CustomModal[\s\S]*?pendingDeleteField/);
    assert.match(fieldCfg, /deleteColumnById\(pendingDeleteField\.id\)/);
    assert.match(colEd, /role="alert"/);
    assert.doesNotMatch(colEd, /#a1a1aa|>确定</);
    assert.match(menuHandlers, /await\s+requestConfirm\(/);
    assert.match(drawer, /<CustomModal[\s\S]*?dialogState/);
  });

  it('MaterialNode omits the output picker, modelVisuals drops Yearly promo, dicts drop stub copy, and middots are eliminated', () => {
    const matNode = read('src/canvas/editor/components/MaterialNode/index.tsx');
    const visuals = read('src/canvas/editor/components/MaterialNode/ConfigPanel/modelVisuals.tsx');
    const zh = read('src/canvas/i18n/dict.zh.ts');
    const en = read('src/canvas/i18n/dict.en.ts');
    const css = read('src/canvas/theme/components.css');
    const slotWells = read('src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/SlotWells.tsx');
    const pickerPolicy = read('src/canvas/editor/utils/resourcePickerPolicy.ts');
    const cascade = read('src/canvas/editor/components/MaterialNode/ConfigPanel/ModelCascadeMenu.tsx');
    const reconciler = read('src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.ts');
    const groups = read('src/shared/validation/channelGroups.ts');
    const depthSvc = read('src/workflow/videoDepth/service.ts');

    assert.doesNotMatch(matNode, /<select\b|<CustomSelect\b|wf-material-node__capability/);
    assert.doesNotMatch(visuals, /Yearly -20%| · /);
    assert.doesNotMatch(zh, /能力目录为空（stub）/);
    assert.doesNotMatch(en, /\(stub\)/);
    assert.doesNotMatch(css, /content:\s*'·'/);
    assert.doesNotMatch(slotWells, /\$\{label\}\s*·\s*\$\{model\.upstream\.label\}/);
    assert.doesNotMatch(pickerPolicy, /parts\.join\(' · '\)/);
    assert.doesNotMatch(cascade, / · /);
    assert.doesNotMatch(reconciler, /\$\{modelDisplayName\}\s*·\s*\$/);
    assert.doesNotMatch(groups, /'自备 API Key · 直连专线'/);
    assert.match(depthSvc, /'uv-missing':\s*\['deps-missing',\s*503\]/);

    assert.equal(voiceTagLine({ value: 'v1', label: 'V1', meta: { category: '旁白,剧情' } }), '旁白');
  });

  it('planFocusCanvasNode accumulates nested group parent offsets and guards cycles', () => {
    const nestedNodes = [
      { id: 'grp-outer', position: { x: 1000, y: 500 } },
      { id: 'grp-inner', position: { x: 200, y: 100 }, parentId: 'grp-outer' },
      { id: 'leaf', position: { x: 40, y: 60 }, parentId: 'grp-inner' },
    ];
    const plan = planFocusCanvasNode(nestedNodes, 'leaf');
    assert.equal(plan.focused, true);
    assert.equal(plan.x, 1240 + FOCUS_NODE_OFFSET);
    assert.equal(plan.y, 660 + FOCUS_NODE_OFFSET);

    const cyclic = [
      { id: 'a', position: { x: 10, y: 20 }, parentId: 'b' },
      { id: 'b', position: { x: 30, y: 40 }, parentId: 'a' },
    ];
    const cyclicPlan = planFocusCanvasNode(cyclic, 'a');
    assert.equal(cyclicPlan.focused, true);
    assert.equal(cyclicPlan.x, 40 + FOCUS_NODE_OFFSET);
    assert.equal(cyclicPlan.y, 60 + FOCUS_NODE_OFFSET);
  });

  it('resolveKeyboardShortcutAction blocks canvas hotkeys when a modal overlay is open', () => {
    const deleteEvt = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: 'Delete' };
    const undoEvt = { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: 'z' };
    assert.equal(resolveKeyboardShortcutAction(deleteEvt, { hasSelection: true, hasOpenModal: true }, true), null);
    assert.equal(resolveKeyboardShortcutAction(undoEvt, { hasOpenModal: true }, true), null);

    const prevDocument = globalThis.document;
    try {
      let modalPresent = true;
      globalThis.document = {
        querySelector: (sel) => (modalPresent && sel.includes('.wf-modal-overlay') ? {} : null),
      };
      assert.equal(resolveKeyboardShortcutAction(deleteEvt, { hasSelection: true }, true), null);
      assert.equal(resolveKeyboardShortcutAction(deleteEvt, { hasSelection: true, hasOpenModal: false }, true), null);
      modalPresent = false;
      assert.equal(resolveKeyboardShortcutAction(deleteEvt, { hasSelection: true }, true), 'deleteSelected');
    } finally {
      if (prevDocument === undefined) {
        delete globalThis.document;
      } else {
        globalThis.document = prevDocument;
      }
    }
  });

  it('findCollapsedAncestorGroupIds collects collapsed ancestors outermost-first and terminates on cycles', () => {
    const nodes = [
      { id: 'grp-outer', position: { x: 0, y: 0 }, data: { isCollapsed: true } },
      { id: 'grp-open', position: { x: 10, y: 10 }, parentId: 'grp-outer', data: { isCollapsed: false } },
      { id: 'grp-inner', position: { x: 20, y: 20 }, parentId: 'grp-open', data: { isCollapsed: true } },
      { id: 'leaf', position: { x: 30, y: 30 }, parentId: 'grp-inner' },
    ];
    assert.deepEqual(findCollapsedAncestorGroupIds(nodes, 'leaf'), ['grp-outer', 'grp-inner']);

    const cyclic = [
      { id: 'a', position: { x: 0, y: 0 }, parentId: 'b', data: { isCollapsed: true } },
      { id: 'b', position: { x: 0, y: 0 }, parentId: 'a', data: { isCollapsed: true } },
    ];
    assert.deepEqual(findCollapsedAncestorGroupIds(cyclic, 'a'), ['b']);
  });

  it('buildExecutionQueueView hides raw nodeId behind unnamedLabel fallback', () => {
    const view = buildExecutionQueueView({
      runs: [
        {
          executionId: 'exec-1',
          status: 'running',
          error: null,
          progress: { total: 1, completed: 0, running: 1, pending: 0, percentage: 0 },
          nodeStatuses: { node_secret_42: 'running' },
          nodeRecords: { node_secret_42: { nodeId: 'node_secret_42', status: 'running', observedStartedAt: 100 } },
        },
      ],
      now: 500,
    });
    assert.equal(view.running[0].label, '未命名节点');
    assert.equal(view.running[0].nodeId, 'node_secret_42');

    const localizedView = buildExecutionQueueView({
      runs: [
        {
          executionId: 'exec-2',
          status: 'running',
          error: null,
          progress: { total: 1, completed: 0, running: 1, pending: 0, percentage: 0 },
          nodeStatuses: { node_secret_99: 'running' },
          nodeRecords: { node_secret_99: { nodeId: 'node_secret_99', status: 'running', observedStartedAt: 100 } },
        },
      ],
      unnamedLabel: 'Untitled node',
      now: 500,
    });
    assert.equal(localizedView.running[0].label, 'Untitled node');
  });

  it('useTableStore.deleteColumnById deletes the captured column even after reordering columns', () => {
    const initialDoc = {
      version: 1,
      title: '测试字段锁定',
      rowHeight: 'low',
      columns: [
        { id: 'col_a', title: '列 A', type: 'text', visible: true, width: 120 },
        { id: 'col_b', title: '列 B', type: 'text', visible: true, width: 120 },
        { id: 'col_c', title: '列 C', type: 'text', visible: true, width: 120 },
      ],
      rows: [{ id: 'r1', cells: { col_a: 'a', col_b: 'b', col_c: 'c' } }],
    };
    tableDocumentCache.mutate('tbl_ux_lock', () => structuredClone(initialDoc), { trackHistory: false });
    useTableStore.getState().openStage('tbl_ux_lock', initialDoc);

    const capturedId = useTableStore.getState().document.columns[0].id;
    useTableStore.getState().reorderColumns(0, 2);
    useTableStore.getState().deleteColumnById(capturedId);
    assert.deepEqual(
      useTableStore.getState().document.columns.map((col) => col.id),
      ['col_b', 'col_c'],
    );
  });

  it('resolveKeyboardShortcutAction gates duplicate on hasNodeSelection while keeping edge-only delete active', () => {
    const dupEvt = { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: 'd' };
    const delEvt = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: 'Delete' };
    const backEvt = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: 'Backspace' };

    assert.equal(resolveKeyboardShortcutAction(dupEvt, { hasSelection: true, hasNodeSelection: false }, true), null);
    assert.equal(resolveKeyboardShortcutAction(delEvt, { hasSelection: true, hasNodeSelection: false }, true), 'deleteSelected');
    assert.equal(resolveKeyboardShortcutAction(backEvt, { hasSelection: true, hasNodeSelection: false }, true), 'deleteSelected');
    assert.equal(resolveKeyboardShortcutAction(dupEvt, { hasSelection: true, hasNodeSelection: true }, true), 'duplicate');
    assert.equal(resolveKeyboardShortcutAction(dupEvt, { hasSelection: true }, true), 'duplicate');
  });

  it('collectVisibleSelectedGraphIds excludes unselected hidden items/hidden edges while cascading selected collapsed groups', () => {
    const nodes = [
      { id: 'grp-collapsed', type: 'group', position: { x: 0, y: 0 }, data: { isCollapsed: true }, selected: false },
      { id: 'hidden-child', type: 'media', parentId: 'grp-collapsed', position: { x: 10, y: 10 }, data: {}, selected: true },
      { id: 'grp-selected-collapsed', type: 'group', position: { x: 150, y: 0 }, data: { isCollapsed: true }, selected: true },
      { id: 'sub-child', type: 'group', parentId: 'grp-selected-collapsed', position: { x: 10, y: 10 }, data: {}, selected: false },
      { id: 'sub-grandchild', type: 'media', parentId: 'sub-child', position: { x: 20, y: 20 }, data: {}, selected: false },
      { id: 'visible-a', type: 'media', position: { x: 300, y: 0 }, data: {}, selected: true },
      { id: 'visible-b', type: 'media', position: { x: 600, y: 0 }, data: {}, selected: true },
    ];
    const edges = [
      { id: 'edge-collapsed', source: 'hidden-child', target: 'visible-a', selected: true },
      { id: 'edge-explicitly-hidden', source: 'visible-a', target: 'visible-b', selected: true, hidden: true },
      { id: 'edge-visible', source: 'visible-a', target: 'visible-b', selected: true },
    ];

    const summary = collectVisibleSelectedGraphIds(nodes, edges);
    assert.deepEqual(
      summary.visibleNodes.map((n) => n.id),
      ['grp-collapsed', 'grp-selected-collapsed', 'visible-a', 'visible-b'],
    );
    assert.deepEqual(summary.visibleEdges.map((e) => e.id), ['edge-visible']);
    assert.deepEqual(summary.selectedNodeIds, ['grp-selected-collapsed', 'visible-a', 'visible-b']);
    assert.deepEqual(
      summary.deletableNodeIds,
      ['grp-selected-collapsed', 'sub-child', 'sub-grandchild', 'visible-a', 'visible-b'],
    );
    assert.deepEqual(summary.selectedEdgeIds, ['edge-visible']);
  });

  it('descendantIdsOfGroup collects nested subgroups and leaves recursively and guards cycles', () => {
    const nodes = [
      { id: 'grp-outer', type: 'group', position: { x: 0, y: 0 }, data: {} },
      { id: 'grp-sub', type: 'group', parentId: 'grp-outer', position: { x: 10, y: 10 }, data: {} },
      { id: 'leaf-1', type: 'media', parentId: 'grp-sub', position: { x: 20, y: 20 }, data: {} },
      { id: 'leaf-direct', type: 'media', parentId: 'grp-outer', position: { x: 30, y: 30 }, data: {} },
      { id: 'outside', type: 'media', position: { x: 400, y: 0 }, data: {} },
    ];
    assert.deepEqual(descendantIdsOfGroup(nodes, 'grp-outer'), ['grp-sub', 'leaf-1', 'leaf-direct']);

    const cyclic = [
      { id: 'g1', type: 'group', parentId: 'g2', position: { x: 0, y: 0 }, data: {} },
      { id: 'g2', type: 'group', parentId: 'g1', position: { x: 0, y: 0 }, data: {} },
    ];
    assert.deepEqual(descendantIdsOfGroup(cyclic, 'g1'), ['g2']);
  });

  it('createPageRenameTracker restores last server-confirmed title across consecutive failed renames', () => {
    const tracker = createPageRenameTracker();
    tracker.seed([{ id: 'p1', title: 'A' }]);

    const seqB = tracker.begin('p1', 'A');
    const seqC = tracker.begin('p1', 'B');
    assert.deepEqual(tracker.rollbackIfLatest('p1', seqB), { shouldRollback: false, confirmedTitle: undefined });
    assert.deepEqual(tracker.rollbackIfLatest('p1', seqC), { shouldRollback: true, confirmedTitle: 'A' });

    const seqD = tracker.begin('p1', 'A');
    const seqE = tracker.begin('p1', 'D');
    tracker.commitSuccess('p1', seqE, 'E');
    assert.deepEqual(tracker.rollbackIfLatest('p1', seqD), { shouldRollback: false, confirmedTitle: undefined });

    const seqF = tracker.begin('p1', 'E');
    assert.deepEqual(tracker.rollbackIfLatest('p1', seqF), { shouldRollback: true, confirmedTitle: 'E' });

    // Interleaving: A -> B (seqG, slow ok) & B -> C (seqH, fast fail) -> late B must sync UI & confirmedTitle
    const seqG = tracker.begin('p1', 'E');
    const seqH = tracker.begin('p1', 'G');
    assert.deepEqual(tracker.rollbackIfLatest('p1', seqH), { shouldRollback: true, confirmedTitle: 'E' });
    assert.deepEqual(tracker.commitSuccess('p1', seqG, 'G'), { shouldApplyTitle: true, title: 'G' });
    const seqI = tracker.begin('p1', 'G');
    assert.deepEqual(tracker.rollbackIfLatest('p1', seqI), { shouldRollback: true, confirmedTitle: 'G' });

    // 4-way interleaving: G -> B(1) -> C(2) -> D(3); D fails first, then B and C both succeed
    const sB = tracker.begin('p2', 'Start');
    const sC = tracker.begin('p2', 'B');
    const sD = tracker.begin('p2', 'C');
    assert.deepEqual(tracker.rollbackIfLatest('p2', sD), { shouldRollback: true, confirmedTitle: 'Start' });
    assert.deepEqual(tracker.commitSuccess('p2', sB, 'B'), { shouldApplyTitle: true, title: 'B' });
    assert.deepEqual(tracker.commitSuccess('p2', sC, 'C'), { shouldApplyTitle: true, title: 'C' });
    assert.deepEqual(tracker.commitSuccess('p2', sB, 'B-stale'), { shouldApplyTitle: false, title: undefined });
  });

  it('planCanvasSelectionDeletion and planSingleNodeDeletion gate group cascade behind confirmation', () => {
    const nodes = [
      { id: 'grp-1', type: 'group', position: { x: 0, y: 0 }, data: { title: '主体分组', isCollapsed: true }, selected: true },
      { id: 'child-1', type: 'media', parentId: 'grp-1', position: { x: 10, y: 10 }, data: {}, selected: false },
      { id: 'loose-1', type: 'media', position: { x: 300, y: 0 }, data: {}, selected: true },
    ];
    const edges = [{ id: 'e-1', source: 'loose-1', target: 'grp-1', selected: true }];

    const selPlan = planCanvasSelectionDeletion(nodes, edges);
    assert.deepEqual(selPlan.pendingGroupDelete, {
      groupIds: ['grp-1'],
      groupTitle: '主体分组',
      extraNodeIds: ['loose-1'],
      removeEdgeIds: ['e-1'],
      descendantCount: 1,
    });

    const singleGroupPlan = planSingleNodeDeletion(nodes, 'grp-1');
    assert.equal(singleGroupPlan.pendingGroupDelete?.descendantCount, 1);
    assert.deepEqual(singleGroupPlan.removeNodeIds, ['grp-1', 'child-1']);

    const singleRegularPlan = planSingleNodeDeletion(nodes, 'loose-1');
    assert.equal(singleRegularPlan.pendingGroupDelete, null);
    assert.deepEqual(singleRegularPlan.removeNodeIds, ['loose-1']);

    const regularOnlyPlan = planCanvasSelectionDeletion(
      nodes.map((n) => (n.id === 'grp-1' ? { ...n, selected: false } : n)),
      edges,
    );
    assert.equal(regularOnlyPlan.pendingGroupDelete, null);
    assert.deepEqual(regularOnlyPlan.removeNodeIds, ['loose-1']);

    const css = read('src/canvas/theme/components.css');
    const modalInputCss = css.slice(css.indexOf('.wf-modal-input'), css.indexOf('.wf-modal-error'));
    assert.ok(modalInputCss.includes('.wf-modal-input:focus-visible'));
    assert.doesNotMatch(modalInputCss, /--dsw-alias-border-focus\b|outline:\s*none\b/);
    assert.match(modalInputCss, /--dsw-alias-bg-layer-2/);
    assert.match(modalInputCss, /--dsw-alias-label-primary/);
    assert.match(modalInputCss, /\.wf-modal-input:focus-visible\s*\{[\s\S]*--dsw-focus-ring-color,\s*var\(--dsw-alias-state-business-primary\)/);
    assert.match(modalInputCss, /\.wf-modal-input:focus-visible\s*\{[\s\S]*--dsw-alias-border-selected/);

    const tableCss = read('src/canvas/theme/table-node.css');
    const tableModalSection = tableCss.slice(tableCss.indexOf('5. 【添加/编辑列】'), tableCss.indexOf('.wf-modal-select-wrapper'));
    assert.doesNotMatch(tableCss, /^\s*\.wf-modal-input\s*\{/m);
    assert.doesNotMatch(tableModalSection, /color:\s*#f4f4f5\b/);

    const zhTemplates = {
      single: zh['group.deleteConfirm'],
      multi: zh['group.deleteConfirmMulti'],
      extraSuffix: zh['group.deleteConfirmExtraSuffix'],
      extraNodes: zh['group.deleteConfirmExtraNodes'],
      extraEdges: zh['group.deleteConfirmExtraEdges'],
      extraJoiner: zh['group.deleteConfirmExtraJoiner'],
    };
    const enTemplates = {
      single: en['group.deleteConfirm'],
      multi: en['group.deleteConfirmMulti'],
      extraSuffix: en['group.deleteConfirmExtraSuffix'],
      extraNodes: en['group.deleteConfirmExtraNodes'],
      extraEdges: en['group.deleteConfirmExtraEdges'],
      extraJoiner: en['group.deleteConfirmExtraJoiner'],
    };

    assert.equal(
      formatGroupDeleteConfirmMessage(singleGroupPlan.pendingGroupDelete, zhTemplates),
      '确定要删除分组「主体分组」吗？组内节点将一并移除。',
    );
    assert.equal(
      formatGroupDeleteConfirmMessage(selPlan.pendingGroupDelete, zhTemplates),
      '确定要删除分组「主体分组」吗？组内节点将一并移除。同时还将移除 1 个其他选中节点、1 条选中连线。',
    );
    assert.equal(
      formatGroupDeleteConfirmMessage(
        { groupIds: ['grp-1', 'grp-2'], groupTitle: '主体分组', extraNodeIds: ['loose-1'], removeEdgeIds: [], descendantCount: 3 },
        zhTemplates,
      ),
      '确定要删除所选的 2 个分组吗？组内共 3 个节点将一并移除。同时还将移除 1 个其他选中节点。',
    );
    assert.equal(
      formatGroupDeleteConfirmMessage(singleGroupPlan.pendingGroupDelete, enTemplates),
      'Are you sure you want to delete group "主体分组"? All nodes in it will be deleted.',
    );
    assert.equal(
      formatGroupDeleteConfirmMessage(selPlan.pendingGroupDelete, enTemplates),
      'Are you sure you want to delete group "主体分组"? All nodes in it will be deleted. 1 other selected node(s) and 1 selected edge(s) will also be removed.',
    );
    assert.equal(
      formatGroupDeleteConfirmMessage(
        { groupIds: ['grp-1', 'grp-2'], groupTitle: 'Group A', extraNodeIds: [], removeEdgeIds: ['e-1'], descendantCount: 3 },
        enTemplates,
      ),
      'Are you sure you want to delete 2 selected groups? All 3 nodes inside them will be deleted. 1 selected edge(s) will also be removed.',
    );
    assert.equal(
      formatGroupDeleteConfirmMessage(
        { groupIds: ['grp-dollar'], groupTitle: '$& Group', extraNodeIds: [], removeEdgeIds: [], descendantCount: 1 },
        zhTemplates,
      ),
      '确定要删除分组「$& Group」吗？组内节点将一并移除。',
    );
    assert.equal(
      formatGroupDeleteConfirmMessage(
        { groupIds: ['grp-dollar'], groupTitle: '$& Group', extraNodeIds: [], removeEdgeIds: [], descendantCount: 1 },
        enTemplates,
      ),
      'Are you sure you want to delete group "$& Group"? All nodes in it will be deleted.',
    );

    const editor = read('src/canvas/editor/CanvasEditor.tsx');
    const modalBlock = editor.slice(editor.lastIndexOf('<CustomModal'));
    assert.match(modalBlock, /title=\{t\('group\.deleteModalTitle'\)\}/);
    assert.match(modalBlock, /\{t\('group\.deleteModalCancel'\)\}/);
    assert.match(modalBlock, /\{t\('group\.deleteModalConfirm'\)\}/);
    assert.doesNotMatch(modalBlock, />删除分组<|>取消<|title="删除分组"/);
    assert.equal(zh['group.deleteModalTitle'], '删除分组');
    assert.equal(zh['group.deleteModalCancel'], '取消');
    assert.equal(zh['group.deleteModalConfirm'], '删除分组');
    assert.equal(en['group.deleteModalTitle'], 'Delete group');
    assert.equal(en['group.deleteModalCancel'], 'Cancel');
    assert.equal(en['group.deleteModalConfirm'], 'Delete group');

    const versionDrawer = read('src/canvas/components/text-stage/VersionDrawer.tsx');
    const vdModal = versionDrawer.slice(versionDrawer.indexOf('<CustomModal'));
    const vdModalChrome = vdModal.slice(0, vdModal.indexOf('<p className="wf-modal-desc">'));
    assert.doesNotMatch(vdModalChrome, /删除快照|回滚版本|确认回滚|>取消</);
    assert.match(vdModal, /t\('textStage\.revertTitle'\)/);
    assert.match(vdModal, /t\('textStage\.applyVersion'\)/);
    assert.equal(zh['textStage.revertTitle'], '回滚版本');
    assert.equal(en['textStage.revertTitle'], 'Revert version');

    const assetsDrawer = read('src/canvas/editor/components/AssetsDrawer.tsx');
    const adModal = assetsDrawer.slice(assetsDrawer.indexOf('<CustomModal'));
    assert.doesNotMatch(adModal, />\s*取消\s*<|>\s*\{dialogState\.confirmLabel\s*\?\?\s*'保存'\}\s*<|>\s*\{dialogState\.confirmLabel\s*\?\?\s*'确认'\}\s*<|'名称不能为空'/);
    assert.match(adModal, /t\('assets\.dialog\.cancel'\)/);
    assert.equal(en['assets.dialog.cancel'], 'Cancel');
    assert.equal(en['assets.dialog.save'], 'Save');
    assert.equal(en['assets.dialog.confirm'], 'Confirm');
    assert.equal(en['assets.dialog.emptyName'], 'Name cannot be empty');
  });

  it('AssetsDrawer dialog callers localize prompts and confirms across both zh and en and preserve literal $& patterns', async () => {
    const drawerSrc = read('src/canvas/editor/components/AssetsDrawer.tsx');
    const menuHandlersSrc = read('src/canvas/editor/components/assets/drawer/drawerMenuHandlers.ts');
    const importSvcSrc = read('src/canvas/editor/components/assets/drawer/assetsImportService.ts');

    assert.match(menuHandlersSrc, /^import type React from 'react';/m);
    assert.match(drawerSrc, /executeAssetMenuAction\(action,\s*item,\s*\{[\s\S]*?\bt\b[\s\S]*?\}\)/);
    assert.match(drawerSrc, /executeFolderMenuAction\(action,\s*item,\s*\{[\s\S]*?\bt\b[\s\S]*?\}\)/);
    assert.match(drawerSrc, /createNewSubject\(subjectLibrary,\s*guard,\s*ticket,\s*requestPrompt,\s*t\)/);
    assert.match(drawerSrc, /executeCreateFolder\(\{\s*guard,\s*projectAssets,\s*requestPrompt,\s*t\s*\}\)/);
    assert.match(drawerSrc, /!e\.nativeEvent\.isComposing/);
    assert.match(drawerSrc, /<label htmlFor=\{promptInputId\}/);
    assert.match(drawerSrc, /<input[\s\S]*?id=\{promptInputId\}/);
    assert.doesNotMatch(menuHandlersSrc, /title:\s*['"`][一-龥]|confirmLabel:\s*['"`][一-龥]/);
    assert.doesNotMatch(importSvcSrc, /title:\s*['"`][一-龥]|confirmLabel:\s*['"`][一-龥]/);

    const resolveDir = join(WORKFLOW_ROOT, 'src/canvas/editor/components/assets/drawer');
    const bundled = await build({
      stdin: {
        contents: [
          "export { executeAssetMenuAction, executeFolderMenuAction, createNewSubject } from './drawerMenuHandlers.ts';",
          "export { executeCreateFolder } from './assetsImportService.ts';",
        ].join('\n'),
        resolveDir,
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      plugins: [
        {
          name: 'drawer-test-stubs',
          setup(buildApi) {
            buildApi.onResolve({ filter: /\/ui$/ }, () => ({ path: 'ui', namespace: 'stub-ui' }));
            buildApi.onLoad({ filter: /.*/, namespace: 'stub-ui' }, () => ({
              contents: 'export const toast = { success() {}, error() {}, warning() {}, info() {} };',
            }));
            buildApi.onResolve({ filter: /\/bridge\// }, (args) => ({ path: args.path, namespace: 'stub-bridge' }));
            buildApi.onLoad({ filter: /.*/, namespace: 'stub-bridge' }, () => ({
              contents: [
                'export const pickLocalFiles = async () => null;',
                'export const importMediaBytes = async () => { throw new Error("unused"); };',
                'export const ingestWorkspaceAssets = async () => ({ ok: false, status: 500, body: {} });',
                'export const createAssetsLibraryClient = () => ({ async pickAssets() { return { interpretation: { kind: "cancel" } }; } });',
                'export const interpretPickResponse = () => ({ kind: "cancel" });',
              ].join('\n'),
            }));
          },
        },
      ],
    });

    const mod = await import(
      `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`,
    );

    const guard = { capture: () => ({}), isCurrent: () => true };
    const projectAssets = {
      assets: [{ id: 'fld-1', name: '$&Footage', type: 'folder' }],
      moveNode: async () => true,
      deleteNode: async () => true,
      renameFolder: async () => true,
      mkdir: async () => true,
    };
    const assetItem = { id: 'asset-1', name: '$&.png', type: 'image' };
    const folderItem = { id: 'fld-2', name: '$&Scenes', type: 'folder' };
    const cjk = /[一-龥]/;

    const runs = [
      { label: 'default-zh', translator: undefined, dict: zh, expectNoCjk: false },
      { label: 'explicit-zh', translator: (key) => zh[key] ?? key, dict: zh, expectNoCjk: false },
      { label: 'explicit-en', translator: (key) => en[key] ?? key, dict: en, expectNoCjk: true },
    ];

    for (const run of runs) {
      const prompts = [];
      const confirms = [];
      const requestPrompt = async (req) => {
        prompts.push(req);
        return null;
      };
      const requestConfirm = async (req) => {
        confirms.push(req);
        return false;
      };

      const assetOpts = {
        guard,
        ticket: {},
        insertToConversation: () => {},
        projectAssets,
        requestPrompt,
        requestConfirm,
        ...(run.translator ? { t: run.translator } : {}),
      };
      const folderOpts = {
        guard,
        ticket: {},
        projectAssets,
        requestPrompt,
        requestConfirm,
        ...(run.translator ? { t: run.translator } : {}),
      };

      await mod.executeAssetMenuAction('move-to', assetItem, assetOpts);
      await mod.executeAssetMenuAction('delete', assetItem, assetOpts);
      await mod.executeFolderMenuAction('rename', folderItem, folderOpts);
      await mod.executeFolderMenuAction('move-to', folderItem, folderOpts);
      await mod.executeFolderMenuAction('delete', folderItem, folderOpts);
      await mod.createNewSubject({ createSubject: async () => null }, guard, {}, requestPrompt, run.translator);
      await mod.executeCreateFolder({ guard, projectAssets, requestPrompt, ...(run.translator ? { t: run.translator } : {}) });

      assert.equal(prompts.length, 5, run.label);
      assert.equal(confirms.length, 2, run.label);

      assert.deepEqual(prompts[0], {
        title: run.dict['assets.dialog.moveTitle'],
        label: run.dict['assets.dialog.moveLabel'].replace('{folders}', () => '$&Footage'),
        defaultValue: '$&Footage',
        placeholder: run.dict['assets.dialog.movePlaceholder'],
        confirmLabel: run.dict['assets.dialog.moveConfirm'],
      }, run.label);
      assert.deepEqual(prompts[1], {
        title: run.dict['assets.dialog.renameFolderTitle'],
        label: run.dict['assets.dialog.folderNameLabel'],
        defaultValue: '$&Scenes',
        placeholder: run.dict['assets.dialog.folderNamePlaceholder'],
        confirmLabel: run.dict['assets.dialog.save'],
      }, run.label);
      assert.deepEqual(prompts[2], {
        title: run.dict['assets.dialog.moveTitle'],
        label: run.dict['assets.dialog.moveLabel'].replace('{folders}', () => '$&Footage'),
        defaultValue: '$&Footage',
        placeholder: run.dict['assets.dialog.movePlaceholder'],
        confirmLabel: run.dict['assets.dialog.moveConfirm'],
      }, run.label);
      assert.deepEqual(prompts[3], {
        title: run.dict['assets.dialog.newSubjectTitle'],
        label: run.dict['assets.dialog.subjectNameLabel'],
        defaultValue: run.dict['assets.dialog.newSubjectDefault'],
        placeholder: run.dict['assets.dialog.subjectNamePlaceholder'],
        confirmLabel: run.dict['assets.dialog.create'],
      }, run.label);
      assert.deepEqual(prompts[4], {
        title: run.dict['assets.dialog.newFolderTitle'],
        label: run.dict['assets.dialog.folderNameLabel'],
        defaultValue: run.dict['assets.dialog.newFolderDefault'],
        placeholder: run.dict['assets.dialog.newFolderPlaceholder'],
        confirmLabel: run.dict['assets.dialog.create'],
      }, run.label);
      assert.deepEqual(confirms[0], {
        title: run.dict['assets.dialog.deleteAssetTitle'],
        message: run.dict['assets.dialog.deleteMessage'].replace('{name}', () => '$&.png'),
        confirmLabel: run.dict['assets.dialog.deleteAssetConfirm'],
        danger: true,
      }, run.label);
      assert.deepEqual(confirms[1], {
        title: run.dict['assets.dialog.deleteFolderTitle'],
        message: run.dict['assets.dialog.deleteMessage'].replace('{name}', () => '$&Scenes'),
        confirmLabel: run.dict['assets.dialog.deleteFolderConfirm'],
        danger: true,
      }, run.label);

      assert.ok(prompts[0].label.includes('$&Footage'), 'literal $& folder name preserved');
      assert.ok(confirms[0].message.includes('$&.png'), 'literal $& asset name preserved');

      if (run.expectNoCjk) {
        for (const req of [...prompts, ...confirms]) {
          for (const field of [req.title, req.label, req.message, req.defaultValue, req.placeholder, req.confirmLabel]) {
            if (typeof field === 'string') {
              assert.equal(cjk.test(field), false, `English dialog request leaked CJK: ${field}`);
            }
          }
        }
      }
    }
  });

  it('planViewportSpawnPosition resolves node dimensions, avoids top-level groups and giant obstacles, and never overlaps on consecutive adds', () => {
    const editorSrc = read('src/canvas/editor/CanvasEditor.tsx');
    assert.match(editorSrc, /canvasContainerRef\.current\?\.getBoundingClientRect\(\)/);
    assert.match(editorSrc, /<div\s+ref=\{canvasContainerRef\}\s+className="wf-canvas-editor"/);
    assert.match(editorSrc, /getViewportSpawnPosition\(index,\s*type\)/);
    assert.match(editorSrc, /getViewportSpawnPosition\(count,\s*asset\.type\)/);
    assert.match(editorSrc, /planViewportSpawnPosition\([\s\S]*?nodeType/);

    // Verify table type is not shadowed by data.materialType === 'table'
    assert.deepEqual(
      resolveNodeDimensions({ type: 'table', data: { materialType: 'table' }, position: { x: 0, y: 0 } }),
      { width: 380, height: 280, headerOffset: 28 },
    );
    assert.deepEqual(resolveSpawnNodeDimensions('comfy-page'), { width: 420, height: 360, headerOffset: 28 });
    assert.deepEqual(resolveSpawnNodeDimensions('director'), { width: 350, height: 374, headerOffset: 28 });
    assert.deepEqual(resolveSpawnNodeDimensions('text'), { width: 350, height: 500, headerOffset: 28 });

    const firstTable = planViewportSpawnPosition({ center: { x: 500, y: 400 }, existingNodes: [], nodeType: 'table' });
    assert.deepEqual(firstTable, { x: 310, y: 260 });

    const boxesOverlap = (a, b, pad = 18) => (
      a.left < b.right + pad
      && a.right + pad > b.left
      && a.top < b.bottom + pad
      && a.bottom + pad > b.top
    );
    const toFootprint = (node) => {
      const dims = resolveNodeDimensions(node);
      return {
        left: node.position.x,
        right: node.position.x + dims.width,
        top: node.position.y - dims.headerOffset,
        bottom: node.position.y + dims.height,
      };
    };
    const toNodeBoxes = (node) => {
      const dims = resolveNodeDimensions(node);
      const boxes = [
        {
          left: node.position.x,
          right: node.position.x + dims.width,
          top: node.position.y,
          bottom: node.position.y + dims.height,
        },
      ];
      if (dims.headerOffset > 0) {
        boxes.push({
          left: node.position.x,
          right: node.position.x + Math.min(dims.width + 8, 222),
          top: node.position.y - dims.headerOffset,
          bottom: node.position.y,
        });
      }
      return boxes;
    };
    const anyBoxOverlaps = (aBoxes, bBoxes, pad = 18) =>
      aBoxes.some((a) => bBoxes.some((b) => boxesOverlap(a, b, pad)));

    // 15 consecutive tables (380x280, unmeasured) must never overlap
    const tables = [];
    for (let i = 0; i < 15; i += 1) {
      const pos = planViewportSpawnPosition({ center: { x: 500, y: 400 }, existingNodes: tables, nodeType: 'table' });
      tables.push({ id: `tbl-${i}`, type: 'table', data: { materialType: 'table' }, position: pos });
    }
    for (let i = 0; i < tables.length; i += 1) {
      for (let j = i + 1; j < tables.length; j += 1) {
        assert.equal(
          anyBoxOverlaps(toNodeBoxes(tables[i]), toNodeBoxes(tables[j])),
          false,
          `table ${i} and table ${j} must not overlap`,
        );
      }
    }

    // 15 consecutive mixed types (comfy-page, director, text, table) must never overlap
    const mixedTypes = ['comfy-page', 'director', 'text', 'table'];
    const mixed = [];
    for (let i = 0; i < 15; i += 1) {
      const kind = mixedTypes[i % mixedTypes.length];
      const pos = planViewportSpawnPosition({ center: { x: 500, y: 400 }, existingNodes: mixed, nodeType: kind });
      if (kind === 'text') {
        mixed.push({ id: `m-${i}`, type: 'material', data: { materialType: 'text' }, position: pos });
      } else {
        mixed.push({ id: `m-${i}`, type: kind, position: pos });
      }
    }
    for (let i = 0; i < mixed.length; i += 1) {
      for (let j = i + 1; j < mixed.length; j += 1) {
        assert.equal(
          anyBoxOverlaps(toNodeBoxes(mixed[i]), toNodeBoxes(mixed[j])),
          false,
          `mixed node ${i} and ${j} must not overlap`,
        );
      }
    }

    // Centered top-level group node must be avoided
    const groupNode = { id: 'grp-center', type: 'group', position: { x: 300, y: 250 }, style: { width: 400, height: 300 } };
    const besideGroupPos = planViewportSpawnPosition({ center: { x: 500, y: 400 }, existingNodes: [groupNode], nodeType: 'table' });
    const incomingTableBox = toFootprint({ type: 'table', position: besideGroupPos });
    assert.equal(boxesOverlap(incomingTableBox, toFootprint(groupNode)), false, 'must not spawn inside top-level group');

    // Giant obstacle spanning all finite shelf slots must still yield a clear position below it
    const giantNode = { id: 'giant', type: 'material', position: { x: -2000, y: -2000 }, measured: { width: 6000, height: 25000 } };
    const belowGiantPos = planViewportSpawnPosition({ center: { x: 500, y: 400 }, existingNodes: [giantNode], nodeType: 'text' });
    const belowGiantBox = toFootprint({ type: 'material', data: { materialType: 'text' }, position: belowGiantPos });
    assert.equal(boxesOverlap(belowGiantBox, toFootprint(giantNode)), false, 'must avoid giant obstacle past shelf search');

    const panned = planViewportSpawnPosition({ center: { x: 3000, y: 2000 }, existingNodes: tables, nodeType: 'table' });
    assert.deepEqual(panned, { x: 2810, y: 1860 });

    // Expanded group title bar sits above node.position.y scaled by inverseScale (38px at zoom=1, 76px at zoom=0.5)
    assert.match(editorSrc, /batchNodes:\s*plan\.addNodes/);
    assert.match(editorSrc, /planViewportSpawnPosition\(\{[\s\S]*?zoom/);

    assert.deepEqual(
      resolveNodeDimensions({ type: 'material', data: { materialType: 'document' }, position: { x: 0, y: 0 } }),
      { width: 350, height: 350, headerOffset: 28 },
    );

    // Bidirectional 50%-zoom vertical group title test: clear at zoom=1, collides & moves at zoom=0.5
    const expandedGroupBelow = { id: 'grp-title', type: 'group', position: { x: 300, y: 560 }, style: { width: 400, height: 300 }, data: {} };
    assert.deepEqual(
      planViewportSpawnPosition({ center: { x: 500, y: 360 }, existingNodes: [expandedGroupBelow], nodeType: 'table', zoom: 1 }),
      { x: 310, y: 220 },
    );
    const halfZoomTablePos = planViewportSpawnPosition({
      center: { x: 500, y: 360 },
      existingNodes: [expandedGroupBelow],
      nodeType: 'table',
      zoom: 0.5,
    });
    assert.notDeepEqual(halfZoomTablePos, { x: 310, y: 220 });
    const halfZoomGroupTitle = { left: 312, right: 312 + Math.ceil((84 + 42) * 2), top: 560 - 76, bottom: 560 };
    assert.equal(boxesOverlap(toFootprint({ type: 'table', position: halfZoomTablePos }), halfZoomGroupTitle), false);

    // 50%-zoom horizontal group title overhang test: clear of body edge at zoom=1, avoids overhanging title at zoom=0.5
    const longTitleGroup = {
      id: 'grp-overhang',
      type: 'group',
      position: { x: 300, y: 250 },
      style: { width: 400, height: 300 },
      data: { title: 'Long Group Title Extending Past Right Edge' },
    };
    assert.deepEqual(
      planViewportSpawnPosition({ center: { x: 908, y: 390 }, existingNodes: [longTitleGroup], nodeType: 'table', zoom: 1 }),
      { x: 718, y: 250 },
    );
    const overhangPos = planViewportSpawnPosition({
      center: { x: 908, y: 390 },
      existingNodes: [longTitleGroup],
      nodeType: 'table',
      zoom: 0.5,
    });
    assert.notDeepEqual(overhangPos, { x: 718, y: 250 });
    const longGroupTitleBox = { left: 312, right: 312 + 242 * 2, top: 250 - 76, bottom: 250 };
    const overhangTableBoxes = [
      { left: overhangPos.x, right: overhangPos.x + 380, top: overhangPos.y, bottom: overhangPos.y + 280 },
      { left: overhangPos.x, right: overhangPos.x + 222 * 2, top: overhangPos.y - 56, bottom: overhangPos.y },
    ];
    for (const box of overhangTableBoxes) {
      assert.equal(boxesOverlap(box, longGroupTitleBox), false, 'must avoid 50%-zoom horizontal group title overhang');
    }

    const toScaledMaterialBoxes = (batchNode, offset, invScale) => {
      const shiftedX = batchNode.position.x + offset.x;
      const shiftedY = batchNode.position.y + offset.y;
      const label = String(batchNode.data?.label || '');
      const titleWidth = Math.min(358, Math.min(180, label.length * 14) + 42);
      return [
        { left: shiftedX, right: shiftedX + 350, top: shiftedY, bottom: shiftedY + 350 },
        {
          left: shiftedX,
          right: shiftedX + Math.ceil(titleWidth * invScale),
          top: shiftedY - Math.ceil(28 * invScale),
          bottom: shiftedY,
        },
      ];
    };

    // Two-PNG 50%-zoom batch header test (node 0 top clearance + node 1 long-filename zoomed title width)
    const pngBatch = planStandaloneImportNodes({
      files: [
        { id: 'img-1', name: 'one.png', materialType: 'image', relativePath: 'one.png', workspaceId: 'ws-test' },
        { id: 'img-2', name: 'two.png', materialType: 'image', relativePath: 'two.png', workspaceId: 'ws-test' },
      ],
      origin: { x: 0, y: 0 },
    });
    const pngBounds = measureRelativeNodeBatchBounds(pngBatch.addNodes);
    const groupAbove = { id: 'grp-above', type: 'group', position: { x: 300, y: 0 }, style: { width: 400, height: 300 }, data: {} };
    const pngBatchCenter = { x: 500, y: 346 + Math.round(pngBounds.height / 2) };
    assert.deepEqual(
      planViewportSpawnPosition({
        center: pngBatchCenter,
        existingNodes: [groupAbove],
        batchNodes: pngBatch.addNodes,
        zoom: 1,
      }),
      { x: 325, y: 346 },
    );
    const pngBatchHalfZoom = planViewportSpawnPosition({
      center: pngBatchCenter,
      existingNodes: [groupAbove],
      batchNodes: pngBatch.addNodes,
      zoom: 0.5,
    });
    assert.notDeepEqual(pngBatchHalfZoom, { x: 325, y: 346 });
    const groupAboveBoxes = [
      { left: 300, right: 700, top: 0, bottom: 300 },
      { left: 312, right: 312 + (84 + 42) * 2, top: -76, bottom: 0 },
    ];
    for (const batchNode of pngBatch.addNodes) {
      assert.equal(
        anyBoxOverlaps(toScaledMaterialBoxes(batchNode, pngBatchHalfZoom, 2), groupAboveBoxes),
        false,
        `two-PNG batch node ${batchNode.id} at zoom=0.5 must keep 56px scaled header and body clear of groupAbove`,
      );
    }

    const longPngBatch = planStandaloneImportNodes({
      files: [
        { id: 'img-short', name: 'one.png', materialType: 'image', relativePath: 'one.png', workspaceId: 'ws-test' },
        {
          id: 'img-long',
          name: 'very-long-second-imported-image-filename.png',
          materialType: 'image',
          relativePath: 'very-long-second-imported-image-filename.png',
          workspaceId: 'ws-test',
        },
      ],
      origin: { x: 0, y: 0 },
    });
    const longPngBounds = measureRelativeNodeBatchBounds(longPngBatch.addNodes);
    const adjGroup = {
      id: 'grp-adj',
      type: 'group',
      position: { x: 400, y: 400 },
      style: { width: 400, height: 300 },
      data: { title: 'Adjacent Group' },
    };
    assert.deepEqual(
      planViewportSpawnPosition({
        center: { x: 175, y: 370 },
        existingNodes: [adjGroup],
        batchNodes: longPngBatch.addNodes,
        zoom: 1,
      }),
      { x: 0, y: 0 },
    );
    // Single-box batch placement misses node 1's 50%-zoom wide title and stays at { x: 0, y: 0 }
    assert.deepEqual(
      planViewportSpawnPosition({
        center: { x: 175, y: 370 },
        existingNodes: [adjGroup],
        nodeWidth: longPngBounds.width,
        nodeHeight: longPngBounds.height,
        headerOffset: longPngBounds.headerOffset,
        zoom: 0.5,
      }),
      { x: 0, y: 0 },
    );
    const longPngHalfZoom = planViewportSpawnPosition({
      center: { x: 175, y: 370 },
      existingNodes: [adjGroup],
      batchNodes: longPngBatch.addNodes,
      zoom: 0.5,
    });
    assert.notDeepEqual(longPngHalfZoom, { x: 0, y: 0 });
    const adjGroupHalfZoomBoxes = [
      { left: 400, right: 800, top: 400, bottom: 700 },
      { left: 412, right: 412 + (14 * 14 + 42) * 2, top: 400 - 76, bottom: 400 },
    ];
    for (const batchNode of longPngBatch.addNodes) {
      assert.equal(
        anyBoxOverlaps(toScaledMaterialBoxes(batchNode, longPngHalfZoom, 2), adjGroupHalfZoomBoxes),
        false,
        `long-filename batch node ${batchNode.id} and its 50%-zoom title must clear Adjacent Group`,
      );
    }

    // Two-JSON document batch test: bidirectionally falsifiable against old 670px group fallback height
    const docPlan = planStandaloneImportNodes({
      files: [
        { id: 'doc-1', name: 'a.json', materialType: 'document', relativePath: 'a.json', workspaceId: 'ws-test' },
        { id: 'doc-2', name: 'b.json', materialType: 'document', relativePath: 'b.json', workspaceId: 'ws-test' },
      ],
      origin: { x: 0, y: 0 },
    });
    const docBounds = measureRelativeNodeBatchBounds(docPlan.addNodes);
    assert.equal(docBounds.height, docPlan.addNodes[1].position.y + 350);
    const docGroupObstacle = { id: 'grp-doc', type: 'group', position: { x: 325, y: 1140 }, style: { width: 400, height: 300 }, data: {} };
    const docGroupBoxes = [
      { left: 325, right: 725, top: 1140, bottom: 1440 },
      { left: 337, right: 337 + 84 + 42, top: 1102, bottom: 1140 },
    ];
    const buggy670Origin = planViewportSpawnPosition({
      center: { x: 500, y: 740 },
      existingNodes: [docGroupObstacle],
      nodeWidth: 350,
      nodeHeight: 670,
      headerOffset: 28,
      zoom: 1,
    });
    assert.deepEqual(buggy670Origin, { x: 325, y: 405 });
    const buggySecondDocBox = toFootprint({
      ...docPlan.addNodes[1],
      position: { x: docPlan.addNodes[1].position.x + buggy670Origin.x, y: docPlan.addNodes[1].position.y + buggy670Origin.y },
    });
    assert.equal(
      boxesOverlap(buggySecondDocBox, docGroupBoxes[0], 0),
      true,
      'old 670px estimate allows { x: 325, y: 405 } so second 350px document overlaps grp-doc',
    );
    const docOrigin = planViewportSpawnPosition({
      center: { x: 500, y: 740 },
      existingNodes: [docGroupObstacle],
      batchNodes: docPlan.addNodes,
      zoom: 1,
    });
    assert.notDeepEqual(docOrigin, { x: 325, y: 370 });
    for (const docNode of docPlan.addNodes) {
      const shiftedNodeBoxes = toNodeBoxes({
        ...docNode,
        position: { x: docNode.position.x + docOrigin.x, y: docNode.position.y + docOrigin.y },
      });
      assert.equal(
        anyBoxOverlaps(shiftedNodeBoxes, docGroupBoxes),
        false,
        'two-JSON document batch must avoid grp-doc body and expanded title bar',
      );
    }
  });
});
