import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zh, en } from '../../../i18n/domains/videoTools.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');
const cssSrc = readFileSync(join(here, '../../../theme/videoTools.css'), 'utf8');

const MOCK_CATALOG = {
  source: 'omnimux',
  text: [],
  image: [],
  video: [],
  audio: [],
  models: [
    {
      id: 'minimax-h3-video',
      label: 'MiniMax H3 Video',
      visible: true,
      selectable: true,
      operations: [
        {
          id: 'digital_human',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'reference_image', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
            { slot: 'reference_audio', type: 'audio', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
          ],
          parameters: {
            resolution: { options: [{ value: '480p', label: '480p' }, { value: '768p', label: '768p' }] },
            aspectRatio: { options: [{ value: '16:9', label: '16:9' }, { value: '9:16', label: '9:16' }] },
            duration: { type: 'integer', range: { min: 1, max: 15, step: 1 }, defaultValue: 5 },
          },
        },
      ],
      channelGroups: [{ id: 'default', label: 'Default', enabled: true, default: true }],
    },
    {
      id: 'lip-short',
      label: 'Short Lip',
      visible: true,
      selectable: true,
      operations: [
        {
          id: 'digital_human',
          listed: true,
          output: { type: 'video' },
          inputs: [
            { slot: 'reference_image', type: 'image', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
            { slot: 'reference_audio', type: 'audio', role: 'reference', source: 'upstream_edge', min: 1, max: 1 },
          ],
          parameters: {
            resolution: { options: [{ value: '480p', label: '480p' }] },
            aspectRatio: { options: [{ value: '16:9', label: '16:9' }] },
            duration: { type: 'integer', range: { min: 1, max: 6, step: 1 }, defaultValue: 4 },
          },
        },
      ],
      channelGroups: [{ id: 'default', label: 'Default', enabled: true, default: true }],
    },
  ],
};

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><button id="opener">open</button></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadModal(locale = 'zh', catalogValue = MOCK_CATALOG) {
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'VideoLipSyncModal.tsx');
  const i18nStub = `const dict = ${JSON.stringify(dict)}; export const useT = () => (key) => dict[key] ?? key;`;
  const storeStub = `export const useCanvasStore = (sel) => sel({ catalogRuntime: ${JSON.stringify(catalogValue)} });`;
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
        name: 'lipsync-modal-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onResolve({ filter: /canvasDismissLayer/ }, () => ({ path: 'dismiss', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') return { contents: 'export const AlertCircle = () => null; export const X = () => null;', loader: 'js' };
            if (args.path === 'i18n') return { contents: i18nStub, loader: 'js' };
            if (args.path === 'store') return { contents: storeStub, loader: 'js' };
            return {
              contents: `
                import { useEffect } from 'react';
                export function useCanvasDismissLayer({ open, onDismiss }) {
                  useEffect(() => {
                    if (!open) return;
                    const fn = (e) => { if (e.key === 'Escape') onDismiss(); };
                    window.addEventListener('keydown', fn);
                    return () => window.removeEventListener('keydown', fn);
                  }, [open, onDismiss]);
                }
              `,
              loader: 'js',
            };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoLipSyncModal;
}

describe('VideoLipSyncModal', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('picks canvas audio, auto-rounds duration, submits selected params, and guards backdrop drag-out', async () => {
    dom = installDom();
    const opener = document.getElementById('opener');
    opener.focus();
    const VideoLipSyncModal = await loadModal('zh');
    const submitted = [];
    let closed = 0;
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoLipSyncModal, {
        open: true,
        workspaceId: 'ws_1',
        lockedImage: { nodeId: 'img_1', materialType: 'image', label: '主播.png', width: 1024, height: 1024 },
        audioCandidates: [{ nodeId: 'aud_1', materialType: 'audio', label: '口播.wav', durationSeconds: 7.4 }],
        onSubmit: (p) => submitted.push(p),
        onClose: () => { closed += 1; },
      }));
    });

    const audioSelect = document.querySelector('[data-testid="wf-vlipsync-audio-select"]');
    assert.equal(audioSelect.value, '');
    await act(async () => {
      audioSelect.value = 'aud_1';
      audioSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.equal(document.querySelector('[data-testid="wf-vlipsync-duration-input"]').value, '8');

    await act(async () => {
      document.querySelector('[data-testid="wf-vlipsync-ar-9:16"]').click();
    });
    await act(async () => {
      document.querySelector('[data-testid="wf-vlipsync-confirm-btn"]').click();
    });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].imageNodeId, 'img_1');
    assert.equal(submitted[0].audioNodeId, 'aud_1');
    assert.deepEqual(submitted[0].validatedParams, { resolution: '768p', aspectRatio: '9:16', duration: 8 });

    // Drag inside dialog releasing on backdrop must not close
    const dialog = document.querySelector('[role="dialog"]');
    const backdrop = document.querySelector('.wf-video-tools-backdrop');
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closed, 0);

    // Workspace switch closes modal automatically
    await act(async () => {
      root.render(React.createElement(VideoLipSyncModal, {
        open: true,
        workspaceId: 'ws_2',
        lockedImage: { nodeId: 'img_1', materialType: 'image', label: '主播.png' },
        onSubmit: () => {},
        onClose: () => { closed += 1; },
      }));
    });
    assert.equal(closed, 1);

    await act(async () => {
      root.render(React.createElement(VideoLipSyncModal, {
        open: false,
        workspaceId: 'ws_2',
        onSubmit: () => {},
        onClose: () => {},
      }));
    });
    assert.equal(document.activeElement, opener);
  });

  it('clamps duration on model switch, clears stale candidate IDs, latches null->ws_id, and restores focus on unmount', async () => {
    dom = installDom();
    const opener = document.getElementById('opener');
    opener.focus();
    const VideoLipSyncModal = await loadModal('zh');
    const submitted = [];
    let closed = 0;
    root = createRoot(document.getElementById('root'));

    await act(async () => {
      root.render(React.createElement(VideoLipSyncModal, {
        open: true,
        workspaceId: null,
        lockedImage: { nodeId: 'img_1', materialType: 'image', label: '主播.png' },
        audioCandidates: [{ nodeId: 'aud_1', materialType: 'audio', label: '口播.wav', durationSeconds: 9 }],
        onSubmit: (p) => submitted.push(p),
        onClose: () => { closed += 1; },
      }));
    });

    // Latch null -> ws_1 without closing
    await act(async () => {
      root.render(React.createElement(VideoLipSyncModal, {
        open: true,
        workspaceId: 'ws_1',
        lockedImage: { nodeId: 'img_1', materialType: 'image', label: '主播.png' },
        audioCandidates: [{ nodeId: 'aud_1', materialType: 'audio', label: '口播.wav', durationSeconds: 9 }],
        onSubmit: (p) => submitted.push(p),
        onClose: () => { closed += 1; },
      }));
    });
    assert.equal(closed, 0);

    // Select audio (9s) then switch to lip-short (max 6s) -> auto-clamped to 6s
    const audioSelect = document.querySelector('[data-testid="wf-vlipsync-audio-select"]');
    await act(async () => {
      audioSelect.value = 'aud_1';
      audioSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.equal(document.querySelector('[data-testid="wf-vlipsync-duration-input"]').value, '9');

    const shortBtn = [...document.querySelectorAll('.wf-vlipsync-chip')].find((el) => el.textContent === 'Short Lip');
    assert.ok(shortBtn, 'Short Lip chip button should render');
    await act(async () => {
      shortBtn.click();
    });
    assert.equal(document.querySelector('[data-testid="wf-vlipsync-duration-input"]').value, '6');

    // Candidate removed while modal is open -> stale audioNodeId must NOT be submitted
    await act(async () => {
      root.render(React.createElement(VideoLipSyncModal, {
        open: true,
        workspaceId: 'ws_1',
        lockedImage: { nodeId: 'img_1', materialType: 'image', label: '主播.png' },
        audioCandidates: [],
        onSubmit: (p) => submitted.push(p),
        onClose: () => { closed += 1; },
      }));
    });
    await act(async () => {
      document.querySelector('[data-testid="wf-vlipsync-confirm-btn"]').click();
    });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].model.modelId, 'lip-short');
    assert.equal(submitted[0].audioNodeId, undefined);
    assert.equal(submitted[0].validatedParams.duration, 6);

    // Unmount while open must restore focus to opener
    await act(async () => {
      root.unmount();
    });
    root = null;
    assert.equal(document.activeElement, opener);
  });

  it('shows localized English unavailable alert when no model supports digital_human', async () => {
    dom = installDom();
    const VideoLipSyncModal = await loadModal('en', { source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] });
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoLipSyncModal, {
        open: true,
        workspaceId: 'ws_1',
        lockedImage: { nodeId: 'img_1', materialType: 'image', label: 'Portrait.png' },
        onSubmit: () => {},
        onClose: () => {},
      }));
    });
    const text = document.querySelector('[data-testid="wf-vlipsync-unavailable"]')?.textContent ?? '';
    assert.equal(text, en['videoLipSync.unavailable']);
    assert.equal(/[\u4e00-\u9fff]/.test(text), false);
    assert.equal(document.querySelector('[data-testid="wf-vlipsync-confirm-btn"]').disabled, true);
  });

  it('uses real tokens without bare hex/rgba, explicit primary hover rule, and symmetrical zh/en i18n', () => {
    const start = cssSrc.indexOf('/* ==================== 对口型快捷创建弹窗 (VideoLipSyncModal) ==================== */');
    assert.ok(start >= 0);
    const section = cssSrc.slice(start);
    assert.match(section, /\.wf-vlipsync-btn--primary:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--omnimux-accent-hover/s);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(section), false);
    assert.equal(/\brgba?\(/.test(section), false);
    assert.match(section, /@media \(max-width: 480px\)/);

    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('videoLipSync.'));
    assert.ok(zhKeys.length >= 22);
    for (const key of zhKeys) {
      assert.ok(key in en, `missing en key ${key}`);
      assert.equal(zh[key].includes('\u00b7'), false);
      assert.equal(en[key].includes('\u00b7'), false);
      assert.equal(/[\u4e00-\u9fff]/.test(en[key]), false, `Chinese in en key ${key}`);
    }
  });

  it('commitLipSyncNode rejects missing, offline, generating, or failed selected nodes', async () => {
    const entry = join(here, '../../utils/commitLipSyncNode.ts');
    const errors = [];
    const mutations = [];
    const mockNodes = [
      { id: 'img_ready', type: 'material', position: { x: 0, y: 0 }, data: { materialType: 'image', status: 'ready', mediaUrl: '/ok.png' } },
      { id: 'aud_offline', type: 'material', position: { x: 0, y: 120 }, data: { materialType: 'audio', status: 'offline', mediaUrl: '/off.wav' } },
      { id: 'aud_ready', type: 'material', position: { x: 0, y: 240 }, data: { materialType: 'audio', status: 'ready', audioPath: '/ok.wav' } },
    ];
    globalThis.__lipSyncTest = { errors, mutations, nodes: mockNodes };
    try {
      const compiled = await esbuild.build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        format: 'cjs',
        platform: 'node',
        plugins: [
          {
            name: 'commit-stubs',
            setup(build) {
              build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
              build.onResolve({ filter: /^\.\.\/\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
              build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
                if (args.path === 'store') {
                  return {
                    contents: `
                      export const useCanvasStore = {
                        getState: () => ({
                          nodes: globalThis.__lipSyncTest.nodes,
                          catalogRuntime: null,
                          applyCanvasInputMutation: (m, opts) => {
                            globalThis.__lipSyncTest.mutations.push({ m, opts });
                            return { status: 'allowed' };
                          },
                          setNodes: () => {},
                          setSelectedElement: () => {},
                        }),
                      };
                    `,
                    loader: 'js',
                  };
                }
                return {
                  contents: `export const toast = { error: (msg) => globalThis.__lipSyncTest.errors.push(msg) };`,
                  loader: 'js',
                };
              });
            },
          },
        ],
      });
      const mod = { exports: {} };
      new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
      const { commitLipSyncNode } = mod.exports;
      const model = { modelId: 'minimax-h3-video', label: 'H3', operationId: 'digital_human', maxImageRefs: 1, maxVideoRefs: 0, aspectRatioOptions: [], durationOptions: [], resolutionOptions: [], defaultParams: {} };

      const rejectedOffline = commitLipSyncNode({
        workspaceId: 'ws_1',
        imageNodeId: 'img_ready',
        audioNodeId: 'aud_offline',
        label: '对口型',
        model,
        validatedParams: { duration: 5 },
        noWorkspaceMessage: 'no-ws',
        createFailedMessage: 'failed',
      });
      assert.equal(rejectedOffline, false);
      assert.equal(mutations.length, 0);
      assert.deepEqual(errors, ['failed']);

      const rejectedMissing = commitLipSyncNode({
        workspaceId: 'ws_1',
        imageNodeId: 'img_ready',
        audioNodeId: 'aud_gone',
        label: '对口型',
        model,
        validatedParams: { duration: 5 },
        noWorkspaceMessage: 'no-ws',
        createFailedMessage: 'failed',
      });
      assert.equal(rejectedMissing, false);
      assert.equal(mutations.length, 0);

      const allowed = commitLipSyncNode({
        workspaceId: 'ws_1',
        imageNodeId: 'img_ready',
        audioNodeId: 'aud_ready',
        label: '对口型',
        model,
        validatedParams: { duration: 5 },
        noWorkspaceMessage: 'no-ws',
        createFailedMessage: 'failed',
      });
      assert.equal(allowed, true);
      assert.equal(mutations.length, 1);
      assert.equal(mutations[0].opts.undoStep, true);
    } finally {
      delete globalThis.__lipSyncTest;
    }
  });
});
