import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// 沿用 scripts/live-qa.test.mjs 的做法：内存里转译 TSX，再用 react-dom/server 渲染断言。
async function loadNativeAttachmentCard() {
  const output = await require('esbuild').build({
    entryPoints: [join(here, 'NativeAttachmentCard.tsx')],
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(
    module,
    module.exports,
    (name) => require(name),
  );
  return module.exports;
}

const { NativeAttachmentCard, resolveRetryHandler } = await loadNativeAttachmentCard();
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { JSDOM } = require('jsdom');

const FILE_ATTACHMENT = { id: 'att_file_1', kind: 'file', file: { name: 'report.pdf' } };
const noop = () => {};

function renderFileCard(extra = {}) {
  const markup = renderToStaticMarkup(React.createElement(NativeAttachmentCard, {
    attachment: FILE_ATTACHMENT,
    onOpen: noop,
    onRemove: noop,
    ...extra,
  }));
  return new JSDOM(`<div id="root">${markup}</div>`).window.document;
}

describe('NativeAttachmentCard file attachment states', () => {
  it('renders the uploading state with a spinner, label and percentage', () => {
    const doc = renderFileCard({ upload: { status: 'uploading', loaded: 3, total: 4 } });
    const card = doc.querySelector('.omx-att-card--uploading');
    assert.ok(card, 'uploading modifier class must be present');
    assert.ok(card.querySelector('.omx-att-card__spinner'), 'uploading state must show the spinner');
    assert.equal(card.querySelector('.omx-att-card__file-title').textContent, 'report.pdf');
    assert.equal(card.querySelector('.omx-att-card__file-ext').textContent, '上传中 75%');
    assert.equal(card.querySelector('.omx-att-card__retry-btn'), null);
    assert.ok(card.querySelector('.omx-att-card__remove-btn'), 'uploading state must keep remove');

    const indeterminate = renderFileCard({ upload: { status: 'uploading', loaded: 1 } });
    assert.equal(
      indeterminate.querySelector('.omx-att-card__file-ext').textContent,
      '上传中',
      'a total-less upload must not render a percentage',
    );
  });

  it('renders the failed state with a retry control and keeps the remove control', () => {
    const doc = renderFileCard({ upload: { status: 'error', message: 'boom' }, onRetry: noop });
    const card = doc.querySelector('.omx-att-card--failed');
    assert.ok(card, 'failed modifier class must be present');
    assert.equal(card.querySelector('.omx-att-card__file-ext').textContent, 'boom');
    const retry = card.querySelector('.omx-att-card__retry-btn');
    assert.ok(retry, 'failed state must offer a retry control');
    assert.equal(retry.textContent, '重试');
    assert.equal(retry.hasAttribute('disabled'), false);
    const remove = card.querySelector('.omx-att-card__remove-btn');
    assert.ok(remove, 'failed state must keep the remove control');
    assert.equal(remove.getAttribute('aria-label'), '移除 report.pdf');
  });

  it('renders the failed state with a disabled retry control when no handler is wired', () => {
    const doc = renderFileCard({ upload: { status: 'error', message: 'boom' } });
    assert.equal(doc.querySelector('.omx-att-card__retry-btn').hasAttribute('disabled'), true);
  });

  it('renders the plain file card and no retry control for ready or absent uploads', () => {
    for (const extra of [{}, { upload: { status: 'ready', receiptId: 'rcp_1' } }]) {
      const doc = renderFileCard(extra);
      const card = doc.querySelector('.omx-att-card--file');
      assert.ok(card);
      assert.equal(card.getAttribute('class'), 'omx-att-card omx-att-card--file');
      assert.equal(card.querySelector('.omx-att-card__file-title').textContent, 'report.pdf');
      assert.equal(card.querySelector('.omx-att-card__file-ext').textContent, 'PDF');
      assert.equal(card.querySelector('.omx-att-card__retry-btn'), null);
      assert.ok(card.querySelector('.omx-att-card__remove-btn'));
    }
  });
});

describe('NativeAttachmentCard media chip', () => {
  it('renders the official 44 media chip with preview image and remove button', () => {
    const markup = renderToStaticMarkup(React.createElement(NativeAttachmentCard, {
      attachment: {
        id: 'att_lib_1',
        kind: 'image',
        previewUrl: '/omnimux/assets/library/preview?id=ast_1&file=fil_1',
        title: '红发蓝眸女性',
      },
      onOpen: noop,
      onRemove: noop,
    }));
    const doc = new JSDOM(`<div id="root">${markup}</div>`).window.document;
    const card = doc.querySelector('.omx-att-card--media');
    assert.ok(card);
    assert.equal(card.getAttribute('data-omnimux-attachment-id'), 'att_lib_1');
    assert.equal(card.querySelector('.omx-att-card__media-thumb').getAttribute('src'), '/omnimux/assets/library/preview?id=ast_1&file=fil_1');
    assert.ok(card.querySelector('.omx-att-card__remove-btn--media'));
    assert.equal(card.querySelector('.omx-att-card__play-icon'), null);
  });

  it('adds the play overlay for video chips', () => {
    const markup = renderToStaticMarkup(React.createElement(NativeAttachmentCard, {
      attachment: { id: 'att_vid_1', kind: 'video', previewUrl: '/cover.jpg', title: '爆款' },
      onOpen: noop,
      onRemove: noop,
    }));
    const doc = new JSDOM(`<div id="root">${markup}</div>`).window.document;
    assert.ok(doc.querySelector('.omx-att-card__play-icon'));
  });

  it('renders a <video> thumbnail with #t=0.001 and duration badge for video stream URLs', () => {
    const markup = renderToStaticMarkup(React.createElement(NativeAttachmentCard, {
      attachment: {
        id: 'att_vid_stream',
        kind: 'video',
        previewUrl: '/api/local-file?path=%2Ftmp%2Fclip.mp4',
        title: '成片',
        duration: '0:31',
      },
      onOpen: noop,
      onRemove: noop,
    }));
    const doc = new JSDOM(`<div id="root">${markup}</div>`).window.document;
    const video = doc.querySelector('video.omx-att-card__media-thumb');
    assert.ok(video, 'video stream URL should render <video>, not <img>');
    assert.equal(doc.querySelector('img.omx-att-card__media-thumb'), null);
    assert.equal(video.getAttribute('src'), '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fclip.mp4#t=0.001');
    assert.ok(doc.querySelector('.omx-att-card__play-icon'));
    assert.equal(doc.querySelector('.omx-att-card__duration-badge')?.textContent, '0:31');
  });

  it('does not overlay .omx-att-card__play-icon when video previewUrl is missing (placeholder only)', () => {
    const markup = renderToStaticMarkup(React.createElement(NativeAttachmentCard, {
      attachment: { id: 'att_vid_broken', kind: 'video', previewUrl: '', title: '断链视频' },
      onOpen: noop,
      onRemove: noop,
    }));
    const doc = new JSDOM(`<div id="root">${markup}</div>`).window.document;
    assert.ok(doc.querySelector('.omx-att-card__media-placeholder'));
    assert.equal(doc.querySelector('.omx-att-card__play-icon'), null);
  });
});

describe('AttachmentCard file click & video fallback', () => {
  it('wires onOpen click & clickable class on file cards', async () => {
    const output = await require('esbuild').build({
      entryPoints: [join(here, 'AttachmentCard.tsx')],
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
    const { AttachmentCard } = mod.exports;
    const markup = renderToStaticMarkup(React.createElement(AttachmentCard, {
      attachment: {
        id: 'att_doc_1',
        fingerprint: 'fp_doc_1',
        sessionId: 'sess_1',
        sourcePlugin: 'omnimux-workflow',
        kind: 'document',
        entityId: 'txt_1',
        title: '口播脚本.md',
        extension: 'MD',
        relativePath: 'assets/texts/txt_1.md',
        status: 'ready',
        createdAt: 1,
        metadata: { textPreview: '欢迎来到产品评测' },
      },
      onRemove: noop,
      onOpen: noop,
    }));
    const doc = new JSDOM(`<div id="root">${markup}</div>`).window.document;
    const card = doc.querySelector('.omx-att-card--file');
    assert.ok(card);
    assert.ok(card.classList.contains('omx-att-card--clickable'));
    assert.equal(card.getAttribute('tabindex'), '0');
  });
});

describe('resolveRetryHandler', () => {
  it('wires the retry callback only for a failed upload', () => {
    const retryHandler = () => {};
    assert.equal(resolveRetryHandler({ status: 'error', message: 'boom' }, retryHandler), retryHandler);
    assert.equal(resolveRetryHandler({ status: 'uploading', loaded: 1, total: 2 }, retryHandler), undefined);
    assert.equal(resolveRetryHandler({ status: 'ready', receiptId: 'rcp_1' }, retryHandler), undefined);
    assert.equal(resolveRetryHandler(undefined, retryHandler), undefined);
    assert.equal(resolveRetryHandler({ status: 'error', message: 'boom' }, undefined), undefined);
  });
});
