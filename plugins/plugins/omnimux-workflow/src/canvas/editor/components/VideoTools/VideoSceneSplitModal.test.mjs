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
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadModal(locale = 'zh', mockDetectImpl = 'async () => ({ ok: true, body: { data: { shots: [{ index: 1, startSeconds: 0, endSeconds: 2, durationSeconds: 2 }, { index: 2, startSeconds: 2, endSeconds: 4, durationSeconds: 2 }, { index: 3, startSeconds: 4, endSeconds: 6, durationSeconds: 2 }], durationSeconds: 6, width: 640, height: 360 } } })') {
  const dict = locale === 'en' ? en : zh;
  const entry = join(here, 'VideoSceneSplitModal.tsx');
  const i18nStub = `
    const dict = ${JSON.stringify(dict)};
    export const useT = () => (key) => dict[key] ?? key;
  `;
  const apiStub = `
    export const detectVideoScenes = (...args) => {
      globalThis.__detectCalls = globalThis.__detectCalls || [];
      globalThis.__detectCalls.push(args);
      return (${mockDetectImpl})(...args);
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
        name: 'split-modal-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /bridge\/apiClient/ }, () => ({ path: 'api', namespace: 'stub' }));
          build.onResolve({ filter: /canvasDismissLayer/ }, () => ({ path: 'dismiss', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: 'export const AlertCircle = () => null; export const Loader2 = () => null; export const RefreshCw = () => null; export const X = () => null;',
                loader: 'js',
              };
            }
            if (args.path === 'i18n') return { contents: i18nStub, loader: 'js' };
            if (args.path === 'api') return { contents: apiStub, loader: 'js' };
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
  return mod.exports.VideoSceneSplitModal;
}

describe('VideoSceneSplitModal', () => {
  let dom;
  let root;

  afterEach(() => {
    delete globalThis.__detectCalls;
    delete globalThis.__pendingResolvers;
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('auto-detects shots, merges adjacent shot, toggles keepAudio, re-detects on sensitivity change, and submits', async () => {
    dom = installDom();
    const VideoSceneSplitModal = await loadModal('zh');
    const submitted = [];
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: true,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: '/a.mp4',
        label: '测试视频.mp4',
        durationSeconds: 6,
        onConfirm: (segs, keepAudio) => submitted.push({ segs, keepAudio }),
        onClose: () => {},
      }));
    });
    await act(async () => { await Promise.resolve(); });

    assert.equal(document.querySelectorAll('[data-testid="wf-vsplit-item"]').length, 3);
    // Merge shot 2 into shot 1 -> 2 shots left (0-4s, 4-6s)
    await act(async () => {
      const mergeBtn = document.querySelectorAll('[data-testid="wf-vsplit-item"]')[1].querySelector('button');
      mergeBtn.click();
    });
    assert.equal(document.querySelectorAll('[data-testid="wf-vsplit-item"]').length, 2);

    // Toggle keepAudio off and submit
    await act(async () => {
      document.querySelector('.wf-vsplit-switch-row input[type="checkbox"]').click();
    });
    await act(async () => {
      document.querySelector('[data-testid="wf-vsplit-confirm-btn"]').click();
    });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].keepAudio, false);
    assert.deepEqual(submitted[0].segs.map((s) => [s.startSeconds, s.endSeconds]), [[0, 4], [4, 6]]);

    // Clicking high sensitivity triggers re-detection with sensitivity='high'
    await act(async () => {
      const highBtn = Array.from(document.querySelectorAll('.wf-vsplit-seg-btn')).find((b) => b.textContent === '灵敏');
      highBtn.click();
    });
    assert.equal(globalThis.__detectCalls.at(-1)[1].sensitivity, 'high');
  });

  it('shows localized English over-20-clips error, guards backdrop drag-out, and restores focus', async () => {
    dom = installDom();
    const opener = document.getElementById('opener');
    opener.focus();
    const many = Array.from({ length: 22 }, (_, i) => ({ index: i + 1, startSeconds: i, endSeconds: i + 1, durationSeconds: 1 }));
    const VideoSceneSplitModal = await loadModal(
      'en',
      `async () => ({ ok: true, body: { data: { shots: ${JSON.stringify(many)}, durationSeconds: 22 } } })`,
    );
    let closed = 0;
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: true,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: '/a.mp4',
        durationSeconds: 22,
        onConfirm: () => {},
        onClose: () => { closed += 1; },
      }));
    });
    await act(async () => { await Promise.resolve(); });

    const alertText = document.querySelector('[data-testid="wf-vsplit-alert"]')?.textContent ?? '';
    assert.equal(alertText, en['videoSceneSplit.err.tooManyClips']);
    assert.equal(/[\u4e00-\u9fff]/.test(alertText), false);
    assert.equal(document.querySelector('[data-testid="wf-vsplit-confirm-btn"]').disabled, true);

    const dialog = document.querySelector('[role="dialog"]');
    const backdrop = document.querySelector('.wf-video-tools-backdrop');
    await act(async () => {
      dialog.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closed, 0);

    await act(async () => {
      backdrop.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(closed, 1);

    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: false,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: '/a.mp4',
        onConfirm: () => {},
        onClose: () => {},
      }));
    });
    assert.equal(document.activeElement, opener);
  });

  it('preserves unchecked selection across merge and rejects remote videoPath locally', async () => {
    dom = installDom();
    const VideoSceneSplitModal = await loadModal('zh');
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: true,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: '/a.mp4',
        durationSeconds: 6,
        onConfirm: () => {},
        onClose: () => {},
      }));
    });
    await act(async () => { await Promise.resolve(); });

    // Uncheck shot 1, then merge shot 3 into shot 2 -> shot 1 stays unchecked, merged shot 2 stays checked
    const checkboxesBefore = document.querySelectorAll('[data-testid="wf-vsplit-item"] input[type="checkbox"]');
    await act(async () => { checkboxesBefore[0].click(); });
    await act(async () => {
      const mergeBtn = document.querySelectorAll('[data-testid="wf-vsplit-item"]')[2].querySelector('button');
      mergeBtn.click();
    });
    const checkboxesAfter = document.querySelectorAll('[data-testid="wf-vsplit-item"] input[type="checkbox"]');
    assert.equal(checkboxesAfter.length, 2);
    assert.equal(checkboxesAfter[0].checked, false);
    assert.equal(checkboxesAfter[1].checked, true);

    // Remote URL fails immediately without invoking detectVideoScenes
    const callsBefore = (globalThis.__detectCalls ?? []).length;
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: false,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: 'https://example.com/v.mp4',
        onConfirm: () => {},
        onClose: () => {},
      }));
    });
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: true,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: 'https://example.com/v.mp4',
        onConfirm: () => {},
        onClose: () => {},
      }));
    });
    await act(async () => { await Promise.resolve(); });
    assert.equal((globalThis.__detectCalls ?? []).length, callsBefore);
    assert.equal(document.querySelector('[data-testid="wf-vsplit-error"]')?.textContent, zh['videoSceneSplit.noVideo']);
  });

  it('aborts stale detection responses, closes on workspace switch, triggers detect when workspace resolves, and localizes server errors in English', async () => {
    dom = installDom();
    globalThis.__pendingResolvers = [];
    const VideoSceneSplitModal = await loadModal(
      'en',
      `(wsId, payload, signal) => new Promise((resolve) => {
        globalThis.__pendingResolvers.push({ sensitivity: payload.sensitivity, signal, resolve });
      })`,
    );
    let closed = 0;
    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: true,
        workspaceId: null,
        nodeId: 'v1',
        videoPath: '/a.mp4',
        durationSeconds: 6,
        onConfirm: () => {},
        onClose: () => { closed += 1; },
      }));
    });
    assert.equal(document.querySelector('[data-testid="wf-vsplit-error"]')?.textContent, en['videoSceneSplit.noWorkspace']);

    // Resolving workspaceId from null -> ws_1 triggers initial auto-detect
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: true,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: '/a.mp4',
        durationSeconds: 6,
        onConfirm: () => {},
        onClose: () => { closed += 1; },
      }));
    });
    assert.equal(globalThis.__detectCalls.length, 1);
    const firstCall = globalThis.__detectCalls[0];
    const firstSignal = firstCall[2];
    assert.equal(firstSignal.aborted, false);

    // Triggering re-detect aborts the first request and ignores its stale response
    await act(async () => {
      const highBtn = Array.from(document.querySelectorAll('.wf-vsplit-seg-btn')).find((b) => b.textContent === 'High');
      highBtn.click();
    });
    assert.equal(globalThis.__detectCalls.length, 2);
    assert.equal(firstSignal.aborted, true);

    const secondSignal = globalThis.__detectCalls[1][2];
    assert.equal(secondSignal.aborted, false);
    // Resolving the aborted first request must be ignored
    await act(async () => {
      globalThis.__pendingResolvers[0].resolve({
        ok: true,
        body: { data: { shots: [{ index: 1, startSeconds: 0, endSeconds: 6, durationSeconds: 6 }], durationSeconds: 6 } },
      });
      await Promise.resolve();
    });
    assert.ok(document.querySelector('[data-testid="wf-vsplit-loading"]'));
    assert.equal(document.querySelectorAll('[data-testid="wf-vsplit-item"]').length, 0);

    // Switching workspaceId while open closes modal and aborts active request
    await act(async () => {
      root.render(React.createElement(VideoSceneSplitModal, {
        open: true,
        workspaceId: 'ws_2',
        nodeId: 'v1',
        videoPath: '/a.mp4',
        durationSeconds: 6,
        onConfirm: () => {},
        onClose: () => { closed += 1; },
      }));
    });
    assert.equal(secondSignal.aborted, true);
    assert.equal(closed, 1);

    // Host Chinese message must never leak in English locale; known error code maps via i18n
    const ErrorModal = await loadModal(
      'en',
      `async () => ({ ok: false, body: { error: 'ffmpeg-missing', message: '未检测到 FFmpeg' } })`,
    );
    await act(async () => {
      root.render(React.createElement(ErrorModal, {
        open: true,
        workspaceId: 'ws_1',
        nodeId: 'v1',
        videoPath: '/a.mp4',
        durationSeconds: 6,
        onConfirm: () => {},
        onClose: () => {},
      }));
    });
    await act(async () => { await Promise.resolve(); });
    const errText = document.querySelector('[data-testid="wf-vsplit-error"]')?.textContent ?? '';
    assert.equal(errText, en['videoSceneSplit.errCode.ffmpegMissing']);
    assert.equal(/[\u4e00-\u9fff]/.test(errText), false);
    assert.equal(globalThis.__pendingResolvers.length, 2);
  });

  it('uses light-mode safe segmented control tokens without bare hex/rgba and symmetrical zh/en i18n', () => {
    const start = cssSrc.indexOf('/* ==================== 视频按镜头自动拆段弹窗 (VideoSceneSplitModal) ==================== */');
    assert.ok(start >= 0);
    const section = cssSrc.slice(start);
    assert.match(section, /\.wf-vsplit-segmented\s*\{[^}]*--dsw-alias-bg-module-platform/s);
    assert.match(section, /\.wf-vsplit-seg-btn--active\s*\{[^}]*border-color:\s*var\(--dsw-alias-border-l2\)/s);
    assert.match(section, /\.wf-vsplit-btn--primary:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--omnimux-accent-hover/s);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(section), false);
    assert.equal(/\brgba?\(/.test(section), false);
    assert.match(section, /@media \(max-width: 480px\)/);

    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('videoSceneSplit.'));
    assert.ok(zhKeys.length >= 28);
    for (const key of zhKeys) {
      assert.ok(key in en, `missing en key ${key}`);
      assert.equal(zh[key].includes('\u00b7'), false);
      assert.equal(en[key].includes('\u00b7'), false);
    }
  });
});
