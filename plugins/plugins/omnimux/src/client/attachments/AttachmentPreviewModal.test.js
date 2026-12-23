import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = require('react');
const { JSDOM } = require('jsdom');

async function loadAttachmentPreviewModal() {
  const output = await require('esbuild').build({
    entryPoints: [join(here, 'AttachmentPreviewModal.tsx')],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(
    mod,
    mod.exports,
    (name) => require(name),
  );
  return mod.exports;
}

const { AttachmentPreviewModal } = await loadAttachmentPreviewModal();

function setupDom() {
  const dom = new JSDOM('<!DOCTYPE html><html><body><div id="mount"></div></body></html>', {
    url: 'http://localhost/',
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevKeyboardEvent = globalThis.KeyboardEvent;
  const prevFetch = globalThis.fetch;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const container = dom.window.document.getElementById('mount');
  const root = createRoot(container);

  const cleanup = async () => {
    await act(async () => {
      root.unmount();
    });
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.KeyboardEvent = prevKeyboardEvent;
    globalThis.fetch = prevFetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
    dom.window.close();
  };

  return { dom, root, cleanup };
}

describe('AttachmentPreviewModal', () => {
  it('renders image, video + poster, and audio preview branches cleanly', async () => {
    const { dom, root, cleanup } = setupDom();
    try {
      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'image', src: '/img.png', alt: '封面图' },
          onClose: () => {},
        }));
      });
      assert.equal(dom.window.document.querySelector('img.omx-att-preview__image')?.getAttribute('src'), '/img.png');

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'video', src: '/clip.mp4', poster: '/cover.jpg', alt: '演示视频' },
          onClose: () => {},
        }));
      });
      const video = dom.window.document.querySelector('video.omx-att-preview__video');
      assert.ok(video);
      assert.equal(video.getAttribute('src'), '/clip.mp4');
      assert.equal(video.getAttribute('poster'), '/cover.jpg');

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'audio', src: '/bgm.mp3', alt: '配乐.mp3' },
          onClose: () => {},
        }));
      });
      const audio = dom.window.document.querySelector('audio.omx-att-preview__audio');
      assert.ok(audio);
      assert.equal(audio.getAttribute('src'), '/bgm.mp3');
    } finally {
      await cleanup();
    }
  });

  it('renders split media+metadata layout with inline voice audition and pure textContent node', async () => {
    const { dom, root, cleanup } = setupDom();
    try {
      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: {
            mediaKind: 'image',
            src: '/avatar.png',
            alt: '精灵弓手',
            audioSrc: '/voice.mp3',
            details: [{ label: '分类', value: '音色' }],
            textContent: '提示词\n森林清晨阳光穿透薄雾',
            fileList: ['cover.png', 'voice.mp3'],
          },
          onClose: () => {},
        }));
      });
      assert.ok(dom.window.document.querySelector('.omx-att-preview__dialog--split'));
      assert.equal(dom.window.document.querySelector('.omx-att-preview__audio')?.getAttribute('src'), '/voice.mp3');
      assert.match(dom.window.document.querySelector('.omx-att-preview__text-body')?.textContent || '', /森林清晨/);
      assert.equal(dom.window.document.querySelectorAll('.omx-att-preview__file-item').length, 2);

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: {
            mediaKind: 'text',
            alt: '脚本文案.md',
            textContent: '开场三秒抓住观众痛点。',
          },
          onClose: () => {},
        }));
      });
      assert.ok(dom.window.document.querySelector('.omx-att-preview__text-card'));
      assert.equal(dom.window.document.querySelector('.omx-att-preview__text-body')?.textContent, '开场三秒抓住观众痛点。');
    } finally {
      await cleanup();
    }
  });

  it('fetches JSON documents on demand, truncates > 128 KB payloads, and shows error state on failure', async () => {
    const { dom, root, cleanup } = setupDom();
    try {
      globalThis.fetch = async (url) => {
        if (String(url).includes('small.json')) {
          return { ok: true, status: 200, text: async () => '{"scene":1,"shot":"close"}' };
        }
        if (String(url).includes('large.txt')) {
          return { ok: true, status: 200, text: async () => 'A'.repeat(140 * 1024) };
        }
        return { ok: false, status: 404, text: async () => 'Not Found' };
      };

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'text', src: '/small.json', alt: 'small.json' },
          onClose: () => {},
        }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      assert.match(dom.window.document.querySelector('.omx-att-preview__text-body')?.textContent || '', /\n  "scene": 1,/);

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'text', src: '/large.txt', alt: 'large.txt' },
          truncatedLabel: '内容过长，仅展示前 128 KB',
          onClose: () => {},
        }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      assert.match(dom.window.document.querySelector('.omx-att-preview__notice')?.textContent || '', /128 KB/);

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'text', src: '/missing.json', alt: 'missing.json' },
          errorLabel: '无法加载预览内容',
          onClose: () => {},
        }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      assert.equal(dom.window.document.querySelector('.omx-att-preview__error')?.textContent, '无法加载预览内容');

      let cancelled = false;
      const chunkBytes = new TextEncoder().encode('X'.repeat(70 * 1024));
      let pullCount = 0;
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        body: {
          getReader() {
            return {
              async read() {
                pullCount += 1;
                if (pullCount <= 3) return { value: chunkBytes, done: false };
                return { value: undefined, done: true };
              },
              async cancel() {
                cancelled = true;
              },
            };
          },
        },
      });
      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'text', src: '/stream-large.log', alt: 'stream-large.log' },
          truncatedLabel: '内容过长，仅展示前 128 KB',
          onClose: () => {},
        }));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
      assert.equal(cancelled, true, 'streaming reader must cancel once 128 KB limit is reached');
      assert.match(dom.window.document.querySelector('.omx-att-preview__notice')?.textContent || '', /128 KB/);
    } finally {
      await cleanup();
    }
  });

  it('pauses and resets active media when switching or closing, and wires Escape key close', async () => {
    const { dom, root, cleanup } = setupDom();
    let closed = 0;
    let pausedCalls = 0;
    try {
      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'video', src: '/a.mp4', alt: 'A' },
          onClose: () => { closed += 1; },
        }));
      });
      const videoEl = dom.window.document.querySelector('video.omx-att-preview__video');
      assert.ok(videoEl);
      videoEl.pause = () => { pausedCalls += 1; };
      videoEl.currentTime = 12;

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: null,
          onClose: () => { closed += 1; },
        }));
      });
      assert.ok(pausedCalls >= 1);
      assert.equal(videoEl.currentTime, 0);

      await act(async () => {
        root.render(React.createElement(AttachmentPreviewModal, {
          preview: { mediaKind: 'image', src: '/b.png', alt: 'B' },
          onClose: () => { closed += 1; },
        }));
      });
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
      });
      assert.equal(closed, 1);
    } finally {
      await cleanup();
    }
  });

  it('elevates AttachmentPreviewModal above navigation chrome and routes plain image attachments to fullscreen host', async () => {
    const { readFileSync } = await import('node:fs');
    const modalStyles = readFileSync(join(here, 'modalStyles.ts'), 'utf8');
    const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8');
    const traySrc = readFileSync(join(here, 'AttachmentTray.tsx'), 'utf8');

    assert.match(modalStyles, /\.omx-att-preview\s*\{[^}]*z-index:\s*2147482400;[^}]*-webkit-app-region:\s*no-drag;/s);
    assert.match(stylesCss, /\.omx-att-preview\s*\{[^}]*z-index:\s*2147482400;[^}]*-webkit-app-region:\s*no-drag;/s);
    assert.match(traySrc, /hasFullscreenHost/);
    assert.match(traySrc, /openFullscreenPreview/);
    assert.match(traySrc, /hasSideMeta/);
  });
});
