import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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

const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');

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

async function loadBar() {
  const entry = join(here, 'VideoMattingBar.tsx');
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
        name: 'matting-bar-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: [
                  'export const ArrowUp = () => null;',
                  'export const ScanFace = () => null;',
                  'export const SlidersHorizontal = () => null;',
                  'export const Volume2 = () => null;',
                  'export const VolumeX = () => null;',
                  'export const X = () => null;',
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
  return mod.exports.VideoMattingBar;
}

function findSliderInput(labelText) {
  const labels = [...document.querySelectorAll('label')];
  const matched = labels.find((el) => el.textContent?.includes(labelText));
  const input = matched?.querySelector('input[type="range"]');
  assert.ok(input, `missing range input for label "${labelText}"`);
  return input;
}

function fireInputChange(input, value) {
  // React 19 + JSDOM range/color inputs do not consistently fire synthetic onChange via prototype setter;
  // invoke the bound React handler directly to exercise controlled state updates.
  const reactPropsKey = Object.keys(input).find((k) => k.startsWith('__reactProps$'));
  assert.ok(reactPropsKey, 'missing react props on input');
  input[reactPropsKey].onChange({ target: { value } });
}

describe('VideoMattingBar', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('uses real i18n & dismiss layer, covers all 11 parameters, and maintains consistent a11y semantics', async () => {
    dom = installDom();
    const VideoMattingBar = await loadBar();
    const submitted = [];
    let cancelled = 0;

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(VideoMattingBar, {
        onConfirm: (d) => submitted.push(d),
        onCancel: () => { cancelled += 1; },
      }));
    });

    const region = document.querySelector('[data-video-matting-bar="true"]');
    assert.ok(region);
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.getAttribute('aria-label'), '智能抠像');
    assert.equal(document.querySelector('.wf-video-tools-backdrop'), null);
    assert.equal(document.querySelector('[data-matting-drawer="true"]'), null);
    assert.ok(region.textContent.includes('输出 WebM'));

    const tuneBtn = document.querySelector('[data-matting-tune="true"]');
    assert.equal(tuneBtn.getAttribute('aria-expanded'), 'false');
    const drawerRef = tuneBtn.getAttribute('aria-controls');
    assert.ok(drawerRef);

    // 音频切换按钮：aria-label 与 title 恒定且与 aria-pressed 一致（不反转语义）
    const audioBtn = document.querySelector('[data-matting-audio="true"]');
    assert.equal(audioBtn.getAttribute('aria-label'), '保留原音轨');
    assert.equal(audioBtn.getAttribute('title'), '保留原音轨');
    assert.equal(audioBtn.getAttribute('aria-pressed'), 'true');

    // 展开精调行，测试 portrait mode + color background + edgeBlur
    await act(async () => {
      tuneBtn.click();
    });
    const drawer = document.getElementById(drawerRef);
    assert.ok(drawer);
    assert.equal(tuneBtn.getAttribute('aria-expanded'), 'true');

    await act(async () => {
      document.querySelector('[data-matting-mode="quality"]').click();
      document.querySelector('[data-matting-bg="color"]').click();
    });
    assert.ok(region.textContent.includes('输出 MP4'));
    assert.equal(document.querySelector('[aria-label="背景色"]')?.getAttribute('role'), 'group');

    await act(async () => {
      fireInputChange(document.querySelector('[aria-label="自定义背景色"]'), '#2563EB');
      fireInputChange(document.querySelector('[data-matting-edge-blur="true"]'), '3.5');
      audioBtn.click();
    });
    assert.equal(audioBtn.getAttribute('aria-label'), '保留原音轨');
    assert.equal(audioBtn.getAttribute('title'), '保留原音轨');
    assert.equal(audioBtn.getAttribute('aria-pressed'), 'false');

    await act(async () => {
      document.querySelector('[data-matting-confirm="true"]').click();
    });

    assert.equal(submitted.length, 1);
    assert.deepEqual(submitted[0], {
      engine: 'portrait',
      mode: 'quality',
      background: 'color',
      backgroundColor: '#2563eb',
      blurAmount: 12,
      edgeBlur: 3.5,
      keyColor: '#00b140',
      similarity: 0.15,
      blend: 0.08,
      despill: true,
      keepAudio: false,
    });

    // 切换绿幕 + 虚化背景 + 抠除色 + 色容差 + 边缘融合 + 溢色抑制 + 虚化强度
    await act(async () => {
      document.querySelector('[data-matting-engine="chroma"]').click();
      document.querySelector('[data-matting-bg="blur"]').click();
    });
    assert.equal(document.querySelector('[aria-label="抠除色"]')?.getAttribute('role'), 'group');

    await act(async () => {
      fireInputChange(document.querySelector('[aria-label="自定义抠除色"]'), '#0047BB');
      fireInputChange(document.querySelector('[data-matting-similarity="true"]'), '0.28');
      fireInputChange(findSliderInput('边缘融合'), '0.16');
      fireInputChange(findSliderInput('虚化强度'), '24');
      document.querySelector('[data-matting-despill="true"]').click();
    });
    await act(async () => {
      document.querySelector('[data-matting-confirm="true"]').click();
    });

    assert.equal(submitted.length, 2);
    assert.equal(submitted[1].engine, 'chroma');
    assert.equal(submitted[1].background, 'blur');
    assert.equal(submitted[1].keyColor, '#0047bb');
    assert.equal(submitted[1].similarity, 0.28);
    assert.equal(submitted[1].blend, 0.16);
    assert.equal(submitted[1].blurAmount, 24);
    assert.equal(submitted[1].despill, false);

    // 收起精调行、点击 X 取消与真实 canvasDismissLayer Esc 退栈
    await act(async () => { tuneBtn.click(); });
    assert.equal(document.querySelector('[data-matting-drawer="true"]'), null);
    assert.equal(tuneBtn.getAttribute('aria-expanded'), 'false');

    await act(async () => {
      document.querySelector('[aria-label="取消"]').click();
    });
    assert.equal(cancelled, 1);

    await act(async () => {
      window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    assert.equal(cancelled, 2);
  });

  it('retires legacy VideoMattingModal and keeps CSS free of raw hex or middots', () => {
    assert.equal(existsSync(join(here, 'VideoMattingModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoMattingModal'), false);
    assert.equal(materialNodeSrc.includes('VideoMattingBar'), true);

    const start = cssSrc.indexOf('/* 视频智能抠像内联条');
    assert.ok(start >= 0, 'missing matting bar css section');
    const end = cssSrc.indexOf('/* 多语种配音翻配两步式弹窗', start);
    const block = cssSrc.slice(start, end > start ? end : start + 4000);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
    assert.equal(/rgba?\(/.test(block), false);
    assert.equal(block.includes('·'), false);
  });
});
