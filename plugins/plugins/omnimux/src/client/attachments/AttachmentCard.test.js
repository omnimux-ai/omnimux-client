import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { JSDOM } = require('jsdom');

async function loadAttachmentCard() {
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
  return mod.exports;
}

const { AttachmentCard } = await loadAttachmentCard();
const noop = () => {};

describe('AttachmentCard file click & video fallback', () => {
  it('wires onOpen click & clickable class on file cards', () => {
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

  it('renders <video> thumbnail for video stream URL and omits play icon when missing', () => {
    const videoMarkup = renderToStaticMarkup(React.createElement(AttachmentCard, {
      attachment: {
        id: 'att_vid_stream',
        fingerprint: 'fp_vid_stream',
        sessionId: 'sess_1',
        sourcePlugin: 'omnimux-workflow',
        kind: 'video',
        entityId: 'node_v1',
        title: '成片.mp4',
        extension: 'MP4',
        relativePath: '/omnimux-workflow/media/clip.mp4',
        previewUrl: '/api/local-file?path=%2Ftmp%2Fclip.mp4',
        duration: '0:22',
        status: 'ready',
        createdAt: 1,
      },
      onRemove: noop,
      onOpen: noop,
    }));
    const doc = new JSDOM(`<div id="root">${videoMarkup}</div>`).window.document;
    const video = doc.querySelector('video.omx-att-card__media-thumb');
    assert.ok(video);
    assert.equal(video.getAttribute('src'), '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fclip.mp4#t=0.001');
    assert.ok(doc.querySelector('.omx-att-card__play-icon'));

    const brokenMarkup = renderToStaticMarkup(React.createElement(AttachmentCard, {
      attachment: {
        id: 'att_vid_broken',
        fingerprint: 'fp_vid_broken',
        sessionId: 'sess_1',
        sourcePlugin: 'omnimux-workflow',
        kind: 'video',
        entityId: 'node_v2',
        title: '断链.mp4',
        extension: 'MP4',
        relativePath: '',
        previewUrl: '',
        status: 'ready',
        createdAt: 1,
      },
      onRemove: noop,
    }));
    const brokenDoc = new JSDOM(`<div id="root">${brokenMarkup}</div>`).window.document;
    assert.ok(brokenDoc.querySelector('.omx-att-card__media-placeholder'));
    assert.equal(brokenDoc.querySelector('.omx-att-card__play-icon'), null);
  });

  it('renders a dedicated folder card with icon container, title, localized subtitle, and remove button', () => {
    const markup = renderToStaticMarkup(React.createElement(AttachmentCard, {
      attachment: {
        id: 'att_folder_1',
        fingerprint: 'fp_folder_1',
        sessionId: 'sess_1',
        sourcePlugin: 'omnimux',
        kind: 'folder',
        entityId: '/Users/demo/磁力片小课堂-第1期',
        title: '磁力片小课堂-第1期',
        extension: 'FOLDER',
        relativePath: '/Users/demo/磁力片小课堂-第1期',
        absolutePath: '/Users/demo/磁力片小课堂-第1期',
        status: 'ready',
        createdAt: 1,
        metadata: { isDirectory: true },
      },
      onRemove: noop,
      onOpen: noop,
      t: (key) => (key === 'attachments.folder' ? 'Folder' : key),
    }));
    const doc = new JSDOM(`<div id="root">${markup}</div>`).window.document;
    const card = doc.querySelector('.omx-att-card--folder');
    assert.ok(card);
    assert.equal(card.getAttribute('data-omnimux-attachment-kind'), 'folder');
    assert.equal(card.classList.contains('omx-att-card--clickable'), false);
    assert.ok(card.querySelector('.omx-att-card__file-icon--folder svg'));
    assert.equal(card.querySelector('.omx-att-card__file-title').textContent, '磁力片小课堂-第1期');
    assert.equal(card.querySelector('.omx-att-card__file-ext--folder').textContent, 'Folder');
    assert.ok(card.querySelector('.omx-att-card__remove-btn'));

    // Local video without preview keeps a compact file card showing its filename.
    const localVideoMarkup = renderToStaticMarkup(React.createElement(AttachmentCard, {
      attachment: {
        id: 'att_local_vid',
        fingerprint: 'fp_local_vid',
        sessionId: 'sess_1',
        sourcePlugin: 'omnimux',
        kind: 'video',
        entityId: '/Users/demo/clip.mp4',
        title: 'clip.mp4',
        extension: 'MP4',
        relativePath: '/Users/demo/clip.mp4',
        status: 'ready',
        createdAt: 2,
        metadata: { localFile: true },
      },
      onRemove: noop,
    }));
    const localVideoDoc = new JSDOM(`<div id="root">${localVideoMarkup}</div>`).window.document;
    assert.ok(localVideoDoc.querySelector('.omx-att-card--file'));
    assert.equal(localVideoDoc.querySelector('.omx-att-card__file-title').textContent, 'clip.mp4');
    assert.equal(localVideoDoc.querySelector('.omx-att-card__file-ext').textContent, 'MP4');
  });
});
