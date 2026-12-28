import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const cssPath = join(pkgRoot, 'src/canvas/theme/videoTools.css');
const cssSrc = readFileSync(cssPath, 'utf8');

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

async function loadModal() {
  const entry = join(here, 'VideoRetimeModal.tsx');
  const i18nStub = `
    export const useT = () => (key) => ({
      'videoRetime.title': '变速慢放',
      'videoRetime.desc': '在本地调整视频播放速度并生成新的视频节点',
      'videoRetime.sourceBadge': '源视频',
      'videoRetime.sourceFallback': '视频片段',
      'videoRetime.speedLabel': '倍速',
      'videoRetime.customSpeedLabel': '自定义倍速',
      'videoRetime.modeLabel': '帧处理方式',
      'videoRetime.mode.smooth': '平滑补帧',
      'videoRetime.mode.even': '标准抽帧',
      'videoRetime.modeHint.slow': '慢放默认平滑补帧',
      'videoRetime.modeHint.fast': '加速默认标准抽帧',
      'videoRetime.modeHint.manual': '已手动选择',
      'videoRetime.keepAudioLabel': '保留音频并同步变速',
      'videoRetime.confirm': '开始变速',
      'videoRetime.cancel': '取消',
      'videoRetime.err.invalidSpeed': '倍速需在 0.25x 到 4x 之间',
      'videoRetime.err.noop': '倍速为 1x 时无需处理，请调整到其他倍速',
      'videoRetime.err.tooShort': '预计输出时长低于 0.05s 下限，请降低倍速',
      'videoRetime.err.tooLong': '预计输出时长超过 600s 上限，请提高倍速',
      'videoRetime.err.tooManyFrames': '预计输出超过 18000 帧上限，请提高倍速',
    }[key] ?? key);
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
        name: 'retime-modal-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onResolve({ filter: /canvasDismissLayer/ }, () => ({ path: 'dismiss', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') return { contents: 'export const X = () => null;', loader: 'js' };
            if (args.path === 'i18n') return { contents: i18nStub, loader: 'js' };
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
  return mod.exports.VideoRetimeModal;
}

describe('VideoRetimeModal', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('switches mode automatically on preset change, honors manual override, and submits draft', async () => {
    dom = installDom();
    const VideoRetimeModal = await loadModal();
    const submitted = [];
    const container = document.getElementById('root');
    root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(VideoRetimeModal, {
        open: true,
        label: '街景镜头.mp4',
        durationSeconds: 4,
        width: 1280,
        height: 720,
        onConfirm: (d) => submitted.push(d),
        onClose: () => {},
      }));
    });

    assert.equal(document.querySelector('[data-testid="wf-video-retime-duration"]').textContent, '1280 × 720  4.0s → 8.0s');
    const tabs = () => Array.from(document.querySelectorAll('[role="tab"]'));
    assert.equal(tabs()[0].getAttribute('aria-selected'), 'true');

    const preset2x = Array.from(document.querySelectorAll('.wf-video-retime-preset')).find((b) => b.textContent === '2x');
    await act(async () => { preset2x.click(); });
    assert.equal(tabs()[1].getAttribute('aria-selected'), 'true');
    assert.equal(document.querySelector('[data-testid="wf-video-retime-duration"]').textContent, '1280 × 720  4.0s → 2.0s');

    // Manual override stays sticky when switching speed again.
    await act(async () => { tabs()[0].click(); });
    const preset3x = Array.from(document.querySelectorAll('.wf-video-retime-preset')).find((b) => b.textContent === '3x');
    await act(async () => { preset3x.click(); });
    assert.equal(tabs()[0].getAttribute('aria-selected'), 'true');

    await act(async () => {
      document.querySelector('[data-testid="wf-video-retime-submit"]').click();
    });
    assert.deepEqual(submitted, [{ speed: 3, mode: 'smooth', keepAudio: true }]);
  });

  it('disables submit when projected duration exceeds 600s and closes on Escape', async () => {
    dom = installDom();
    const VideoRetimeModal = await loadModal();
    let closed = 0;
    root = createRoot(document.getElementById('root'));

    await act(async () => {
      root.render(React.createElement(VideoRetimeModal, {
        open: true,
        label: '长镜头.mp4',
        durationSeconds: 300,
        onConfirm: () => {},
        onClose: () => { closed += 1; },
      }));
    });

    const preset025 = Array.from(document.querySelectorAll('.wf-video-retime-preset')).find((b) => b.textContent === '0.25x');
    await act(async () => { preset025.click(); });
    assert.equal(document.querySelector('[data-testid="wf-video-retime-submit"]').disabled, true);
    assert.ok(document.querySelector('[data-testid="wf-video-retime-alert"]').textContent.includes('600s'));

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
    });
    assert.equal(closed, 1);
  });

  it('videoTools.css retime section uses opaque border-box styling and real accent tokens', () => {
    const start = cssSrc.indexOf('/* ==================== 视频变速慢放弹窗 (VideoRetimeModal) ==================== */');
    assert.ok(start >= 0, 'missing VideoRetimeModal CSS section');
    const slice = cssSrc.slice(start);
    assert.match(slice, /\.wf-video-retime-num-input[\s\S]*?box-sizing:\s*border-box/);
    assert.match(slice, /\.wf-video-retime-dialog[\s\S]*?background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base,\s*Canvas\)\)/);
    assert.match(slice, /--omnimux-accent-container/);
    assert.match(slice, /--omnimux-accent-on-container/);
    assert.doesNotMatch(slice, /--omnimux-accent-soft|--omnimux-accent-text/);
    assert.doesNotMatch(slice, /#[0-9a-fA-F]{3,8}\b/);
    assert.doesNotMatch(slice, /rgba?\(/i);
    assert.doesNotMatch(slice, /backdrop-filter/i);
    assert.equal(slice.includes('·'), false);
  });
});
