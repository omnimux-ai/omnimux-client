/**
 * Comprehensive unit + execution pipeline + JSDOM UI behavioral tests for Canvas Style Library:
 * - styleContext normalization, metadata stripping, prompt composition
 * - End-to-end execution prompt concatenation across snapshot & legacy paths (no double concatenation)
 * - styleLibraryClient cloud + local omnimux-assets API mapping
 * - styleRecentStore LRU persistence
 * - StyleLibraryModal JSDOM interaction & static hygiene checks
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_ROOT = join(here, '..');
const pluginRequire = createRequire(join(WORKFLOW_ROOT, 'package.json'));
const { JSDOM } = pluginRequire('jsdom');
const esbuild = pluginRequire('esbuild');

import zhDict from '../src/canvas/i18n/dict.zh.ts';
import enDict from '../src/canvas/i18n/dict.en.ts';
import {
  composeLocalPromptWithStyles,
  extractCloudSourceIdFromAsset,
  formatStylePromptContext,
  normalizeNodeStyleRefs,
  stripCloudMetadataLines,
} from '../src/shared/graph/styleContext.ts';
import { resolveGenerationPrompt } from '../src/shared/graph/generationPrompt.ts';
import { prepareExecutionSlotGraph } from '../src/shared/graph/feedSlot/prepareExecutionSlotGraph.ts';
import { collectMaterialSlotInputs } from '../src/workflow/execution/materialSlotInputs.ts';
import { createMaterialGatewayExecutor } from '../src/workflow/execution/materialGatewayExecutor.ts';
import { readBundledSnapshot } from '../../omnimux/src/catalog/cloud/bundled.js';
import { buildModelCatalog } from '../../omnimux/src/catalog/list.js';
import { createStyleLibraryClient } from '../src/canvas/bridge/styleLibraryClient.ts';
import { readRecentStyles, recordRecentStyle, removeRecentStyle } from '../src/canvas/editor/utils/styleRecentStore.ts';

function sampleStyleRef(overrides = {}) {
  return {
    id: 'style-anime-2d-0248b1b3dc0c',
    source: 'cloud',
    name: '日系平涂插画风格',
    promptText: '日系赛璐珞，日系平涂插画风格， 2D',
    coverUrl: '/omnimux/assets/cloud/media?id=style-anime-2d-0248b1b3dc0c&which=cover',
    subCategory: 'anime-2d',
    subCategoryLabel: '2D 动漫',
    pack: '小说推文',
    tags: ['小说推文', '2D'],
    ...overrides,
  };
}

function makeGatewaySpy() {
  const submits = [];
  return {
    submits,
    gateway: {
      async capabilities() {
        return buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });
      },
      async submit(request) {
        submits.push(structuredClone(request));
        return { taskId: `task-${submits.length}`, status: 'completed' };
      },
      async awaitTask() {
        return {
          status: 'completed',
          simulated: true,
          url: 'file:///tmp/fake.png',
        };
      },
    },
  };
}

test('styleContext: normalizes, strips internal cloud metadata lines, and composes prompt cleanly', () => {
  assert.equal(
    stripCloudMetadataLines('高饱和胶片质感\n云端分类：胶片摄影 / 电影\n云端来源：style-123\n'),
    '高饱和胶片质感',
  );
  assert.equal(
    extractCloudSourceIdFromAsset({ source: 'cloud:style-abc', description: '' }),
    'style-abc',
  );
  assert.equal(
    extractCloudSourceIdFromAsset({ description: 'desc\n云端来源：style-xyz' }),
    'style-xyz',
  );

  const normalized = normalizeNodeStyleRefs([
    sampleStyleRef(),
    sampleStyleRef({ promptText: 'dup ignored' }),
    { id: '', name: 'missing id' },
    { id: 'local-1', source: 'local', name: '水墨晕染', promptText: '水墨\n云端来源：old-id' },
  ]);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[1].promptText, '水墨');

  assert.equal(
    formatStylePromptContext([sampleStyleRef()]),
    '日系赛璐珞，日系平涂插画风格， 2D',
  );
  assert.equal(
    composeLocalPromptWithStyles('雨夜霓虹街头的黑猫', [sampleStyleRef()]),
    '雨夜霓虹街头的黑猫\n\n日系赛璐珞，日系平涂插画风格， 2D',
  );
  assert.equal(
    composeLocalPromptWithStyles('', [sampleStyleRef()]),
    '日系赛璐珞，日系平涂插画风格， 2D',
  );
});

test('resolveGenerationPrompt & prepareExecutionSlotGraph + materialSlotInputs concatenate style prompt ONCE without duplication', () => {
  const catalog = buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });
  const imageModel = catalog.models.find((m) => m.output?.type === 'image' || m.operations?.some((op) => op.output?.type === 'image'));
  assert.ok(imageModel, 'bundled catalog must provide an image generation model');
  const styleRef = sampleStyleRef();

  // Style + user prompt on standalone image node
  const nodeWithUserPrompt = {
    id: 'img-1',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'generate',
      selectedTool: 'text-to-image',
      prompt: '雨夜霓虹街头的黑猫',
      styleRefs: [styleRef],
      params: { model: imageModel.id },
    },
  };
  const prepared = prepareExecutionSlotGraph([nodeWithUserPrompt], [], catalog);
  const snapshot = prepared.runSnapshots.get('img-1');
  assert.ok(snapshot, 'RunSnapshot generated when style + prompt attached');
  assert.equal(snapshot.localText, '雨夜霓虹街头的黑猫\n\n日系赛璐珞，日系平涂插画风格， 2D');

  const collectedSnapshot = collectMaterialSlotInputs(
    prepared.nodes[0].data,
    {
      workspaceId: 'ws-test',
      mediaDir: '/tmp',
      upstreamOutputs: new Map(),
      upstreamBindings: [],
      runSnapshot: snapshot,
    },
    catalog,
  );
  assert.equal(collectedSnapshot.prompt, '雨夜霓虹街头的黑猫\n\n日系赛璐珞，日系平涂插画风格， 2D');
  const occurrences = collectedSnapshot.prompt.split(styleRef.promptText).length - 1;
  assert.equal(occurrences, 1, 'style prompt must appear exactly once on snapshot path');

  // Legacy path (without snapshot) must also concatenate style prompt exactly once
  const collectedLegacy = collectMaterialSlotInputs(
    structuredClone(nodeWithUserPrompt.data),
    {
      workspaceId: 'ws-legacy',
      mediaDir: '/tmp',
      upstreamOutputs: new Map(),
    },
    catalog,
  );
  assert.equal(collectedLegacy.prompt, '雨夜霓虹街头的黑猫\n\n日系赛璐珞，日系平涂插画风格， 2D');
  assert.equal(collectedLegacy.prompt.split(styleRef.promptText).length - 1, 1);

  // Style-only (empty user prompt box) must still satisfy prompt readiness & submit style prompt
  const styleOnlyNode = {
    id: 'img-style-only',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'generate',
      selectedTool: 'text-to-image',
      prompt: '',
      styleRefs: [styleRef],
      params: { model: imageModel.id },
    },
  };
  const preparedStyleOnly = prepareExecutionSlotGraph([styleOnlyNode], [], catalog);
  const styleOnlySnap = preparedStyleOnly.runSnapshots.get('img-style-only');
  assert.equal(styleOnlySnap.blockingInput, undefined, 'style-only node satisfies prompt readiness');
  assert.equal(styleOnlySnap.localText, styleRef.promptText);

  // Upstream text + user prompt + style compose cleanly
  const withUpstream = resolveGenerationPrompt(
    { prompt: '主体站在雨中', materialType: 'image', styleRefs: [styleRef] },
    ['深夜霓虹街道背景'],
  );
  assert.equal(
    withUpstream,
    '来源 1：\n深夜霓虹街道背景\n\n补充要求：\n主体站在雨中\n\n日系赛璐珞，日系平涂插画风格， 2D',
  );

  // Audio and audio-transcription (ASR) nodes must ignore styleRefs
  const audioPrompt = resolveGenerationPrompt({
    prompt: '旁白脚本正文',
    materialType: 'audio',
    styleRefs: [styleRef],
  });
  assert.equal(audioPrompt, '旁白脚本正文');
  const asrPrompt = resolveGenerationPrompt({
    prompt: '听写校正要求',
    materialType: 'text',
    selectedTool: 'audio-transcription',
    styleRefs: [styleRef],
  });
  assert.equal(asrPrompt, '听写校正要求');
});

test('createMaterialGatewayExecutor submits concatenated prompt & @ref mentions cleanly', async () => {
  const catalog = buildModelCatalog({ snapshot: structuredClone(readBundledSnapshot().snapshot), env: {} });
  const imageModel = catalog.models.find((m) => m.operations?.some((op) => op.output?.type === 'image' && op.inputs?.some((i) => i.type === 'image')));
  assert.ok(imageModel);
  const opWithRef = imageModel.operations.find((op) => op.output?.type === 'image' && op.inputs?.some((i) => i.type === 'image'));
  const styleRef = sampleStyleRef();
  const { submits, gateway } = makeGatewaySpy();
  const executor = createMaterialGatewayExecutor({ gateway });

  // Build snapshot with upstream image + @ref + user prompt + style
  const upstreamImg = {
    id: 'src-img',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'import',
      selectedTool: 'image-import',
      label: '参考图.png',
      status: 'ready',
      mediaUrl: 'https://assets.example.test/ref.png',
      mimeType: 'image/png',
      sizeBytes: 123,
      mediaAssets: [{ type: 'image', url: 'https://assets.example.test/ref.png', mimeType: 'image/png', sizeBytes: 123 }],
      params: {},
    },
  };
  const target = {
    id: 'gen-img',
    type: 'material',
    data: {
      materialType: 'image',
      nodeKind: 'generate',
      selectedTool: 'text-to-image',
      inputBindingVersion: 1,
      prompt: '@ref[src-img:0:参考图.png] 把她画在雪景中',
      styleRefs: [styleRef],
      params: { model: imageModel.id, operation: opWithRef.id },
    },
  };
  const edges = [{ id: 'e-1', source: 'src-img', target: 'gen-img' }];
  const prepared = prepareExecutionSlotGraph([upstreamImg, target], edges, catalog);
  const preparedTarget = prepared.nodes.find((n) => n.id === 'gen-img');
  const snapshot = prepared.runSnapshots.get('gen-img');
  assert.ok(snapshot, 'prepared snapshot exists');

  try {
    await executor.execute(preparedTarget, {
      gateway,
      catalog,
      mediaDir: '/tmp',
      upstreamOutputs: new Map([['src-img', { mediaAssets: upstreamImg.data.mediaAssets }]]),
      upstreamBindings: [{
        edgeId: 'e-1',
        sourceNodeId: 'src-img',
        role: opWithRef.inputs.find((i) => i.type === 'image').role,
        targetSlot: opWithRef.inputs.find((i) => i.type === 'image').slot,
        output: { mediaAssets: upstreamImg.data.mediaAssets },
      }],
      runSnapshot: snapshot,
    });
  } catch {
    // validateGeneratedResult may fail reading /tmp/fake.png; submit spy already captured request
  }

  assert.equal(submits.length, 1, 'gateway.submit called once');
  assert.ok(submits[0].prompt.includes('雪景中'), 'submitted prompt contains user text');
  assert.ok(submits[0].prompt.includes(styleRef.promptText), 'submitted prompt contains style prompt');
  assert.equal(submits[0].prompt.split(styleRef.promptText).length - 1, 1, 'style prompt never duplicated in final submit');
});

test('styleLibraryClient maps cloud manifest/pages/search/save & local style assets without inventing fields', async () => {
  const requests = [];
  const client = createStyleLibraryClient({
    async fetch(url, init) {
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body });
      if (url === '/omnimux/assets/cloud/manifest.json') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              version: 1,
              categories: [
                {
                  id: 'style',
                  zh: '风格',
                  en: 'Styles',
                  total: 2,
                  pages: 1,
                  sub_categories: [
                    { id: 'anime-2d', zh: '2D 动漫', en: '2D Anime', total: 2, pages: 1 },
                  ],
                },
              ],
            };
          },
        };
      }
      if (url === '/omnimux/assets/cloud/style/page-0000.json?version=1') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              total: 2,
              total_pages: 1,
              has_more: false,
              items: [
                {
                  id: 's-with-cover',
                  category: 'style',
                  sub_category: 'anime-2d',
                  sub_categories: ['anime-2d'],
                  name: '赛博朋克',
                  description: 'desc',
                  cover_url: 'https://assets.example.test/cover.webp',
                  thumb_url: 'https://assets.example.test/thumb.webp',
                  revision: 'r1',
                  default_variant: 'front',
                  usages: ['preview', 'save'],
                  tags: ['2D'],
                  meta: { prompt_text: 'Cyberpunk 2D anime lighting', pack: '小说推文' },
                },
                {
                  id: 's-no-cover',
                  category: 'style',
                  sub_category: 'anime-2d',
                  sub_categories: ['anime-2d'],
                  name: '极简线条画',
                  description: 'minimalist line art',
                  cover_url: '',
                  tags: [],
                  meta: { prompt_text: 'minimalist continuous contour', pack: '生图预设' },
                },
              ],
            };
          },
        };
      }
      if (url === '/omnimux/assets/cloud/style-prompt?id=s-with-cover&revision=r1&variant=front') {
        return { ok: true, status: 200, async json() { return { promptText: 'Cyberpunk 2D anime lighting' }; } };
      }
      if (url === '/omnimux/assets/cloud/save') {
        return {
          ok: true,
          status: 200,
          async json() {
            return { asset: { id: 'ast_local_1' } };
          },
        };
      }
      if (url.startsWith('/omnimux/assets/library?type=style')) {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              assets: [{
                id: 'ast_local_1',
                name: '赛博朋克',
                type: 'style',
                description: 'Cyberpunk 2D anime lighting\n云端分类：风格库 / 2D 动漫\n云端来源：s-with-cover',
                source: 'cloud:s-with-cover',
                tags: ['2D'],
                cover_file_id: 'f1',
                files: [{ id: 'f1', mime: 'image/webp', original_name: 'cover.webp' }],
              }],
            };
          },
        };
      }
      return { ok: false, status: 404, async json() { return { error: 'not-found' }; } };
    },
  });

  const cats = await client.getStyleCategories();
  assert.equal(cats.ok, true);
  assert.equal(cats.categories[0].label, '2D 动漫');
  assert.equal(cats.version, '1');

  const page0 = await client.listOfficialStyles({
    version: cats.version,
    categoryLabels: new Map([['anime-2d', '2D 动漫']]),
  });
  assert.equal(page0.ok, true);
  assert.equal(page0.items.length, 2);
  assert.equal(page0.items[0].coverUrl, '/omnimux/assets/cloud/media?id=s-with-cover&which=cover&revision=r1');
  assert.equal(page0.items[1].coverUrl, '');

  assert.equal(await client.readOfficialStylePrompt(page0.items[0]), 'Cyberpunk 2D anime lighting');
  assert.equal(await client.readOfficialStylePrompt({ ...page0.items[0], promptText: 'Changed prompt' }), null);

  const saved = await client.saveCloudStyleToLocal(page0.items[0]);
  assert.equal(saved.ok, true);
  assert.equal(saved.assetId, 'ast_local_1');
  assert.deepEqual(JSON.parse(requests.find(({ method }) => method === 'POST').body), {
    id: 's-with-cover', revision: 'r1', variant: 'front',
  });

  const localList = await client.listMyStyles();
  assert.equal(localList.ok, true);
  assert.equal(localList.items[0].promptText, 'Cyberpunk 2D anime lighting');
  assert.equal(localList.items[0].cloudSourceId, 's-with-cover');
  assert.equal(localList.items[0].coverUrl, '/omnimux/assets/library/preview?id=ast_local_1&file=f1');
});

test('styleRecentStore: deduplicates LRU entries and supports removal', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  recordRecentStyle(sampleStyleRef({ id: 'a', name: '风格A', promptText: 'pA' }), storage);
  recordRecentStyle(sampleStyleRef({ id: 'b', name: '风格B', promptText: 'pB' }), storage);
  recordRecentStyle(sampleStyleRef({ id: 'a', name: '风格A', promptText: 'pA' }), storage);
  assert.deepEqual(readRecentStyles(storage).map((s) => s.id), ['a', 'b']);
  removeRecentStyle('a', storage);
  assert.deepEqual(readRecentStyles(storage).map((s) => s.id), ['b']);
});

test('StyleLibraryModal JSDOM: tabs, filters, star save, detail preview ESC LIFO, and direct selection', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true, writable: true });
  for (const name of ['HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'FocusEvent']) {
    if (window[name]) globalThis[name] = window[name];
  }

  const stubPlugin = {
    name: 'style-modal-test-stubs',
    setup(build) {
      build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
      build.onLoad({ filter: /./, namespace: 'stub' }, () => ({
        contents: `
          const React = require('react');
          const icon = (n) => (p) => React.createElement('span', { 'data-icon': n, ...p });
          module.exports = {
            AlertCircle: icon('AlertCircle'),
            AlertTriangle: icon('AlertTriangle'),
            CheckCircle2: icon('CheckCircle2'),
            ChevronDown: icon('ChevronDown'),
            Info: icon('Info'),
            Maximize2: icon('Maximize2'),
            RefreshCw: icon('RefreshCw'),
            Search: icon('Search'),
            Wand2: icon('Wand2'),
            X: icon('X'),
          };
        `,
        loader: 'js',
      }));
    },
  };

  const built = await esbuild.build({
    entryPoints: [join(WORKFLOW_ROOT, 'src/canvas/editor/components/StyleLibraryModal/StyleLibraryModal.tsx')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    plugins: [stubPlugin],
  });
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', built.outputFiles[0].text)(pluginRequire, mod, mod.exports);
  const StyleLibraryModal = mod.exports.default;

  const React = pluginRequire('react');
  const { createRoot } = pluginRequire('react-dom/client');
  const { act } = React;

  let savedCloudIds = new Set();
  const saveCalls = [];
  const pages = [];
  let catalogVersion = 'first';
  let revokedPrompt = false;
  const fakeClient = {
    async getStyleCategories() {
      return {
        ok: true,
        version: catalogVersion,
        total: 2,
        totalPages: 1,
        categories: [
          { id: 'anime-2d', label: '2D 动漫', labelEn: '2D Anime', count: 1, pages: 1 },
          { id: 'photography', label: '胶片摄影', labelEn: 'Photography', count: 1, pages: 1 },
        ],
      };
    },
    async listOfficialStyles({ subCategory, version, page }) {
      pages.push([version, page]);
      if (version !== catalogVersion) return { ok: false, versionConflict: true };
      const all = [
        {
          id: 'cloud-1',
          source: 'cloud',
          name: version === 'first' ? '日系平涂' : '日系平涂 更新',
          promptText: 'Anime flat color prompt',
          description: '',
          coverUrl: '/omnimux/assets/cloud/media?id=cloud-1&which=cover',
          subCategory: 'anime-2d',
          subCategoryLabel: '2D 动漫',
          subCategories: ['anime-2d'],
          pack: '小说推文',
          tags: ['2D'],
          cloudSourceId: 'cloud-1',
          textFileId: null,
        },
        {
          id: 'cloud-2',
          source: 'cloud',
          name: '柯达胶片',
          promptText: 'Kodak Vision3 2383 look',
          description: '',
          coverUrl: '',
          subCategory: 'photography',
          subCategoryLabel: '胶片摄影',
          subCategories: ['photography'],
          pack: '生图预设',
          tags: ['胶片'],
          cloudSourceId: 'cloud-2',
          revision: 'r2',
          variant: 'sample',
          textFileId: null,
        },
      ];
      const items = subCategory ? all.filter((i) => i.subCategory === subCategory) : all;
      return { ok: true, items, hasMore: version === 'first', total: items.length, page };
    },
    async searchOfficialStyles({ q }) {
      const items = q.includes('柯达')
        ? [{
            id: 'cloud-2',
            source: 'cloud',
            name: '柯达胶片',
            promptText: 'Kodak Vision3 2383 look',
            description: '',
            coverUrl: '',
            subCategory: 'photography',
            subCategoryLabel: '胶片摄影',
            subCategories: ['photography'],
            pack: '生图预设',
            tags: ['胶片'],
            cloudSourceId: 'cloud-2',
            textFileId: null,
          }]
        : [];
      return { ok: true, items, hasMore: false, total: items.length, page: 0 };
    },
    async listMyStyles() {
      const items = [...savedCloudIds].map((id) => ({
        id: `ast_${id}`,
        source: 'local',
        name: id === 'cloud-1' ? '日系平涂' : id,
        promptText: 'Anime flat color prompt',
        description: 'Anime flat color prompt',
        coverUrl: '',
        subCategory: '',
        subCategoryLabel: '',
        subCategories: [],
        pack: '',
        tags: [],
        cloudSourceId: id,
        textFileId: null,
      }));
      return { ok: true, items, hasMore: false, total: items.length, page: 0 };
    },
    async saveCloudStyleToLocal({ id, revision, variant }) {
      saveCalls.push([id, revision, variant]);
      savedCloudIds.add(id);
      return { ok: true, assetId: `ast_${id}` };
    },
    async readOfficialStylePrompt(item) { return revokedPrompt ? null : item.promptText; },
    async readLocalStyleText() { return ''; },
  };

  const selected = [];
  let closed = 0;
  const root = createRoot(window.document.getElementById('root'));

  try {
    await act(async () => {
      root.render(React.createElement(StyleLibraryModal, {
        open: true,
        activeStyleIds: [],
        onSelect: (style) => selected.push(style),
        onClose: () => { closed += 1; },
        client: fakeClient,
      }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    const modal = window.document.querySelector('[data-testid="wf-style-modal"]');
    assert.ok(modal, 'StyleLibraryModal mounted in CustomModal portal');
    assert.equal(modal.querySelectorAll('[data-testid="wf-style-card"]').length, 2);

    catalogVersion = 'second';
    await act(async () => modal.querySelector('[data-testid="wf-style-load-more"]').click());
    assert.deepEqual(pages.slice(0, 3), [['first', 0], ['first', 1], ['second', 0]]);
    assert.equal(modal.querySelectorAll('[data-testid="wf-style-card"]').length, 2);
    assert.match(modal.textContent, /日系平涂 更新/);

    // Filter category -> 1 card
    await act(async () => {
      modal.querySelector('[data-style-cat="photography"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.equal(modal.querySelectorAll('[data-testid="wf-style-card"]').length, 1);
    assert.ok(modal.querySelector('[data-testid="wf-style-fallback-cover"]'), 'no-cover style renders fallback');

    // Star save -> saves cloud style to My Styles
    await act(async () => {
      modal.querySelector('[data-testid="wf-style-save-btn"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.deepEqual(saveCalls, [['cloud-2', 'r2', 'sample']]);

    // Expand detail preview -> Escape closes detail preview ONLY without closing modal
    await act(async () => {
      modal.querySelector('[data-testid="wf-style-expand-btn"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.ok(modal.querySelector('[data-testid="wf-style-detail-preview"]'), 'Detail preview opens');
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(modal.querySelector('[data-testid="wf-style-detail-preview"]'), null, 'Escape closes detail preview');
    assert.equal(closed, 0, 'Modal itself remains open after closing detail preview');

    // A revoked prompt cannot be newly applied.
    revokedPrompt = true;
    await act(async () => {
      modal.querySelector('[data-testid="wf-style-card"]').click();
    });
    assert.equal(selected.length, 0);
    assert.equal(modal.querySelector('[role="alert"]'), null, 'apply error must not render inline inside modal');
    assert.ok(window.document.querySelector('.wf-canvas-notice[role="alert"]'), 'apply error must appear in top floating pill');
    revokedPrompt = false;

    // Click card -> selects style & records recent
    await act(async () => {
      modal.querySelector('[data-testid="wf-style-card"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    assert.equal(selected.length, 1);
    assert.equal(selected[0].id, 'cloud-2');
    assert.equal(selected[0].revision, 'r2');
    assert.equal(selected[0].variant, 'sample');
    assert.equal(selected[0].promptText, 'Kodak Vision3 2383 look');
  } finally {
    const dismissBtn = window.document.querySelector('.wf-canvas-notice__dismiss');
    if (dismissBtn) {
      await act(async () => {
        dismissBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      });
    }
    await act(async () => { root.unmount(); });
  }
});

test('Static guardrails: ConfigPanel free of CustomModal/toast.info, zero button[class*="add"], neutral CSS & i18n parity', () => {
  const panelSrc = readFileSync(join(WORKFLOW_ROOT, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
  const modalSrc = readFileSync(join(WORKFLOW_ROOT, 'src/canvas/editor/components/StyleLibraryModal/StyleLibraryModal.tsx'), 'utf8');
  const previewSrc = readFileSync(join(WORKFLOW_ROOT, 'src/canvas/editor/components/MaterialNode/ConfigPanel/SlotWells/StyleSlotHoverPreview.tsx'), 'utf8');
  const cssSrc = readFileSync(join(WORKFLOW_ROOT, 'src/canvas/theme/components.css'), 'utf8');

  assert.doesNotMatch(panelSrc, /CustomModal/);
  assert.doesNotMatch(panelSrc, /toast\.info/);
  assert.doesNotMatch(modalSrc, /from ['"].*\/ui['"]/);

  for (const src of [panelSrc, modalSrc, previewSrc]) {
    const classes = [...src.matchAll(/<button[\s\S]*?className\s*=\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
    for (const cls of classes) {
      assert.equal(cls.toLowerCase().includes('add'), false, `Button class "${cls}" must never contain "add"`);
    }
  }

  const styleCss = cssSrc.slice(cssSrc.indexOf('/* ==================== StyleLibraryModal（风格库） ==================== */'));
  assert.ok(styleCss.length > 500);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(styleCss), false, 'styleCss must use semantic tokens only');
  assert.equal(styleCss.includes('backdrop-filter'), false, 'styleCss must never use backdrop-filter');
  assert.equal(styleCss.includes('--dsw-alias-brand-primary'), false, 'styleCss must avoid brand accent token');

  const styleKeys = Object.keys(zhDict).filter((k) => k.startsWith('styleLib.'));
  assert.ok(styleKeys.length >= 25);
  for (const key of styleKeys) {
    assert.equal(typeof zhDict[key], 'string', `zh missing ${key}`);
    assert.equal(typeof enDict[key], 'string', `en missing ${key}`);
    assert.equal(zhDict[key].includes('·'), false, `zh.${key} must not contain middle dot`);
    assert.equal(enDict[key].includes('·'), false, `en.${key} must not contain middle dot`);
  }
});
