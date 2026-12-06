import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const { JSDOM } = createRequire(new URL('../../../../../../omnimux/package.json', import.meta.url))('jsdom');
const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'https://example.test' });
const domGlobals = new Map([
  ['window', dom.window],
  ['document', dom.window.document],
  ['Node', dom.window.Node],
  ['HTMLElement', dom.window.HTMLElement],
  ['Element', dom.window.Element],
  ['MouseEvent', dom.window.MouseEvent],
  ['KeyboardEvent', dom.window.KeyboardEvent],
]);
for (const [key, val] of domGlobals) {
  Object.defineProperty(globalThis, key, { value: val, writable: true, configurable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.Range.prototype.getBoundingClientRect = () => ({ left: 100, top: 200, bottom: 218, width: 1, height: 18 });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../../../../..');

const stubMap = new Map([
  ['useUpstreamMedia', 'export const useUpstreamMedia = () => globalThis.__tplUpstreams ?? []; export const toUpstreamSnapshots = (items) => items;'],
  ['useModelParameterSchema', 'export const getCachedCatalog = () => null; export const useModelParameterSchema = (kind, id, catalog) => ({ schema: {}, modelItem: catalog?.models?.find((m) => m.id === id), aspectRatioOptions: [], defaultAspectRatio: "16:9", isAspectRatioValid: () => true, defaultDuration: 5, isDurationValid: () => true });'],
  ['canvasStore', 'const state = () => ({ nodes: globalThis.__tplNodes ?? [], edges: globalThis.__tplEdges ?? [], catalogRuntime: globalThis.__tplCatalog, future: [], applyCanvasInputMutation: () => ({ status: "allowed" }) }); export const useCanvasStore = Object.assign((selector) => selector(state()), { getState: state, subscribe: () => () => {} });'],
  ['generationPreferencesStore', 'export const rememberGenerationModel = async () => {};'],
  ['i18n', `import zh from ${JSON.stringify(resolve(root, 'src/canvas/i18n/dict.zh.ts'))}; export const useT = () => (key) => new Map(Object.entries(zh)).get(key) ?? key;`],
  ['ui', 'export const CustomSelect = () => null; export const CustomSlider = () => null; export const toast = { error: () => {} };'],
]);

const bundle = await build({
  absWorkingDir: root,
  entryPoints: [resolve(here, 'index.tsx')],
  bundle: true,
  write: false,
  jsx: 'automatic',
  platform: 'node',
  format: 'cjs',
  external: ['react', 'react-dom', 'react-dom/client'],
  logLevel: 'silent',
  plugins: [
    {
      name: 'tpl-ui-stubs',
      setup(b) {
        b.onResolve({ filter: /(?:useUpstreamMedia|useModelParameterSchema|\/canvasStore|generationPreferencesStore|\/i18n|\/ui)$/ }, (args) => {
          const name = args.path.split('/').pop() ?? '';
          return stubMap.has(name) ? { path: name, namespace: 'tpl-ui-stubs' } : undefined;
        });
        b.onLoad({ filter: /.*/, namespace: 'tpl-ui-stubs' }, (args) => ({
          contents: stubMap.get(args.path) ?? '',
          loader: 'tsx',
          resolveDir: root,
        }));
      },
    },
  ],
});

const loadedMod = { exports: {} };
new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(
  createRequire(import.meta.url),
  loadedMod,
  loadedMod.exports,
);
const ConfigPanel = loadedMod.exports.default;

const catalog = {
  source: 'omnimux',
  defaults: { video: 'vid-multi' },
  video: [{ id: 'vid-multi', label: 'vid-multi', family: 'seedance', operations: [] }],
  models: [
    {
      id: 'vid-multi',
      label: 'vid-multi',
      family: 'seedance',
      listed: true,
      operations: [
        {
          id: 'video_multi_ref',
          label: '多参考生视频',
          listed: true,
          output: { type: 'video' },
          inputs: [
            {
              slot: 'prompt',
              type: 'text',
              role: 'prompt',
              source: 'node_field',
              valueSources: ['local_field', 'upstream_output'],
              composition: { kind: 'content_with_instruction', localRole: 'instruction' },
              min: 1,
              max: 1,
            },
            { slot: 'reference_images', type: 'image', role: 'reference', source: 'upstream_edge', min: 0, max: 4 },
            { slot: 'reference_videos', type: 'video', role: 'reference', source: 'upstream_edge', min: 0, max: 2 },
          ],
          execution: { status: 'live' },
        },
      ],
    },
  ],
};

let reactRoot;
after(async () => {
  if (reactRoot) await act(() => reactRoot.unmount());
  dom.window.close();
});

async function renderPanel({ prompt, images = [], videos = [] }) {
  const mediaNodes = [
    ...images.map((item) => ({
      id: item.id,
      type: 'material',
      position: { x: 0, y: 0 },
      data: { label: item.label, materialType: 'image', nodeKind: 'import', status: 'ready', mediaUrl: item.url },
    })),
    ...videos.map((item) => ({
      id: item.id,
      type: 'material',
      position: { x: 0, y: 120 },
      data: { label: item.label, materialType: 'video', nodeKind: 'import', status: 'ready', mediaUrl: item.url },
    })),
  ];
  const edges = mediaNodes.map((n, idx) => ({
    id: `edge_${idx}_${n.id}`,
    source: n.id,
    target: 'target',
  }));
  const targetData = {
    materialType: 'video',
    nodeKind: 'generate',
    selectedTool: 'video-generation',
    prompt,
    params: { model: 'vid-multi', operation: 'video_multi_ref' },
  };
  globalThis.__tplCatalog = catalog;
  globalThis.__tplNodes = [...mediaNodes, { id: 'target', type: 'material', position: { x: 400, y: 0 }, data: targetData }];
  globalThis.__tplEdges = edges;
  globalThis.__tplUpstreams = mediaNodes.map((n, idx) => ({
    edgeId: `edge_${idx}_${n.id}`,
    nodeId: n.id,
    label: n.data.label,
    materialType: n.data.materialType,
    availability: 'ready',
    url: n.data.mediaUrl,
  }));

  if (!reactRoot) {
    reactRoot = createRoot(document.querySelector('main'));
  }
  await act(async () => {
    reactRoot.render(
      React.createElement(ConfigPanel, {
        nodeId: 'target',
        nodeData: targetData,
        catalog,
        onUpdateNodeData: () => {},
        onGenerate: () => {},
        execBusy: false,
      }),
    );
  });
}

test('Issue #710 UI: renders zero strip for plain prompt, shows live bindings for valid slotted refs, blocks & jumps on 【】, warns non-blocking on order', async () => {
  const imgA = { id: 'img1', label: '主图人物.png', url: 'https://example.test/a.png' };
  const imgB = { id: 'img2', label: '商品白底.jpg', url: 'https://example.test/b.jpg' };
  const vidA = { id: 'vid1', label: '运镜参考.mp4', url: 'https://example.test/v.mp4' };

  // 1. Plain prompt -> no template strip and Generate enabled
  await renderPanel({ prompt: '暖光照亮主体缓缓推近。', images: [imgA] });
  assert.equal(document.querySelector('[data-testid="wf-prompt-template-strip"]'), null);
  assert.equal(document.querySelector('[data-submission-state]').getAttribute('aria-disabled'), 'false');

  // 2. Valid slotted prompt -> bound chips with target filenames & Generate enabled
  await renderPanel({ prompt: '让 @图片1 手持 @图片2 跟随 @视频1 运动。', images: [imgA, imgB], videos: [vidA] });
  assert.ok(document.querySelector('[data-testid="wf-prompt-template-strip"]'));
  assert.equal(document.querySelector('[data-testid="wf-prompt-template-errors"]'), null);
  assert.equal(document.querySelector('[data-testid="wf-prompt-template-warnings"]'), null);
  const okChips = [...document.querySelectorAll('[data-testid="wf-prompt-template-chip"][data-template-status="ok"]')];
  assert.equal(okChips.length, 3);
  assert.match(okChips[0].textContent ?? '', /@图片1.*主图人物\.png/);
  assert.match(okChips[2].textContent ?? '', /@视频1.*运镜参考\.mp4/);
  assert.equal(document.querySelector('[data-submission-state]').getAttribute('aria-disabled'), 'false');

  // 3. Unfilled 【运镜动作】 & missing @视频1 -> error banner + disabled Generate + clicking 【运镜动作】 selects range
  await renderPanel({ prompt: '主角 @图片1 完成【运镜动作】，参考 @视频1。', images: [imgA], videos: [] });
  assert.ok(document.querySelector('[data-testid="wf-prompt-template-errors"]'));
  const phBtn = document.querySelector('[data-testid="wf-prompt-placeholder-chip"]');
  assert.ok(phBtn);
  assert.equal(document.querySelector('[data-submission-state]').getAttribute('aria-disabled'), 'true');
  assert.match(document.querySelector('[data-submission-state]').getAttribute('title') ?? '', /【运镜动作】/);

  await act(async () => {
    phBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  });
  const selected = window.getSelection()?.toString();
  assert.equal(selected, '【运镜动作】');

  // 4. Clicking placeholder chip after an atomic @ref[...] token pill still selects exact 【...】 text
  await renderPanel({ prompt: '看 @ref[img1:0:主图人物.png] 完成【特写镜头】', images: [imgA] });
  const mixedPhBtn = document.querySelector('[data-testid="wf-prompt-placeholder-chip"]');
  assert.ok(mixedPhBtn);
  await act(async () => {
    mixedPhBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  });
  assert.equal(window.getSelection()?.toString(), '【特写镜头】');

  // 5. Repeated @图片1 renders only one deduplicated chip
  await renderPanel({ prompt: '@图片1 开场，结尾再出现 @图片1。', images: [imgA] });
  const dedupedOkChips = [...document.querySelectorAll('[data-testid="wf-prompt-template-chip"][data-template-status="ok"]')];
  assert.equal(dedupedOkChips.length, 1);

  // 6. Out-of-order (@图片2 before @图片1) shows non-blocking warning while keeping Generate enabled
  await renderPanel({ prompt: '先看 @图片2，再看 @图片1。', images: [imgA, imgB] });
  const warnBanner = document.querySelector('[data-testid="wf-prompt-template-warnings"]');
  assert.ok(warnBanner);
  assert.match(warnBanner.textContent ?? '', /@图片2 → @图片1/);
  assert.equal(document.querySelector('[data-testid="wf-prompt-template-errors"]'), null);
  assert.equal(document.querySelector('[data-submission-state]').getAttribute('aria-disabled'), 'false');

  // 7. CSS defines semantic [data-template-state="error"|"warning"] rules in components.css
  const css = readFileSync(resolve(root, 'src/canvas/theme/components.css'), 'utf8');
  assert.match(css, /\.wf-prompt-editor-container\[data-template-state="error"\]/);
  assert.match(css, /\.wf-prompt-editor-container\[data-template-state="warning"\]/);
});
