/**
 * Interactive JSDOM and CSS contract tests for VideoDubbingModal
 * (Phase 1 de-bordered tonal language matrix, CustomSelect dropdowns,
 * accessible role="switch" BGM toggle, and floating bar optical polish).
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_ROOT = join(here, '..');
const pluginRequire = createRequire(join(WORKFLOW_ROOT, 'package.json'));
const { JSDOM } = pluginRequire('jsdom');
const esbuild = pluginRequire('esbuild');

const readRel = (rel) => readFileSync(join(WORKFLOW_ROOT, rel), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true, writable: true });
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.HTMLInputElement = window.HTMLInputElement;
  globalThis.HTMLTextAreaElement = window.HTMLTextAreaElement;
  globalThis.Element = window.Element;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;
  globalThis.PointerEvent = window.PointerEvent ?? window.MouseEvent;
  globalThis.KeyboardEvent = window.KeyboardEvent;
  globalThis.FocusEvent = window.FocusEvent;
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.requestAnimationFrame = window.requestAnimationFrame;
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return window;
}

async function bundleDubbingModule() {
  const tmpDir = mkdtempSync(join(tmpdir(), 'omnimux-dubbing-p1-'));
  const outfile = join(tmpDir, 'bundle.cjs');
  await esbuild.build({
    stdin: {
      contents: [
        `export { VideoDubbingModal } from './src/canvas/editor/components/VideoTools/VideoDubbingModal.tsx';`,
        `export { DUBBING_LANGUAGES, DUBBING_MAX_LANGUAGES } from './src/shared/videoTools/videoDubbingContract.ts';`,
        `export { setLocale } from './src/canvas/i18n/index.ts';`,
      ].join('\n'),
      resolveDir: WORKFLOW_ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    outfile,
    logLevel: 'silent',
    plugins: [{
      name: 'dubbing-p1-stubs',
      setup(build) {
        build.onResolve({ filter: /^lucide-react$/ }, (args) => ({ path: args.path, namespace: 'stub-icons' }));
        build.onResolve({ filter: /^react(-dom(\/client)?|\/jsx-runtime)?$/ }, (args) => ({ path: args.path, namespace: 'stub-react' }));
        build.onLoad({ filter: /./, namespace: 'stub-icons' }, () => ({
          contents: [
            `const React = require('react');`,
            `const icon = (name) => function StubIcon(props) { return React.createElement('span', { 'data-icon': name, className: props.className, 'aria-hidden': props['aria-hidden'] }); };`,
            `export const Check = icon('Check');`,
            `export const ChevronDown = icon('ChevronDown');`,
            `export const Loader2 = icon('Loader2');`,
            `export const X = icon('X');`,
          ].join('\n'),
          loader: 'js',
        }));
        build.onLoad({ filter: /./, namespace: 'stub-react' }, (args) => {
          if (args.path === 'react') return { contents: 'module.exports = globalThis.__wfDubDeps.react;', loader: 'js' };
          if (args.path === 'react-dom') return { contents: 'module.exports = globalThis.__wfDubDeps.reactDom;', loader: 'js' };
          if (args.path === 'react-dom/client') return { contents: 'module.exports = globalThis.__wfDubDeps.reactDomClient;', loader: 'js' };
          return { contents: 'module.exports = globalThis.__wfDubDeps.jsxRuntime;', loader: 'js' };
        });
      },
    }],
  });
  return { tmpDir, outfile };
}

const SAMPLE_VOICE_SELECTION = {
  preferredMode: 'clone',
  cloneModels: [
    {
      modelId: 'clone-model-a',
      label: 'Clone Voice A',
      mode: 'clone',
      requiresReferenceAudio: true,
      voiceOptions: [],
      routing: { mode: 'gateway', groupId: 'grp-clone-a' },
    },
    {
      modelId: 'clone-model-b',
      label: 'Clone Voice B',
      mode: 'clone',
      requiresReferenceAudio: true,
      voiceOptions: [],
      routing: { mode: 'gateway', groupId: 'grp-clone-b' },
    },
  ],
  ttsModels: [
    {
      modelId: 'tts-model-a',
      label: 'TTS Studio A',
      mode: 'tts',
      requiresReferenceAudio: false,
      voiceOptions: [
        { value: 'alloy', label: 'Alloy' },
        { value: 'nova', label: 'Nova' },
      ],
      routing: { mode: 'gateway', groupId: 'grp-tts-a' },
    },
  ],
  defaultClone: {
    modelId: 'clone-model-a',
    label: 'Clone Voice A',
    mode: 'clone',
    requiresReferenceAudio: true,
    voiceOptions: [],
    routing: { mode: 'gateway', groupId: 'grp-clone-a' },
  },
  defaultTts: {
    modelId: 'tts-model-a',
    label: 'TTS Studio A',
    mode: 'tts',
    requiresReferenceAudio: false,
    voiceOptions: [
      { value: 'alloy', label: 'Alloy' },
      { value: 'nova', label: 'Nova' },
    ],
    routing: { mode: 'gateway', groupId: 'grp-tts-a' },
  },
};

test('VideoDubbingModal replaces native select/checkbox with CustomSelect and role=switch and completes Step 1 to Step 2 render', async () => {
  const window = installDom();
  const React = pluginRequire('react');
  const ReactDom = pluginRequire('react-dom');
  const ReactDomClient = pluginRequire('react-dom/client');
  const JsxRuntime = pluginRequire('react/jsx-runtime');
  globalThis.__wfDubDeps = {
    react: React,
    reactDom: ReactDom,
    reactDomClient: ReactDomClient,
    jsxRuntime: JsxRuntime,
  };
  const { act } = React;
  const { tmpDir, outfile } = await bundleDubbingModule();
  const mod = createRequire(import.meta.url)(outfile);
  const { VideoDubbingModal, DUBBING_LANGUAGES, DUBBING_MAX_LANGUAGES, setLocale } = mod;

  const preparedCalls = [];
  const renderPayloads = [];
  let closeCount = 0;

  const container = window.document.getElementById('root');
  const root = ReactDomClient.createRoot(container);

  try {
    setLocale('zh');
    await act(async () => {
      root.render(React.createElement(VideoDubbingModal, {
        open: true,
        label: 'Demo clip',
        durationSeconds: 18.5,
        voiceSelection: SAMPLE_VOICE_SELECTION,
        onPrepare: async (params) => {
          preparedCalls.push(params);
          return {
            ok: true,
            data: {
              sourceText: '你好，欢迎使用画布。',
              detectedLanguage: 'zh',
              speechStartSeconds: 0.4,
              preserveBgm: params.preserveBgm,
              stemToken: 'stem-token-1',
              translations: {
                en: 'Hello, welcome to canvas.',
                ja: 'こんにちは、キャンバスへようこそ。',
              },
            },
          };
        },
        onConfirmRender: async (payload) => {
          renderPayloads.push(payload);
          return true;
        },
        onClose: () => { closeCount += 1; },
      }));
    });

    const dialog = window.document.body.querySelector('.wf-video-dub-dialog');
    assert.ok(dialog, 'Dialog must render');
    assert.equal(dialog.querySelectorAll('select').length, 0, 'Native <select> must be replaced by CustomSelect');
    assert.equal(dialog.querySelectorAll('input[type="checkbox"]').length, 0, 'Native checkbox must be replaced by pill switch');
    assert.equal(dialog.querySelectorAll('[data-dub-lang-code]').length, DUBBING_LANGUAGES.length);

    // Select 7 more languages (total 8 max) and confirm 9th is disabled
    const extraCodes = ['ja', 'ko', 'fr', 'de', 'es', 'pt', 'it'];
    for (const code of extraCodes) {
      await act(async () => {
        dialog.querySelector(`[data-dub-lang-code="${code}"]`).click();
      });
    }
    assert.equal(dialog.querySelectorAll('[data-dub-lang-code][aria-pressed="true"]').length, DUBBING_MAX_LANGUAGES);
    assert.equal(dialog.querySelector('[data-dub-lang-code="ru"]').disabled, true);

    // Deselect down to en + ja
    for (const code of ['ko', 'fr', 'de', 'es', 'pt', 'it']) {
      await act(async () => {
        dialog.querySelector(`[data-dub-lang-code="${code}"]`).click();
      });
    }
    assert.equal(dialog.querySelectorAll('[data-dub-lang-code][aria-pressed="true"]').length, 2);

    // Switch clone model via #wf-dub-model CustomSelect first
    const modelTrigger = dialog.querySelector('#wf-dub-model');
    assert.ok(modelTrigger, 'Model CustomSelect trigger must render');
    await act(async () => { modelTrigger.click(); });
    const cloneBOption = Array.from(window.document.body.querySelectorAll('[role="option"]')).find((el) => el.textContent.includes('Clone Voice B'));
    assert.ok(cloneBOption, 'Clone Voice B option must render');
    await act(async () => { cloneBOption.click(); });
    assert.match(modelTrigger.textContent, /Clone Voice B/);

    // Switch mode tab to standard TTS and select speaker voice via CustomSelect portal
    const ttsTab = Array.from(dialog.querySelectorAll('[role="tab"]')).find((el) => el.textContent.includes('标准音色'));
    assert.ok(ttsTab, 'TTS mode tab must exist');
    await act(async () => { ttsTab.click(); });

    const voiceTrigger = dialog.querySelector('#wf-dub-voice');
    assert.ok(voiceTrigger, 'Voice CustomSelect trigger must appear for TTS model');
    await act(async () => { voiceTrigger.click(); });

    const listbox = window.document.body.querySelector('.wf-custom-select-dropdown[role="listbox"]');
    assert.ok(listbox, 'CustomSelect portal listbox must mount');

    // Escape closes only the open dropdown, NOT the dubbing modal
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    assert.equal(window.document.body.querySelector('.wf-custom-select-dropdown[role="listbox"]'), null);
    assert.equal(closeCount, 0, 'Escape on open CustomSelect must not dismiss modal underneath');

    // Reopen voice CustomSelect and click backdrop via real pointerdown -> mousedown -> click sequence:
    // must close ONLY the dropdown and NOT dismiss the modal underneath (regression for race guard).
    const backdrop = window.document.body.querySelector('.wf-video-dub-backdrop');
    await act(async () => { voiceTrigger.click(); });
    assert.ok(window.document.body.querySelector('.wf-custom-select-dropdown[role="listbox"]'));
    await act(async () => {
      backdrop.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }));
    });
    assert.equal(window.document.body.querySelector('.wf-custom-select-dropdown[role="listbox"]'), null);
    assert.equal(closeCount, 0, 'Clicking backdrop with open CustomSelect must not dismiss modal');

    // Next direct backdrop click while dropdown is closed DOES close modal? Test after completing flow below.
    // Reopen voice CustomSelect and choose Nova
    await act(async () => { voiceTrigger.click(); });
    const novaOption = Array.from(window.document.body.querySelectorAll('[role="option"]')).find((el) => el.textContent.includes('Nova'));
    assert.ok(novaOption, 'Nova voice option must render in portal');
    await act(async () => { novaOption.click(); });
    assert.match(voiceTrigger.textContent, /Nova/);

    // Toggle BGM pill switch OFF via text label click, then back ON via switch
    const bgmSwitch = dialog.querySelector('[role="switch"]');
    assert.ok(bgmSwitch, 'Accessible role=switch must render');
    assert.equal(bgmSwitch.getAttribute('aria-checked'), 'true');
    assert.ok(dialog.querySelector('.wf-video-dub-slider'), 'BGM volume slider visible when switch is ON');

    await act(async () => { dialog.querySelector('#wf-dub-bgm-label').click(); });
    assert.equal(bgmSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(dialog.querySelector('.wf-video-dub-slider'), null, 'BGM slider hides when switch is OFF');

    await act(async () => { bgmSwitch.click(); });
    assert.equal(bgmSwitch.getAttribute('aria-checked'), 'true');
    assert.ok(dialog.querySelector('.wf-video-dub-slider'));

    // Drag-out from dialog to backdrop must NOT close modal
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closeCount, 0);

    // Clicking inside dialog after an outside-pointer dropdown dismiss clears stale suppression flag
    await act(async () => { voiceTrigger.click(); });
    await act(async () => {
      dialog.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
    assert.equal(window.document.body.querySelector('.wf-custom-select-dropdown[role="listbox"]'), null);
    assert.equal(closeCount, 0);

    // Step 1 -> Prepare -> Step 2 -> Render
    await act(async () => {
      dialog.querySelector('.wf-video-dub-btn--primary').click();
    });
    assert.equal(preparedCalls.length, 1);
    assert.deepEqual(preparedCalls[0], { targetLangs: ['en', 'ja'], preserveBgm: true });

    const textareas = dialog.querySelectorAll('textarea.wf-video-dub-textarea');
    assert.equal(textareas.length, 2, 'Step 2 must show 2 editable script textareas');

    await act(async () => {
      dialog.querySelector('.wf-video-dub-btn--primary').click();
    });
    assert.equal(renderPayloads.length, 1);
    assert.equal(renderPayloads[0].voiceMode, 'tts');
    assert.equal(renderPayloads[0].modelId, 'tts-model-a');
    assert.equal(renderPayloads[0].voice, 'nova');
    assert.equal(renderPayloads[0].preserveBgm, true);
    assert.equal(closeCount, 1);

    // Direct backdrop click when no dropdown is open closes modal immediately
    await act(async () => {
      backdrop.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }));
    });
    assert.equal(closeCount, 2);
  } finally {
    await act(async () => { root.unmount(); });
    delete globalThis.__wfDubDeps;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 1 dubbing modal and floating bar CSS satisfy tonal, switch, optical, and reduced-transparency invariants', () => {
  const videoToolsCss = readRel('src/canvas/theme/videoTools.css');
  assert.match(videoToolsCss, /\.wf-video-dub-lang-chip\s*\{[\s\S]*?border:\s*none;/);
  assert.match(videoToolsCss, /\.wf-video-dub-lang-chip--active\s*\{[\s\S]*?--omnimux-accent-container[\s\S]*?--omnimux-accent-on-container/);
  assert.match(videoToolsCss, /\.wf-video-dub-switch\s*\{[\s\S]*?corner-shape:\s*round;/);
  assert.match(videoToolsCss, /\.wf-video-dub-switch__thumb\s*\{[\s\S]*?--dsw-alias-switch-thumb/);
  assert.match(videoToolsCss, /\.wf-video-dub-switch--on\s*\.wf-video-dub-switch__thumb\s*\{[\s\S]*?translateX\(16px\)[\s\S]*?--omnimux-accent-on-solid/);

  const componentsCss = readRel('src/canvas/theme/components.css');
  assert.match(componentsCss, /@media \(prefers-reduced-transparency:\s*reduce\)\s*\{[\s\S]*?\.wf-floating-top-pill__group[\s\S]*?\.wf-floating-selection-bar[\s\S]*?backdrop-filter:\s*none;/);
  assert.match(componentsCss, /\.wf-floating-top-pill__btn:has\(> svg \+ span\)\s*\{\s*padding:\s*4px 10px 4px 8px;/);
  assert.match(componentsCss, /\.wf-floating-selection-bar__btn:has\(> svg \+ span\)\s*\{\s*padding:\s*4px 10px 4px 8px;/);
  assert.match(componentsCss, /\.wf-floating-top-pill__btn:active:not\(:disabled\)\s*\{[\s\S]*?--omnimux-motion-press-scale/);
  assert.match(componentsCss, /\.wf-floating-selection-bar__btn:active:not\(:disabled\)\s*\{[\s\S]*?--omnimux-motion-press-scale/);
});
