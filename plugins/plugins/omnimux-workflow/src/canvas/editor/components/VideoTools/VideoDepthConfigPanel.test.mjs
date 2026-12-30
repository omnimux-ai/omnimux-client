import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { en as videoToolsEn, zh as videoToolsZh } from '../../../i18n/domains/videoTools.ts';
import { VIDEO_DEPTH_ORIGIN, planVideoDepthDraft } from '../../utils/planVideoDepthDownstream.ts';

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
const panelSrc = readFileSync(join(here, 'VideoDepthConfigPanel.tsx'), 'utf8');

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
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadPanel() {
  const entry = join(here, 'VideoDepthConfigPanel.tsx');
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
        name: 'depth-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: [
                  'export const ArrowUp = () => null;',
                  'export const Check = () => null;',
                  'export const Scan = () => null;',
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
  return mod.exports.VideoDepthConfigPanel;
}

describe('VideoDepthConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('uses real i18n dict, toggles mode/invert/sideBySide, submits via onRun, and disables controls while busy', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const patches = [];
    let runs = 0;

    function Harness({ busy = false }) {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: VIDEO_DEPTH_ORIGIN,
        depthMode: 'fast',
        depthInvert: false,
        depthSideBySide: false,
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

    const region = document.querySelector('[data-video-depth-panel="true"]');
    assert.ok(region);
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.getAttribute('aria-label'), videoToolsZh['depthVideo.modal.title']);
    assert.equal(region.textContent.includes('·'), false);
    assert.equal(document.querySelector('[data-depth-mode="fast"]').getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelector('[data-depth-invert="true"]').getAttribute('aria-checked'), 'false');
    assert.equal(document.querySelector('[data-depth-side-by-side="true"]').getAttribute('aria-checked'), 'false');

    await act(async () => {
      document.querySelector('[data-depth-mode="quality"]').click();
      document.querySelector('[data-depth-invert="true"]').click();
      document.querySelector('[data-depth-side-by-side="true"]').click();
    });
    assert.deepEqual(patches, [
      { depthMode: 'quality' },
      { depthInvert: true },
      { depthSideBySide: true },
    ]);
    assert.equal(document.querySelector('[data-depth-mode="quality"]').getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelector('[data-depth-invert="true"]').getAttribute('aria-checked'), 'true');
    assert.equal(document.querySelector('[data-depth-side-by-side="true"]').getAttribute('aria-checked'), 'true');

    const submit = document.querySelector('[data-depth-confirm="true"]');
    assert.equal(submit.getAttribute('aria-label'), videoToolsZh['depthVideo.modal.confirm']);
    await act(async () => {
      submit.click();
    });
    assert.equal(runs, 1);

    await act(async () => {
      root.render(React.createElement(Harness, { busy: true }));
    });
    for (const btn of document.querySelectorAll('button')) {
      assert.equal(btn.disabled, true);
    }
    await act(async () => {
      document.querySelector('[data-depth-confirm="true"]').click();
    });
    assert.equal(runs, 1);
  });

  it('planVideoDepthDraft provisions empty idle draft node, lineage edge, and parent group patch', () => {
    const srcNodes = [
      { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
    ];
    const plan = planVideoDepthDraft({
      videoNodeId: 'vid_1',
      videoPosition: { x: 20, y: 20 },
      videoNodeWidth: 350,
      parentGroupId: 'grp_1',
      label: '片头 深度视频',
      currentNodes: srcNodes,
      createNodeId: () => 'depth_draft_1',
    });

    assert.equal(plan.mode, 'create');
    assert.equal(plan.targetNodeId, 'depth_draft_1');
    const created = plan.addNodes[0];
    assert.equal(created.parentId, 'grp_1');
    assert.equal(created.extent, 'parent');
    assert.equal(created.selected, true);
    assert.equal(created.data.origin, VIDEO_DEPTH_ORIGIN);
    assert.equal(created.data.status, 'empty');
    assert.equal(created.data.executionStatus, 'idle');
    assert.equal(created.data.sourceVideoNodeId, 'vid_1');
    assert.equal(created.data.depthMode, 'fast');
    assert.equal(created.data.depthInvert, false);
    assert.equal(created.data.depthSideBySide, false);
    assert.equal(plan.addEdges.length, 1);
    assert.equal(plan.addEdges[0].source, 'vid_1');
    assert.equal(plan.addEdges[0].target, 'depth_draft_1');
    assert.equal(plan.nodePatches.length, 1);
    assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
  });

  it('retires VideoDepthModal, wires MaterialNode draft + ConfigPanelShell, and keeps CSS/i18n clean', () => {
    assert.equal(existsSync(join(here, 'VideoDepthModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoDepthModal'), false);
    assert.equal(materialNodeSrc.includes('videoDepthOpen'), false);
    assert.equal(materialNodeSrc.includes('handleSpawnDepthVideoDraft'), true);
    assert.equal(materialNodeSrc.includes('isDepthConfigNode'), true);
    assert.equal(materialNodeSrc.includes('onTriggerDerivedAction={handleMediaRetry}'), true);
    assert.equal(materialNodeSrc.includes('<VideoDepthConfigPanel'), false);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoDepthConfigPanel'"), true);
    assert.equal(panelSrc.includes('registerOriginConfigPanel('), true);
    assert.equal(panelSrc.includes('origin: VIDEO_DEPTH_ORIGIN'), true);

    const start = cssSrc.indexOf('/* 视频深度图底部配置面板');
    assert.ok(start >= 0, 'missing depth panel css section');
    const end = cssSrc.indexOf('/* 动效偏好兜底', start);
    const block = cssSrc.slice(start, end > start ? end : start + 2500);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
    assert.equal(/rgba?\(/.test(block), false);
    assert.equal(block.includes('·'), false);

    for (const [dictName, dict] of [['zh', videoToolsZh], ['en', videoToolsEn]]) {
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('depthVideo.')) {
          assert.equal(String(v).includes('·'), false, `${dictName}:${k} must not contain middot`);
        }
      }
    }
  });

  it('MediaCardBody renders video empty placeholder instead of dead import button for video_depth drafts', async () => {
    dom = installDom();
    const entry = join(pkgRoot, 'src/canvas/editor/components/MaterialNode/CardBody/MediaCardBody.tsx');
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
          name: 'media-card-body-stubs',
          setup(build) {
            build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
            build.onResolve({ filter: /CanvasRuntimeContext/ }, () => ({ path: 'ctx', namespace: 'stub' }));
            build.onResolve({ filter: /GenerationStateContainer/ }, () => ({ path: 'gsc', namespace: 'stub' }));
            build.onResolve({ filter: /MediaPreview/ }, () => ({ path: 'preview', namespace: 'stub' }));
            build.onResolve({ filter: /OfflineCardBody/ }, () => ({ path: 'offline', namespace: 'stub' }));
            build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
              if (args.path === 'lucide') {
                return {
                  contents: [
                    'const Icon = () => null;',
                    'export { Icon as FileJson, Icon as FileText, Icon as Image, Icon as Play, Icon as Music, Icon as ExternalLink, Icon as PenLine, Icon as Clapperboard, Icon as FileEdit, Icon as Sparkles, Icon as Wand2, Icon as Film, Icon as UploadCloud };',
                  ].join('\n'),
                  loader: 'js',
                };
              }
              if (args.path === 'ctx') {
                return { contents: 'export const useCanvasRuntime = () => ({ workspaceId: "ws_1" });', loader: 'js' };
              }
              return { contents: 'export const OfflineCardBody = () => null; export default () => null;', loader: 'js' };
            });
          },
        },
      ],
    });
    const mod = { exports: {} };
    new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
    const { MediaCardBody } = mod.exports;

    const { createRoot: createBodyRoot } = req('react-dom/client');
    root = createBodyRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(MediaCardBody, {
        materialType: 'video',
        nodeData: { materialType: 'video', nodeKind: 'import', selectedTool: 'import', origin: VIDEO_DEPTH_ORIGIN, status: 'empty', executionStatus: 'idle' },
        isOffline: false,
        generationStatus: null,
        loadingAspectRatio: 'video',
        isMultiSelected: false,
        isGenerating: false,
        kind: 'generate',
        onMediaSizeChange: () => {},
        onDurationChange: () => {},
        onRetry: () => {},
        onApplyPreset: () => {},
        onImport: undefined,
        onRelink: () => {},
      }));
    });

    assert.ok(document.querySelector('.wf-node-empty--video'), 'expected video play empty state');
    assert.equal(document.querySelector('.wf-node-empty--import-kind'), null, 'must not render import upload cloud');
  });
});
