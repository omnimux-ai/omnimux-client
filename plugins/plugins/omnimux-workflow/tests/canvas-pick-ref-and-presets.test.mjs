/**
 * PR 2 CI-executed acceptance suite (`pnpm --filter omnimux-workflow test`):
 * Covers canvas click-to-pick reference mode and e-commerce/UGC prompt preset library (AC-1..AC-6).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import zhDict from '../src/canvas/i18n/dict.zh.ts';
import enDict from '../src/canvas/i18n/dict.en.ts';
import {
  BUILTIN_PROMPT_PRESETS,
  PROMPT_PRESET_CATEGORIES,
} from '../src/canvas/editor/data/builtinPromptPresets.ts';
import {
  applyPromptPresetPreservingRefs,
  deleteCustomPreset,
  readCustomPresets,
  readRecentPresetIds,
  recordRecentPreset,
  saveCustomPreset,
  stripPromptRefTokens,
} from '../src/canvas/editor/utils/promptPresetStore.ts';
import {
  classifyCanvasRefPickCandidates,
  planCanvasRefPickCommit,
  resolveAllowedRefTypes,
} from '../src/canvas/editor/utils/canvasRefPickPolicy.ts';

const WORKFLOW_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readRel = (rel) => readFileSync(join(WORKFLOW_ROOT, rel), 'utf8');

test('AC-1 & AC-6: ConfigPanel places compact triggers in prompt-header-actions with zero height regression and zero button[class*="add"] traps', () => {
  const panelSrc = readRel('src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx');
  const presetSrc = readRel('src/canvas/editor/components/MaterialNode/ConfigPanel/PromptPresetPopover.tsx');
  const bannerSrc = readRel('src/canvas/editor/components/CanvasRefPickBanner.tsx');
  const cssSrc = readRel('src/canvas/theme/components.css');

  assert.match(panelSrc, /data-testid="wf-pick-from-canvas-btn"/);
  assert.match(panelSrc, /<PromptPresetPopover/);
  assert.match(
    panelSrc,
    /className=\{`wf-config-panel__prompt-header\$\{!hasSlots && !textOnlySources\.length && !documentSources\.length && !attachedStyleRefs\.length \? ' wf-config-panel__prompt-header--empty-slots' : ''\}`\}/,
  );

  // Guard against host CSS substring trap button[class*="add"] and frosted-glass backdrop-filter
  for (const src of [panelSrc, presetSrc, bannerSrc]) {
    const buttonClasses = [...src.matchAll(/<button[\s\S]*?className\s*=\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
    for (const cls of buttonClasses) {
      assert.equal(cls.toLowerCase().includes('add'), false, `Button class "${cls}" must not contain "add"`);
    }
  }
  const pr2Css = cssSrc.slice(cssSrc.indexOf('PR 2: Canvas Click-to-Pick Reference Mode'));
  assert.ok(pr2Css.length > 100);
  assert.equal(pr2Css.includes('backdrop-filter'), false, 'PR 2 popovers/banners must never use backdrop-filter');
  assert.match(pr2Css, /\.wf-config-panel__header-chip\s*\{[\s\S]*?height:\s*28px;/);
});

test('AC-2 & AC-3: CanvasRefPickBanner uses LIFO dismiss layer and CanvasEditor prevents selection theft while committing undoable edges', () => {
  const bannerSrc = readRel('src/canvas/editor/components/CanvasRefPickBanner.tsx');
  const editorSrc = readRel('src/canvas/editor/CanvasEditor.tsx');
  const storeSrc = readRel('src/canvas/store/canvasStore.ts');

  assert.match(bannerSrc, /useCanvasDismissLayer\(/);
  assert.match(bannerSrc, /dismissOnOutsidePointerDown:\s*false/);
  assert.match(bannerSrc, /wf-ref-pick-banner/);
  assert.match(editorSrc, /change\.type !== 'select'/);
  assert.match(editorSrc, /data-ref-pick-active=\{refPickSession \? 'true' : undefined\}/);
  assert.match(editorSrc, /wf-node--ref-pick-eligible/);
  assert.match(editorSrc, /wf-node--ref-pick-dimmed/);
  assert.match(editorSrc, /applyCanvasInputMutation\(commitPlan\.mutation,\s*\{\s*undoStep:\s*true\s*\}\)/);
  assert.match(storeSrc, /startRefPickSession:/);
  assert.match(storeSrc, /cancelRefPickSession:/);

  const imgTarget = {
    id: 't1',
    type: 'material',
    position: { x: 0, y: 0 },
    data: { materialType: 'image', nodeKind: 'generate', status: 'empty' },
  };
  const imgSrc = {
    id: 's-img',
    type: 'material',
    position: { x: -200, y: 0 },
    data: { materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.com/1.png' },
  };
  const audioSrc = {
    id: 's-aud',
    type: 'material',
    position: { x: -200, y: 120 },
    data: { materialType: 'audio', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.com/1.mp3' },
  };
  const allowed = resolveAllowedRefTypes(imgTarget);
  const classified = classifyCanvasRefPickCandidates({
    targetNodeId: 't1',
    nodes: [imgTarget, imgSrc, audioSrc],
    edges: [],
    allowedTypes: allowed,
  });
  assert.equal(classified.eligibleIds.has('s-img'), true);
  assert.equal(classified.ineligibleIds.has('s-aud'), true);

  const plan = planCanvasRefPickCommit({
    targetNodeId: 't1',
    sourceNodeId: 's-img',
    nodes: [imgTarget, imgSrc],
    edges: [],
  });
  assert.equal(plan.status, 'allowed');
  assert.deepEqual(plan.mutation, { addEdges: [{ source: 's-img', target: 't1' }] });
});

test('AC-4, AC-5 & AC-6: Prompt preset categories, CRUD, @ref preservation, and bilingual key parity with zero middle dots', () => {
  assert.equal(BUILTIN_PROMPT_PRESETS.length, 15);
  assert.equal(PROMPT_PRESET_CATEGORIES.length, 6);
  for (const cat of PROMPT_PRESET_CATEGORIES) {
    assert.equal(cat.labelZh.includes('·'), false);
    assert.ok(cat.labelZh.length <= 4, `Category label "${cat.labelZh}" must stay within 4 CJK chars`);
  }

  const pr2Keys = [
    'refPick.triggerLabel',
    'refPick.triggerTooltip',
    'refPick.bannerPrompt',
    'refPick.pickedCount',
    'refPick.returnToNode',
    'refPick.doneEsc',
    'preset.triggerLabel',
    'preset.triggerTooltip',
    'preset.dialogTitle',
    'preset.tabOfficial',
    'preset.tabCustom',
    'preset.tabRecent',
    'preset.close',
    'preset.searchPlaceholder',
    'preset.empty',
    'preset.actionApply',
    'preset.actionAppend',
    'preset.actionSpawnText',
    'preset.actionDelete',
    'preset.savePlaceholder',
    'preset.actionSave',
    'preset.saveEmptyBody',
    'preset.saveEmptyTitle',
  ];
  for (const k of pr2Keys) {
    assert.equal(typeof zhDict[k], 'string', `zh missing ${k}`);
    assert.equal(typeof enDict[k], 'string', `en missing ${k}`);
    assert.equal(zhDict[k].includes('·'), false, `zh.${k} contains middle dot`);
    assert.equal(enDict[k].includes('·'), false, `en.${k} contains middle dot`);
  }

  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const list1 = saveCustomPreset(
    { title: '我的主图', template: '@ref[x:0:参考图 A] 高清棚拍主体', category: 'ecommerce-hero' },
    storage,
  );
  assert.equal(list1.length, 1);
  assert.equal(stripPromptRefTokens('@ref[x:0:参考图 A] 高清棚拍主体'), '高清棚拍主体');
  assert.equal(readCustomPresets(storage).length, 1);
  recordRecentPreset(list1[0].id, storage);
  assert.equal(readRecentPresetIds(storage)[0], list1[0].id);
  deleteCustomPreset(list1[0].id, storage);
  assert.equal(readCustomPresets(storage).length, 0);

  const merged = applyPromptPresetPreservingRefs(
    '旧指令 @ref[n1:0:Main Shot 1] @ref[n2:1:Bg Tile]',
    '全新电商主图光线',
    'replace',
  );
  assert.equal(merged, '@ref[n1:0:Main Shot 1] @ref[n2:1:Bg Tile] 全新电商主图光线');
});

test('AC-1 & AC-6 (#799): Updated trigger labels and top toolbar placement above slot row', () => {
  const panelSrc = readRel('src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx');
  assert.equal(zhDict['refPick.triggerLabel'], '画布参考');
  assert.equal(zhDict['preset.triggerLabel'], '预设提示词');
  assert.equal(enDict['refPick.triggerLabel'], 'Canvas Reference');
  assert.equal(enDict['preset.triggerLabel'], 'Prompt Presets');

  const toolbarIdx = panelSrc.indexOf('data-testid="wf-prompt-toolbar"');
  const slotRowIdx = panelSrc.indexOf('data-testid="wf-prompt-slot-row"');
  assert.ok(toolbarIdx !== -1 && slotRowIdx !== -1 && toolbarIdx < slotRowIdx, 'wf-prompt-toolbar must precede wf-prompt-slot-row');
});
