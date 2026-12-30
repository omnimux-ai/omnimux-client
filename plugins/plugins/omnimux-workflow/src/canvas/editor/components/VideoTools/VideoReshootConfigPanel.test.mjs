import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { en as videoToolsEn, zh as videoToolsZh } from '../../../i18n/domains/videoTools.ts';
import {
  VIDEO_RESHOOT_ORIGIN,
  planVideoReshootDraft,
} from '../../utils/planVideoReshootDownstream.ts';
import { planCanvasInputMutation } from '../../../../shared/graph/canvasInputMutationGateway.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const configPanelSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/index.tsx'), 'utf8');
const registrySrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/ConfigPanel/originPanelRegistry.ts'), 'utf8');
const originPanelSrc = readFileSync(join(here, 'VideoReshootOriginPanel.tsx'), 'utf8');
const hostSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/VideoTools/VideoNodeInlineToolHost.tsx'), 'utf8');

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
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadPanel() {
  const entry = join(here, 'VideoReshootConfigPanel.tsx');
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
        name: 'reshoot-panel-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: [
              'export const ArrowUp = () => null;',
              'export const Loader2 = () => null;',
              'export const RefreshCw = () => null;',
            ].join('\n'),
            loader: 'js',
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoReshootConfigPanel;
}

describe('VideoReshootConfigPanel', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('syncs range scrubber and prompt, blocks submit without model or while busy, and emits confirm payload', async () => {
    dom = installDom();
    const Panel = await loadPanel();
    const model = {
      modelId: 'edit-live',
      label: 'Live Edit Model',
      operationId: 'video_edit',
      maxImageRefs: 0,
      defaultParams: {},
      routing: { mode: 'gateway', groupId: 'g1' },
    };
    const confirmed = [];
    const patches = [];

    function Harness({ resolvedModel, submitting = false }) {
      const [nd, setNd] = React.useState({
        materialType: 'video',
        origin: VIDEO_RESHOOT_ORIGIN,
        sourceDurationSeconds: 8,
        reshootStartSeconds: 1,
        reshootEndSeconds: 6,
        prompt: '',
      });
      return React.createElement(Panel, {
        nodeData: nd,
        resolvedModel,
        submitting,
        onUpdateNodeData: (patch) => {
          patches.push(patch);
          setNd((prev) => ({ ...prev, ...patch }));
        },
        onConfirm: (payload) => confirmed.push(payload),
      });
    }

    const { createRoot } = req('react-dom/client');
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Harness, { resolvedModel: model }));
    });

    const panel = document.querySelector('[data-video-reshoot-panel="true"]');
    assert.ok(panel);
    assert.equal(panel.getAttribute('role'), 'region');
    assert.equal(panel.textContent.includes('·'), false);
    assert.equal(document.querySelector('[data-reshoot-model="edit-live"]').textContent, 'Live Edit Model');

    const promptEl = document.querySelector('[data-reshoot-prompt="true"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    await act(async () => {
      setter.call(promptEl, '镜头缓慢推进');
      promptEl.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    assert.deepEqual(patches.at(-1), { prompt: '镜头缓慢推进' });

    await act(async () => {
      document.querySelector('[data-reshoot-confirm="true"]').click();
    });
    assert.deepEqual(confirmed, [{
      startSeconds: 1,
      endSeconds: 6,
      durationSeconds: 8,
      prompt: '镜头缓慢推进',
    }]);

    // Missing live model shows notice and disables submit
    await act(async () => {
      root.render(React.createElement(Harness, { resolvedModel: null }));
    });
    assert.ok(document.querySelector('[data-reshoot-unavailable="true"]'));
    assert.equal(document.querySelector('[data-reshoot-confirm="true"]').disabled, true);

    // Submitting disables all controls
    await act(async () => {
      root.render(React.createElement(Harness, { resolvedModel: model, submitting: true }));
    });
    for (const el of document.querySelectorAll('button, textarea')) {
      assert.equal(el.disabled, true);
    }
  });

  it('planVideoReshootDraft creates empty idle video node carrying source preview metadata', () => {
    const srcNodes = [
      { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
    ];
    const plan = planVideoReshootDraft({
      sourceVideoNodeId: 'vid_1',
      sourcePosition: { x: 20, y: 20 },
      sourceNodeWidth: 350,
      parentGroupId: 'grp_1',
      label: '片头 重拍',
      model: null,
      sourceVideoPath: 'media/in.mp4',
      sourceVideoPreviewUrl: 'https://example.invalid/in.mp4',
      sourceDurationSeconds: 12.5,
      currentNodes: srcNodes,
      createNodeId: () => 'reshoot_draft_1',
    });

    assert.equal(plan.targetNodeId, 'reshoot_draft_1');
    const created = plan.addNodes[0];
    assert.equal(created.parentId, 'grp_1');
    assert.equal(created.data.origin, VIDEO_RESHOOT_ORIGIN);
    assert.equal(created.data.status, 'empty');
    assert.equal(created.data.executionStatus, 'idle');
    assert.equal(created.data.sourceVideoPath, 'media/in.mp4');
    assert.equal(created.data.sourceVideoPreviewUrl, 'https://example.invalid/in.mp4');
    assert.equal(created.data.sourceDurationSeconds, 12.5);
    assert.equal(created.data.reshootStartSeconds, 0);
    assert.equal(created.data.reshootEndSeconds, 12.5);
    assert.deepEqual(created.data.params, {});
    assert.equal(plan.addEdges.length, 1);
    assert.equal(plan.addEdges[0].source, 'vid_1');
    assert.equal(plan.nodePatches.length, 1);
  });

  it('prevents planCanvasInputMutation from auto-adapting unrelated default video models on empty reshoot drafts', () => {
    const catalogWithUnrelatedDefault = {
      source: 'omnimux',
      fingerprint: 'fp-reshoot-no-auto-adapt',
      defaultOperations: {
        video: { modelId: 't2v-only', operationId: 'text_to_video' },
      },
      models: [
        {
          id: 't2v-only',
          displayName: 'Unrelated T2V',
          operations: [
            {
              id: 'text_to_video',
              label: 'Text to Video',
              listed: true,
              inputs: [],
              output: { type: 'video' },
              parameters: {},
            },
          ],
          parameters: {},
        },
      ],
    };

    const baseNodes = [
      { id: 'vid_1', type: 'material', position: { x: 0, y: 0 }, width: 350, data: { materialType: 'video', nodeKind: 'import', status: 'ready', mediaUrl: 'https://example.invalid/in.mp4' } },
    ];
    const plan = planVideoReshootDraft({
      sourceVideoNodeId: 'vid_1',
      sourcePosition: { x: 0, y: 0 },
      sourceNodeWidth: 350,
      label: '片头 重拍',
      model: null,
      sourceVideoPath: 'media/in.mp4',
      sourceVideoPreviewUrl: 'https://example.invalid/in.mp4',
      sourceDurationSeconds: 10,
      currentNodes: baseNodes,
      createNodeId: () => 'reshoot_draft_no_model',
    });

    const applied = planCanvasInputMutation(
      { nodes: baseNodes, edges: [] },
      { addNodes: plan.addNodes, addEdges: plan.addEdges, nodePatches: plan.nodePatches },
      { catalog: catalogWithUnrelatedDefault },
    );
    assert.equal(applied.status, 'allowed');
    const createdNode = applied.nodes.find((n) => n.id === 'reshoot_draft_no_model');
    assert.ok(createdNode);
    assert.equal(createdNode.data.params.model, undefined);
    assert.equal(createdNode.data.params.operation, undefined);
    assert.equal(createdNode.data.compat.readyToSubmit, false);
  });

  it('retires VideoReshootBar, removes reshoot from inline tool host, registers origin panel, preserves shared CSS, and stays clean', () => {
    assert.equal(existsSync(join(here, 'VideoReshootBar.tsx')), false);
    assert.equal(hostSrc.includes("'reshoot'"), false);
    assert.equal(materialNodeSrc.includes('VideoReshootBar'), false);
    assert.equal(materialNodeSrc.includes('spawnReshootDraft'), true);
    assert.equal(materialNodeSrc.includes('<VideoReshootConfigPanel'), false);
    assert.equal(materialNodeSrc.includes('videoRef={materialType === \'video\' ? videoElRef : undefined}'), true);
    assert.equal(materialNodeSrc.includes('onSeekPreview={materialType === \'video\' ? handleSeekVideoPreview : undefined}'), true);
    assert.equal(registrySrc.includes('videoRef?: React.RefObject<HTMLVideoElement | null>;'), true);
    assert.equal(registrySrc.includes('onSeekPreview?: (seconds: number) => void;'), true);
    assert.equal(configPanelSrc.includes("import '../../VideoTools/VideoReshootOriginPanel'"), true);
    assert.equal(configPanelSrc.includes('videoRef={props.videoRef}'), true);
    assert.equal(configPanelSrc.includes('onSeekPreview={props.onSeekPreview}'), true);
    assert.equal(originPanelSrc.includes('origin: VIDEO_RESHOOT_ORIGIN'), true);
    assert.equal(originPanelSrc.includes('runDraftReshoot'), true);

    const hookSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/hooks/useVideoReshootAction.ts'), 'utf8');
    assert.equal(hookSrc.includes('sourceDurationSeconds: trimmedDuration'), true);
    assert.equal(hookSrc.includes('reshootStartSeconds: 0'), true);
    assert.equal(hookSrc.includes('reshootEndSeconds: trimmedDuration'), true);
    assert.equal((hookSrc.match(/activeReshootDraftIds\.add\(nodeId\)/g) ?? []).length, 2);
    assert.equal((hookSrc.match(/activeReshootDraftIds\.delete\(nodeId\)/g) ?? []).length, 2);
    assert.equal(hookSrc.includes('if (!hasTrimNode || !hasDraftNode) return;'), true);

    assert.match(cssSrc, /\.wf-video-reshoot-bar__model\b/);
    assert.match(cssSrc, /\.wf-video-reshoot-bar__prompt\b/);
    assert.match(cssSrc, /\.wf-video-reshoot-bar__notice\b/);

    const start = cssSrc.indexOf('/* 片段重拍底部双层配置面板');
    assert.ok(start >= 0, 'missing reshoot panel css section');
    const end = cssSrc.indexOf('@media (prefers-reduced-motion: reduce)', start);
    const block = cssSrc.slice(start, end > start ? end : start + 2500);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
    assert.equal(/rgba?\(/.test(block), false);
    assert.equal(block.includes('·'), false);

    for (const [dictName, dict] of [['zh', videoToolsZh], ['en', videoToolsEn]]) {
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('videoReshoot.')) {
          assert.equal(String(v).includes('·'), false, `${dictName}:${k} must not contain middot`);
        }
      }
    }
  });
});
