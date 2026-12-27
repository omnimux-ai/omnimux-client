import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = join(here, '..');
const workflowRequire = createRequire(join(pkgRoot, 'package.json'));
const React = workflowRequire('react');
const { act } = React;
const { createRoot } = workflowRequire('react-dom/client');
const { JSDOM } = workflowRequire('jsdom');

const temp = mkdtempSync(join(tmpdir(), 'omnimux-media-recovery-e2e-'));
after(() => rmSync(temp, { recursive: true, force: true }));

const bundleResult = buildSync({
  stdin: {
    contents: `
      import React, { useState } from 'react';
      import { MediaCardBody } from './src/canvas/editor/components/MaterialNode/CardBody/MediaCardBody.tsx';
      import { OfflineCardBody } from './src/canvas/editor/components/MaterialNode/CardBody/OfflineCardBody.tsx';
      import { setLocale } from './src/canvas/i18n/index.ts';

      setLocale('zh');

      export function PreviewErrorHarness({ materialType, mediaUrl, offlineHint, recoveryLabel, onRecover, onRelink }) {
        const [failedUrl, setFailedUrl] = useState(null);
        const isOffline = Boolean(mediaUrl) && failedUrl === mediaUrl;
        return React.createElement(MediaCardBody, {
          materialType,
          nodeData: { materialType, nodeKind: 'import', status: 'ready', mediaUrl },
          isOffline,
          generationStatus: 'completed',
          loadingAspectRatio: materialType === 'video' ? 'video' : 'square',
          previewUrl: mediaUrl,
          mediaUrl,
          label: '测试素材',
          status: isOffline ? 'offline' : 'ready',
          isMultiSelected: false,
          isGenerating: false,
          kind: 'import',
          onMediaSizeChange: () => {},
          onDurationChange: () => {},
          onRetry: () => {},
          onApplyPreset: () => {},
          onRelink,
          onMediaError: () => setFailedUrl(mediaUrl),
          offlineHint,
          offlineRecoveryAction: recoveryLabel ? { label: recoveryLabel, onClick: onRecover } : undefined,
        });
      }

      export function OfflineOnlyHarness({ materialType, hint, recoveryLabel, onRecover, onRelink }) {
        return React.createElement(OfflineCardBody, {
          materialType,
          hint,
          recoveryAction: recoveryLabel ? { label: recoveryLabel, onClick: onRecover } : undefined,
          onRelink,
        });
      }
    `,
    resolveDir: pkgRoot,
    sourcefile: 'recovery-harness.tsx',
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  nodePaths: [
    join(pkgRoot, 'node_modules'),
    join(pkgRoot, '../../node_modules/.pnpm/node_modules'),
    join(pkgRoot, '../../node_modules'),
  ],
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', bundleResult.outputFiles[0].text)(workflowRequire, mod, mod.exports);
const { PreviewErrorHarness, OfflineOnlyHarness } = mod.exports;

function setupDom(t) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1:45120/',
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(dom.window.document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  return { dom, root };
}

test('MediaPreview img onError transitions to OfflineCardBody with 重新截取 and 重新链接', async (t) => {
  const { dom, root } = setupDom(t);
  let recovered = 0;
  let relinked = 0;
  await act(async () => {
    root.render(React.createElement(PreviewErrorHarness, {
      materialType: 'image',
      mediaUrl: '/omnimux-workflow/media/video-frames/missing.png',
      offlineHint: '原素材文件缺失，可从源视频重新生成，或重新链接本地文件。',
      recoveryLabel: '重新截取',
      onRecover: () => { recovered += 1; },
      onRelink: () => { relinked += 1; },
    }));
  });

  const img = dom.window.document.querySelector('img');
  assert.ok(img, 'expected img before error');
  await act(async () => {
    img.dispatchEvent(new dom.window.Event('error'));
  });

  assert.equal(Boolean(dom.window.document.querySelector('img')), false, 'broken img must disappear after error');
  const text = dom.window.document.body.textContent || '';
  assert.match(text, /媒体已脱机/);
  assert.match(text, /重新截取/);
  assert.match(text, /重新链接/);

  const primary = dom.window.document.querySelector('.wf-media-offline__action--primary');
  const secondary = dom.window.document.querySelector('.wf-media-offline__relink');
  assert.ok(primary && secondary);
  await act(async () => {
    primary.click();
    secondary.click();
  });
  assert.equal(recovered, 1);
  assert.equal(relinked, 1);
});

test('MediaPreview video onError transitions to OfflineCardBody with 重新提取 and 重新链接', async (t) => {
  const { dom, root } = setupDom(t);
  let recovered = 0;
  await act(async () => {
    root.render(React.createElement(PreviewErrorHarness, {
      materialType: 'video',
      mediaUrl: '/omnimux-workflow/media/videos/missing.mp4',
      offlineHint: '原素材文件缺失，可从上游链接重新提取，或重新链接本地文件。',
      recoveryLabel: '重新提取',
      onRecover: () => { recovered += 1; },
      onRelink: () => {},
    }));
  });

  const video = dom.window.document.querySelector('video');
  assert.ok(video, 'expected video before error');
  await act(async () => {
    video.dispatchEvent(new dom.window.Event('error'));
  });

  assert.equal(Boolean(dom.window.document.querySelector('video')), false, 'broken video must disappear after error');
  const primary = dom.window.document.querySelector('.wf-media-offline__action--primary');
  assert.equal(primary?.textContent?.trim(), '重新提取');
  await act(async () => primary.click());
  assert.equal(recovered, 1);
});

test('OfflineCardBody without recoveryAction shows only single 重新链接 button', async (t) => {
  const { dom, root } = setupDom(t);
  await act(async () => {
    root.render(React.createElement(OfflineOnlyHarness, {
      materialType: 'image',
      onRelink: () => {},
    }));
  });
  assert.equal(Boolean(dom.window.document.querySelector('.wf-media-offline__action--primary')), false);
  assert.equal(dom.window.document.querySelector('.wf-media-offline__relink')?.textContent?.trim(), '重新链接');
});

test('components.css recovery tokens avoid raw colors and new i18n strings omit middots', () => {
  const css = readFileSync(join(pkgRoot, 'src/canvas/theme/components.css'), 'utf8');
  const blockStart = css.indexOf('.wf-media-offline__actions {');
  assert.ok(blockStart >= 0, 'missing .wf-media-offline__actions CSS');
  const block = css.slice(blockStart, blockStart + 650);
  assert.match(block, /--dsw-alias-button-primary-fill/);
  assert.match(block, /--dsw-alias-button-primary-hover/);
  assert.match(block, /--dsw-alias-label-primary-inverted/);
  assert.equal(/#[0-9a-fA-F]{3,8}|rgba?\(/.test(block), false, 'recovery CSS must not contain raw colors');

  const zh = readFileSync(join(pkgRoot, 'src/canvas/i18n/dict.zh.ts'), 'utf8');
  const en = readFileSync(join(pkgRoot, 'src/canvas/i18n/dict.en.ts'), 'utf8');
  for (const key of ['node.offlineExtractHint', 'node.offlineDerivedHint', 'node.reextract', 'node.recapture', 'paste.mediaTooLarge', 'drop.mediaTooLarge']) {
    const zhLine = zh.split('\n').find((line) => line.includes(`'${key}'`)) ?? '';
    const enLine = en.split('\n').find((line) => line.includes(`'${key}'`)) ?? '';
    assert.ok(zhLine && enLine, `missing i18n key ${key}`);
    assert.equal(zhLine.includes('·'), false, `zh ${key} must not contain middot`);
    assert.equal(enLine.includes('·'), false, `en ${key} must not contain middot`);
  }
  assert.match(zh, /paste\.mediaTooLarge.*500 MB/);
  assert.match(zh, /drop\.mediaTooLarge.*500 MB/);
});
