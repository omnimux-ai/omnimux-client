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
  ['ui', 'export const CustomSelect = () => null; export const CustomSlider = () => null; export const toast = { error: () => {}, warning: () => {}, info: () => {}, success: () => {} };'],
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
            { slot: 'reference_audios', type: 'audio', role: 'reference', source: 'upstream_edge', min: 0, max: 2 },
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

async function renderPanel({ prompt, images = [], videos = [], audios = [], onUpdateNodeData = () => {} }) {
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
    ...audios.map((item) => ({
      id: item.id,
      type: 'material',
      position: { x: 0, y: 240 },
      data: { label: item.label, materialType: 'audio', nodeKind: 'import', status: 'ready', mediaUrl: item.url },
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
        onUpdateNodeData,
        onGenerate: () => {},
        execBusy: false,
      }),
    );
  });
}

test('Issue #1192 UI: auto-adapts @Image1/@Video1/@音频1 into thumbnail tokens with zero noisy strip, keeps unmatched @Image2 verbatim, and syncs live on connect/disconnect/swap', async () => {
  const imgA = { id: 'img1', label: '氛围场景图.png', url: 'https://example.test/scene.png' };
  const imgB = { id: 'img2', label: '角色三视图.png', url: 'https://example.test/char.png' };
  const vidA = { id: 'vid1', label: '运镜参考.mp4', url: 'https://example.test/cam.mp4' };
  const audA = { id: 'aud1', label: '对白.wav', url: 'https://example.test/voice.wav' };

  const userPrompt = [
    '请以 @Image1（确认好的氛围场景图）为基础，用 @Image2（我的原创角色三视图）替换人物的面部五官与脸型。',
    '- @Image1 决定：9:16 构图、身体姿势、视线方向、发型、服装、背景和环境受光。',
    '- @Image2 决定：新角色的面部骨相与五官身份。',
    '保持自然头颈衔接与统一色温，绝不把 @Image2 的纯白背景、A-pose 站姿或另一套衣服带进画面。',
  ].join('\n');

  // 1. Pasting user's exact prompt with 1 connected image: @Image1 -> thumb pill 图片 1, @Image2 stays plain text, zero strips/banners/blocking
  let latestPrompt = '';
  await renderPanel({ prompt: '', images: [imgA], onUpdateNodeData: (u) => { latestPrompt = u.prompt ?? latestPrompt; } });
  const editor = document.querySelector('[role="textbox"]');
  assert.ok(editor);
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(true);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);

  await act(async () => {
    const pasteEvent = new window.Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { getData: (type) => (type === 'text/plain' ? userPrompt : '') },
    });
    editor.dispatchEvent(pasteEvent);
  });

  assert.equal(document.querySelector('[data-testid="wf-prompt-template-strip"]'), null);
  assert.equal(document.querySelector('[data-testid="wf-prompt-template-errors"]'), null);
  assert.equal(document.querySelector('[data-testid="wf-prompt-template-warnings"]'), null);
  assert.equal(document.querySelector('.wf-prompt-editor-container')?.hasAttribute('data-template-state'), false);
  assert.equal(document.querySelector('[data-submission-state]')?.getAttribute('aria-disabled'), 'false');
  const tokens1 = [...editor.querySelectorAll('.wf-prompt-token')];
  assert.equal(tokens1.length, 2);
  assert.ok(tokens1.every((el) => el.getAttribute('data-token-kind') === 'slot-ref'));
  assert.ok(tokens1.every((el) => el.querySelector('.wf-prompt-token__label')?.textContent === '图片 1'));
  assert.ok(tokens1.every((el) => el.querySelector('img.wf-prompt-token__thumb')?.getAttribute('src') === imgA.url));
  assert.match(editor.textContent ?? '', /@Image2/);
  assert.equal(latestPrompt, userPrompt);

  // 2. Connect 2nd image -> @Image2 dynamically promotes to thumb pill 图片 2
  await renderPanel({ prompt: userPrompt, images: [imgA, imgB] });
  const tokens2 = [...editor.querySelectorAll('.wf-prompt-token')];
  assert.equal(tokens2.length, 5);
  assert.deepEqual(
    tokens2.map((el) => el.querySelector('.wf-prompt-token__label')?.textContent),
    ['图片 1', '图片 2', '图片 1', '图片 2', '图片 2'],
  );
  assert.equal(tokens2[1].querySelector('img')?.getAttribute('src'), imgB.url);

  // 3. Swap order -> thumbnails update live
  await renderPanel({ prompt: userPrompt, images: [imgB, imgA] });
  const tokensSwapped = [...editor.querySelectorAll('.wf-prompt-token')];
  assert.equal(tokensSwapped[0].querySelector('img')?.getAttribute('src'), imgB.url);
  assert.equal(tokensSwapped[1].querySelector('img')?.getAttribute('src'), imgA.url);

  // 4. Disconnect 2nd image -> @Image2 reverts cleanly to plain text
  await renderPanel({ prompt: userPrompt, images: [imgA] });
  const tokensAfterDisconnect = [...editor.querySelectorAll('.wf-prompt-token')];
  assert.equal(tokensAfterDisconnect.length, 2);
  assert.match(editor.textContent ?? '', /@Image2/);

  // 5. Multi-modality (@Video1 / @音频1 / @素材1) render matching pills
  await renderPanel({
    prompt: '参考 @素材1，动作 @Video1，配音 @音频1，保留【分节标题】与 @Image9。',
    images: [imgA],
    videos: [vidA],
    audios: [audA],
  });
  const mixTokens = [...editor.querySelectorAll('.wf-prompt-token')];
  assert.deepEqual(
    mixTokens.map((el) => el.querySelector('.wf-prompt-token__label')?.textContent),
    ['图片 1', '视频 2', '音频 3'],
  );
  assert.match(editor.textContent ?? '', /【分节标题】/);
  assert.match(editor.textContent ?? '', /@Image9/);
  assert.equal(document.querySelector('[data-submission-state]')?.getAttribute('aria-disabled'), 'false');

  // 6. Legacy noisy template strip CSS rules removed
  const css = readFileSync(resolve(root, 'src/canvas/theme/components.css'), 'utf8');
  assert.doesNotMatch(css, /\.wf-prompt-template-strip\b/);
  assert.doesNotMatch(css, /\[data-template-state=/);
});
