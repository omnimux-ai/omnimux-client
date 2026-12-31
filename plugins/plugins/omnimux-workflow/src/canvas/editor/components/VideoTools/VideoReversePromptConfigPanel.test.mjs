import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { en as videoToolsEn, zh as videoToolsZh } from '../../../i18n/domains/videoTools.ts';
import {
  VIDEO_REVERSE_PROMPT_ORIGIN,
  planVideoReversePromptDraft,
} from '../../utils/planVideoReversePromptDownstream.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const configPanelSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
const panelSrc = readFileSync(join(here, 'VideoReversePromptConfigPanel.tsx'), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadPanel() {
  const entry = join(here, 'VideoReversePromptConfigPanel.tsx');
  const videoToolsDict = join(pkgRoot, 'src/canvas/i18n/domains/videoTools.ts');
  const i18nStub = `
    import { zh } from ${JSON.stringify(videoToolsDict)};
    export const useT = () => (key) => {
      if (!(key in zh)) throw new Error('Missing i18n key: ' + key);
      return zh[key];
    };
  `;
  const compiled = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    plugins: [
      {
        name: 'reverse-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: [
                  'export const ArrowUp = () => null;',
                  'export const Check = () => null;',
                  'export const Sparkles = () => null;',
                ].join('\n'),
                loader: 'js',
              };
            }
            return { contents: i18nStub, loader: 'js', resolveDir: pkgRoot };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoReversePromptConfigPanel;
}

function fireInputChange(input, value) {
  // React 19 + JSDOM controlled text input updates invoke the bound handler directly.
  const reactPropsKey = Object.keys(input).find((k) => k.startsWith('__reactProps$'));
  assert.ok(reactPropsKey, 'missing react props on input');
  input[reactPropsKey].onChange({ target: { value } });
}

describe('VideoReversePromptConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('switches all 3 identity modes with dynamic hints, updates product swap input via unique id, submits via onRun, and disables while busy', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const patches = [];
    let runs = 0;

    function Harness({ busy = false }) {
      const [nd, setNd] = React.useState({
        materialType: 'text',
        origin: VIDEO_REVERSE_PROMPT_ORIGIN,
        reversePromptIdentityMode: 'character_lock',
        reversePromptProductSwap: '',
      });
      return React.createElement(Panel, {
        nodeData: nd,
        busy,
        onUpdateNodeData: (patch) => {
          patches.push(patch);
          setNd((prev) => ({ ...prev, ...patch }));
        },
        onRun: () => {
          runs += 1;
        },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Harness, { busy: false }));
    });

    const region = document.querySelector('[data-video-reverse-prompt-panel="true"]');
    assert.ok(region);
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.getAttribute('aria-label'), videoToolsZh['reversePromptVideo.modal.title']);
    assert.equal(region.textContent.includes('·'), false);

    const swapInput = document.querySelector('[data-reverse-product-swap="true"]');
    assert.ok(swapInput.id && swapInput.id !== 'wf-video-reverse-swap-input');
    assert.ok(document.querySelector(`label[for="${swapInput.id}"]`));

    assert.equal(document.querySelector('[data-reverse-identity-hint="true"]').textContent, videoToolsZh['reversePromptVideo.modal.hintLock']);
    await act(async () => {
      document.querySelector('[data-reverse-identity-mode="describe_anonymous"]').click();
    });
    assert.equal(document.querySelector('[data-reverse-identity-hint="true"]').textContent, videoToolsZh['reversePromptVideo.modal.hintAnonymous']);
    await act(async () => {
      document.querySelector('[data-reverse-identity-mode="structure_only"]').click();
    });
    assert.equal(document.querySelector('[data-reverse-identity-hint="true"]').textContent, videoToolsZh['reversePromptVideo.modal.hintStructure']);

    await act(async () => {
      fireInputChange(swapInput, '陶瓷保温杯');
    });
    assert.deepEqual(patches.at(-1), { reversePromptProductSwap: '陶瓷保温杯' });

    const submit = document.querySelector('[data-reverse-confirm="true"]');
    assert.equal(submit.getAttribute('aria-label'), videoToolsZh['reversePromptVideo.modal.confirm']);
    await act(async () => {
      submit.click();
    });
    assert.equal(runs, 1);

    await act(async () => {
      root.render(React.createElement(Harness, { busy: true }));
    });
    for (const el of document.querySelectorAll('button, input')) {
      assert.equal(el.disabled, true);
    }
    await act(async () => {
      document.querySelector('[data-reverse-confirm="true"]').click();
    });
    assert.equal(runs, 1);
  });

  it('planVideoReversePromptDraft creates empty idle text node, lineage edge, and parent group patch', () => {
    const srcNodes = [
      { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
    ];
    const plan = planVideoReversePromptDraft({
      videoNodeId: 'vid_1',
      videoPosition: { x: 20, y: 20 },
      videoNodeWidth: 350,
      parentGroupId: 'grp_1',
      label: '片头 反推提示词',
      sourceVideoPath: 'media/in.mp4',
      currentNodes: srcNodes,
      createNodeId: () => 'rev_draft_1',
    });

    assert.equal(plan.mode, 'create');
    assert.equal(plan.targetNodeId, 'rev_draft_1');
    const created = plan.addNodes[0];
    assert.equal(created.parentId, 'grp_1');
    assert.equal(created.extent, 'parent');
    assert.equal(created.selected, true);
    assert.equal(created.data.materialType, 'text');
    assert.equal(created.data.origin, VIDEO_REVERSE_PROMPT_ORIGIN);
    assert.equal(created.data.status, 'empty');
    assert.equal(created.data.executionStatus, 'idle');
    assert.equal(created.data.content, '');
    assert.equal(created.data.sourceVideoNodeId, 'vid_1');
    assert.equal(created.data.sourceVideoPath, 'media/in.mp4');
    assert.equal(created.data.reversePromptIdentityMode, 'character_lock');
    assert.equal(plan.addEdges.length, 1);
    assert.equal(plan.addEdges[0].source, 'vid_1');
    assert.equal(plan.addEdges[0].target, 'rev_draft_1');
    assert.equal(plan.nodePatches.length, 1);
    assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
  });

  it('retires VideoReversePromptModal, wires MaterialNode draft + ConfigPanelShell, and keeps CSS/i18n clean', () => {
    assert.equal(existsSync(join(here, 'VideoReversePromptModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoReversePromptModal'), false);
    assert.equal(materialNodeSrc.includes('videoReversePromptOpen'), false);
    assert.equal(materialNodeSrc.includes('spawnReversePromptDraft'), true);
    assert.equal(materialNodeSrc.includes('isReversePromptConfigNode'), true);
    assert.equal(materialNodeSrc.includes('videoReversePromptAction.retryReversePrompt()'), true);
    assert.equal(materialNodeSrc.includes('<VideoReversePromptConfigPanel'), false);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoReversePromptConfigPanel'"), true);
    assert.equal(panelSrc.includes('registerOriginConfigPanel('), true);
    assert.equal(panelSrc.includes('origin: VIDEO_REVERSE_PROMPT_ORIGIN'), true);

    const start = cssSrc.indexOf('/* 提示词反推底部配置面板');
    assert.ok(start >= 0, 'missing reverse prompt panel css section');
    const end = cssSrc.indexOf('@media (prefers-reduced-motion: reduce)', start);
    const block = cssSrc.slice(start, end > start ? end : start + 2500);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
    assert.equal(/rgba?\(/.test(block), false);
    assert.equal(block.includes('·'), false);

    for (const [dictName, dict] of [['zh', videoToolsZh], ['en', videoToolsEn]]) {
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('reversePromptVideo.')) {
          assert.equal(String(v).includes('·'), false, `${dictName}:${k} must not contain middot`);
        }
      }
    }
  });
});
