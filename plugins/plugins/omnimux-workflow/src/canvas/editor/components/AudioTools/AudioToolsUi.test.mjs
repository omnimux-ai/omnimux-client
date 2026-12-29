import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zh, en } from '../../../i18n/domains/toolbarAndPills.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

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
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadAudioTranslateModal(locale = 'zh') {
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'AudioTranslateModal.tsx');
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
        name: 'audio-translate-modal-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return { contents: 'export const X = () => null;', loader: 'js' };
            }
            return {
              contents: `const dict = ${JSON.stringify(dict)}; export const getLocale = () => ${JSON.stringify(locale)}; export const useT = () => (key) => dict[key] ?? key;`,
              loader: 'js',
            };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.AudioTranslateModal;
}

async function loadUseAudioNodeTools(locale = 'zh') {
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'useAudioNodeTools.tsx');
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
        name: 'use-audio-tools-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /store\/canvasStore/ }, () => ({ path: 'store', namespace: 'stub' }));
          build.onResolve({ filter: /\.\.\/\.\.\/\.\.\/ui$/ }, () => ({ path: 'ui', namespace: 'stub' }));
          build.onResolve({ filter: /MaterialNode\/nodeMediaOperations/ }, () => ({ path: 'mediaOps', namespace: 'stub' }));
          build.onResolve({ filter: /audioStemsRunner\.ts$/ }, () => ({ path: 'stemsRunner', namespace: 'stub' }));
          build.onResolve({ filter: /audioTranslateRunner\.ts$/ }, () => ({ path: 'translateRunner', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: `
                  export const AudioLines = { name: 'AudioLines' };
                  export const Captions = { name: 'Captions' };
                  export const FileText = { name: 'FileText' };
                  export const Languages = { name: 'Languages' };
                  export const Layers = { name: 'Layers' };
                  export const Mic = { name: 'Mic' };
                  export const Music = { name: 'Music' };
                `,
                loader: 'js',
              };
            }
            if (args.path === 'i18n') {
              return {
                contents: `const dict = ${JSON.stringify(dict)}; export const getLocale = () => ${JSON.stringify(locale)}; export const useT = () => (key) => dict[key] ?? key;`,
                loader: 'js',
              };
            }
            if (args.path === 'store') {
              return {
                contents: `export const useCanvasStore = { getState: () => ({ nodes: [], setSelectedElement: () => {} }) };`,
                loader: 'js',
              };
            }
            if (args.path === 'ui') {
              return { contents: `export const toast = { error: () => {}, info: () => {}, success: () => {} };`, loader: 'js' };
            }
            if (args.path === 'mediaOps') {
              return { contents: `export const executeSpeechToText = async () => {};`, loader: 'js' };
            }
            if (args.path === 'stemsRunner') {
              return { contents: `export const runAudioStemsTask = async () => {};`, loader: 'js' };
            }
            return { contents: `export const runAudioTranslateTask = async () => {};`, loader: 'js' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.useAudioNodeTools;
}

const VOICE_CLONE_CATALOG = {
  source: 'omnimux',
  text: [],
  image: [],
  video: [],
  audio: [{ id: 'indextts-2', label: 'Index TTS2' }],
  models: [
    {
      id: 'indextts-2',
      label: 'Index TTS2',
      visible: true,
      selectable: true,
      operations: [
        {
          id: 'voice_clone',
          listed: true,
          output: { type: 'audio' },
          inputs: [
            { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
            { slot: 'voice_sample', type: 'audio', role: 'audio_track', source: 'upstream_edge', min: 1, max: 1 },
          ],
        },
      ],
    },
  ],
};

describe('AudioTools UI', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('AudioTranslateModal renders nothing when closed and submits selected source/target/format when open', async () => {
    dom = installDom();
    const AudioTranslateModal = await loadAudioTranslateModal('zh');
    const confirmed = [];
    let closed = 0;
    root = createRoot(document.getElementById('root'));

    await act(async () => {
      root.render(React.createElement(AudioTranslateModal, {
        open: false,
        onConfirm: (p) => confirmed.push(p),
        onClose: () => { closed += 1; },
      }));
    });
    assert.equal(document.querySelector('[data-testid="wf-audio-translate-modal"]'), null);

    await act(async () => {
      root.render(React.createElement(AudioTranslateModal, {
        open: true,
        onConfirm: (p) => confirmed.push(p),
        onClose: () => { closed += 1; },
      }));
    });
    assert.ok(document.querySelector('[data-testid="wf-audio-translate-modal"]'));
    assert.ok(document.querySelector('.wf-video-tools-backdrop'));
    assert.ok(document.querySelector('.wf-video-tools-dialog.wf-atrans-card'));
    const sourceSel = document.querySelector('[data-testid="wf-audio-translate-source"]');
    const targetSel = document.querySelector('[data-testid="wf-audio-translate-target"]');
    const srtBtn = document.querySelector('[data-testid="wf-audio-translate-fmt-srt"]');
    await act(async () => {
      sourceSel.value = 'zh';
      sourceSel.dispatchEvent(new window.Event('change', { bubbles: true }));
      targetSel.value = 'ja';
      targetSel.dispatchEvent(new window.Event('change', { bubbles: true }));
      srtBtn.click();
    });
    await act(async () => {
      document.querySelector('[data-testid="wf-audio-translate-confirm"]').click();
    });
    assert.deepEqual(confirmed, [{ sourceLanguage: 'zh', targetLanguage: 'ja', format: 'srt' }]);

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(closed, 1);
  });

  it('useAudioNodeTools exposes distinct icons, 3 transcribe items, 3 stems items, voice clone gating, lip sync, and translate', async () => {
    dom = installDom();
    const useAudioNodeTools = await loadUseAudioNodeTools('zh');
    let latest = null;
    const Harness = ({ catalog }) => {
      latest = useAudioNodeTools({
        nodeId: 'aud_1',
        materialType: 'audio',
        nodeData: { materialType: 'audio', status: 'ready', audioPath: '/ws/sample.wav' },
        workspaceId: 'ws_1',
        getCurrentWorkspaceId: () => 'ws_1',
        catalog,
        mediaUrl: '/media/sample.wav',
        previewUrl: '/media/sample.wav',
        label: '口播.wav',
        nodeWidth: 260,
        executionStatus: 'success',
        status: 'ready',
        isOffline: false,
        isGenerating: false,
        saveFileAction: { key: 'save', section: 'secondary', title: '保存' },
        chatAction: { key: 'chat', section: 'secondary', title: '添加到会话' },
        onOpenLipSync: () => {},
        applyCanvasInputMutation: () => ({ status: 'allowed' }),
        setNodes: () => {},
      });
      return null;
    };

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Harness, { catalog: VOICE_CLONE_CATALOG }));
    });
    const keys = latest.pillActions.map((a) => a.key);
    assert.deepEqual(keys, ['audio-transcribe', 'audio-stems', 'audio-voice-clone', 'audio-lip-sync', 'audio-translate', 'save', 'chat']);
    assert.equal(latest.pillActions[0].menuItems.length, 3);
    assert.equal(latest.pillActions[1].menuItems.length, 3);
    assert.equal(latest.pillActions[2].disabled, false);
    const primaryIconNames = latest.pillActions.slice(0, 5).map((a) => a.icon?.name);
    assert.equal(new Set(primaryIconNames).size, 5, 'all 5 audio pill actions should have distinct icons');

    await act(async () => {
      root.render(React.createElement(Harness, { catalog: { source: 'omnimux', text: [], image: [], video: [], audio: [], models: [] } }));
    });
    const voiceCloneAction = latest.pillActions.find((a) => a.key === 'audio-voice-clone');
    assert.equal(voiceCloneAction.disabled, true);
  });

  it('MediaCardBody keeps onRetry enabled for audio_separate_stems failed cards', () => {
    const mediaCardSrc = readFileSync(
      join(here, '../MaterialNode/CardBody/MediaCardBody.tsx'),
      'utf8',
    );
    assert.match(mediaCardSrc, /AUDIO_SEPARATE_STEMS_ORIGIN/);
    assert.match(mediaCardSrc, /nodeData\.origin !== AUDIO_SEPARATE_STEMS_ORIGIN/);
  });
});
