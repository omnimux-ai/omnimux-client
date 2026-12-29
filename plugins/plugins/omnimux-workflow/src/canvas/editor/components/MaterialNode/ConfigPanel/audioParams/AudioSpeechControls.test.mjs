import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { zh, en } from '../../../../../i18n/domains/toolbarAndPills.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../../../..');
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

async function loadAudioSpeechControls(locale = 'zh') {
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'AudioSpeechControls.tsx');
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
        name: 'audio-speech-controls-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /CfgPopoverShell/ }, () => ({ path: 'popover', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: 'export const ChevronDown = () => null; export const Gauge = () => null; export const Music = () => null; export const Sparkles = () => null;',
                loader: 'js',
              };
            }
            if (args.path === 'i18n') {
              return {
                contents: `const dict = ${JSON.stringify(dict)}; export const useT = () => (key) => dict[key] ?? key;`,
                loader: 'js',
              };
            }
            return {
              contents: `
                import React from 'react';
                export function CfgPopoverShell({ isOpen, children, ariaLabel, className }) {
                  if (!isOpen) return null;
                  return React.createElement('div', { role: 'dialog', 'aria-label': ariaLabel, className }, children);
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
  return mod.exports.AudioSpeechControls;
}

describe('AudioSpeechControls', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('returns null when no speech controls are declared', async () => {
    dom = installDom();
    const AudioSpeechControls = await loadAudioSpeechControls('zh');
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(AudioSpeechControls, {
        params: {
          model: 'plain-tts',
          operation: 'text_to_speech',
          operationLabel: '文本转语音',
          effectiveOperations: [],
          showModeUi: false,
          schema: {},
          duration: 60,
          hasVoiceOptions: false,
          instrumental: false,
          hasInstrumentalSupport: false,
        },
        onParamChange: () => {},
      }));
    });
    assert.equal(document.querySelector('[data-testid="wf-audio-speech-controls"]'), null);
  });

  it('renders instrumental toggle for suno and fires onParamChange', async () => {
    dom = installDom();
    const AudioSpeechControls = await loadAudioSpeechControls('zh');
    const calls = [];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(AudioSpeechControls, {
        params: {
          model: 'suno',
          operation: 'text_to_music',
          operationLabel: 'AI 音乐生成',
          effectiveOperations: [],
          showModeUi: false,
          schema: {},
          duration: 60,
          hasVoiceOptions: false,
          instrumental: false,
          hasInstrumentalSupport: true,
        },
        onParamChange: (key, value) => calls.push([key, value]),
      }));
    });
    const btn = document.querySelector('[data-testid="wf-audio-instrumental-toggle"]');
    assert.ok(btn);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
    assert.equal(document.querySelector('[data-testid="wf-audio-emotion-trigger"]'), null);
    await act(async () => { btn.click(); });
    assert.deepEqual(calls, [['instrumental', true]]);
  });

  it('renders speed and format selects without leaking emotion controls', async () => {
    dom = installDom();
    const AudioSpeechControls = await loadAudioSpeechControls('zh');
    const calls = [];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(AudioSpeechControls, {
        params: {
          model: 'seed-audio-1.0',
          operation: 'text_to_speech',
          operationLabel: '文本转语音',
          effectiveOperations: [],
          showModeUi: false,
          schema: {},
          duration: 60,
          hasVoiceOptions: true,
          instrumental: false,
          hasInstrumentalSupport: false,
          hasSpeedSupport: true,
          speed: 1.0,
          speedRange: { min: 0.5, max: 2.0 },
          outputFormat: 'mp3',
          formatWriteKey: 'format',
          formatOptions: [
            { value: 'mp3', label: 'MP3' },
            { value: 'wav', label: 'WAV' },
          ],
        },
        onParamChange: (key, value) => calls.push([key, value]),
      }));
    });
    const speedSel = document.querySelector('[data-testid="wf-audio-speed-select"]');
    const formatSel = document.querySelector('[data-testid="wf-audio-format-select"]');
    assert.ok(speedSel);
    assert.ok(formatSel);
    assert.equal(document.querySelector('[data-testid="wf-audio-emotion-trigger"]'), null);

    await act(async () => {
      speedSel.value = '1.5';
      speedSel.dispatchEvent(new window.Event('change', { bubbles: true }));
      formatSel.value = 'wav';
      formatSel.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.deepEqual(calls, [['speed', 1.5], ['format', 'wav']]);
  });

  it('renders emotion trigger and popover sliders only when hasEmotionControls is true, and supports reset', async () => {
    dom = installDom();
    const AudioSpeechControls = await loadAudioSpeechControls('zh');
    const calls = [];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(AudioSpeechControls, {
        params: {
          model: 'indextts-2',
          operation: 'voice_clone',
          operationLabel: '声音克隆',
          effectiveOperations: [],
          showModeUi: false,
          schema: {},
          duration: 60,
          hasVoiceOptions: false,
          instrumental: false,
          hasInstrumentalSupport: false,
          hasEmotionControls: true,
          emoHappy: 0.6,
        },
        onParamChange: (key, value) => calls.push([key, value]),
      }));
    });
    const trigger = document.querySelector('[data-testid="wf-audio-emotion-trigger"]');
    assert.ok(trigger);
    assert.match(trigger.textContent, /0\.6/);
    assert.equal(document.querySelector('[data-testid="wf-audio-emotion-popover"]'), null);

    await act(async () => { trigger.click(); });
    assert.ok(document.querySelector('[data-testid="wf-audio-emotion-popover"]'));
    assert.ok(document.querySelector('[data-testid="wf-audio-emo_happy"]'));
    assert.ok(document.querySelector('[data-testid="wf-audio-emo_sad"]'));
    assert.ok(document.querySelector('[data-testid="wf-audio-emo_angry"]'));

    await act(async () => {
      document.querySelector('[data-testid="wf-audio-emotion-reset"]').click();
    });
    assert.deepEqual(calls, [
      ['emo_happy', undefined],
      ['emo_sad', undefined],
      ['emo_angry', undefined],
    ]);
  });
});
