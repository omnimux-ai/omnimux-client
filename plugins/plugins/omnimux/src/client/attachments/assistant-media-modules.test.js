import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { JSDOM } from 'jsdom';
import { getGlobalMediaViewerStore, MEDIA_VIEWER_TAB_ID } from '@omnimux/client-shared/media-viewer-store';
import * as enhancer from './assistantMessageMediaEnhancer.ts';
import * as mediaExtract from './assistant-media-extract.ts';
import * as mediaTail from './assistant-media-tail.ts';

const EXPECTED_ENHANCER_EXPORTS = [
  'DEFAULT_STAGE_FALLBACK_RATIO',
  'DEFAULT_STAGE_MAX_RATIO',
  'DEFAULT_STAGE_MIN_RATIO',
  'DEFAULT_THUMB_FALLBACK_RATIO',
  'DEFAULT_THUMB_MAX_RATIO',
  'DEFAULT_THUMB_MIN_RATIO',
  'DEFAULT_VIDEO_FALLBACK_RATIO',
  'clampRatio',
  'createMediaTailElement',
  'deduplicateTurnMedia',
  'enhanceTurnMedia',
  'extractFilename',
  'extractMediaFromElement',
  'hasAutoOpened',
  'installAssistantMessageMediaEnhancer',
  'isBreakdownOrAnalysisTurn',
  'isUserMessageNode',
  'markAutoOpened',
  'resetAutoOpenedForTests',
  'scanAndEnhanceTurns',
  'useAssistantMessageMediaEnhancer',
];

function setupMediaDom(html = '<!doctype html><html><body></body></html>') {
  const dom = new JSDOM(html, { url: 'http://127.0.0.1/' });
  const win = dom.window;
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevElement = globalThis.Element;
  const prevKeyboardEvent = globalThis.KeyboardEvent;

  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.HTMLElement = win.HTMLElement;
  globalThis.Element = win.Element;
  globalThis.KeyboardEvent = win.KeyboardEvent;

  return {
    dom,
    win,
    doc: win.document,
    teardown() {
      dom.window.close();
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.HTMLElement = prevHTMLElement;
      globalThis.Element = prevElement;
      globalThis.KeyboardEvent = prevKeyboardEvent;
    },
  };
}

describe('attachments/assistantMessageMediaEnhancer split modules', () => {
  let activeDom = null;

  afterEach(() => {
    enhancer.resetAutoOpenedForTests();
    const store = getGlobalMediaViewerStore();
    if (typeof store.clear === 'function') {
      store.clear();
    }
    if (activeDom) {
      activeDom.teardown();
      activeDom = null;
    }
  });

  it('preserves 1:1 runtime export parity and reference identity across TS modules', () => {
    assert.deepEqual(Object.keys(enhancer).sort(), EXPECTED_ENHANCER_EXPORTS);
    assert.equal(enhancer.DEFAULT_THUMB_MIN_RATIO, mediaExtract.DEFAULT_THUMB_MIN_RATIO);
    assert.equal(enhancer.DEFAULT_THUMB_MAX_RATIO, mediaExtract.DEFAULT_THUMB_MAX_RATIO);
    assert.equal(enhancer.DEFAULT_THUMB_FALLBACK_RATIO, mediaExtract.DEFAULT_THUMB_FALLBACK_RATIO);
    assert.equal(enhancer.DEFAULT_VIDEO_FALLBACK_RATIO, mediaExtract.DEFAULT_VIDEO_FALLBACK_RATIO);
    assert.equal(enhancer.DEFAULT_STAGE_MIN_RATIO, mediaExtract.DEFAULT_STAGE_MIN_RATIO);
    assert.equal(enhancer.DEFAULT_STAGE_MAX_RATIO, mediaExtract.DEFAULT_STAGE_MAX_RATIO);
    assert.equal(enhancer.DEFAULT_STAGE_FALLBACK_RATIO, mediaExtract.DEFAULT_STAGE_FALLBACK_RATIO);
    assert.equal(enhancer.clampRatio, mediaExtract.clampRatio);
    assert.equal(enhancer.extractFilename, mediaExtract.extractFilename);
    assert.equal(enhancer.isUserMessageNode, mediaExtract.isUserMessageNode);
    assert.equal(enhancer.isBreakdownOrAnalysisTurn, mediaExtract.isBreakdownOrAnalysisTurn);
    assert.equal(enhancer.extractMediaFromElement, mediaExtract.extractMediaFromElement);
    assert.equal(enhancer.deduplicateTurnMedia, mediaExtract.deduplicateTurnMedia);
    assert.equal(enhancer.createMediaTailElement, mediaTail.createMediaTailElement);
    assert.equal(Object.hasOwn(enhancer, 'STAGE_CLAMP_CONFIG'), false);
  });

  it('assistant-media-extract handles ratio swaps, filename decode fallbacks, element filtering, and turn deduplication', () => {
    assert.equal(mediaExtract.clampRatio(400, 100, { minRatio: 2.0, maxRatio: 0.5 }), 2);
    assert.equal(mediaExtract.clampRatio(Number.NaN, 100, { fallbackRatio: 3.5 }), 2);

    assert.equal(mediaExtract.extractFilename('/serve?path=%E0%A4%A'), undefined);
    assert.equal(mediaExtract.extractFilename('/serve?file=%2Ftmp%2Fposter-01.png'), 'poster-01.png');
    assert.equal(mediaExtract.extractFilename('/assets/raw%E0%A4%A.jpg'), 'raw%E0%A4%A.jpg');

    activeDom = setupMediaDom(`<!doctype html><html><body>
      <div class="userRow_1">
        <img src="https://example.com/user-input.png" width="120" height="120" />
      </div>
      <div class="assistantTurn">
        <div class="userStack_2"><img src="https://example.com/nested-user.png" width="120" height="120" /></div>
        <img class="avatar" src="https://example.com/avatar.png" width="64" height="64" />
        <img src="data:image/svg+xml;utf8,<svg></svg>" width="64" height="64" />
        <img src="https://example.com/icon.png" width="16" height="16" />
        <img src="data:image/png;base64,AAA" width="240" height="240" />
        <img src="/files/render-01.png?token=abc" alt="海报成图" width="512" height="512" />
      </div>
      <div class="breakdownTurn"><span class="vbreakdown-badge">split</span></div>
    </body></html>`);
    const { doc } = activeDom;

    const userRow = doc.querySelector('.userRow_1');
    const assistantTurn = doc.querySelector('.assistantTurn');
    const breakdownTurn = doc.querySelector('.breakdownTurn');
    assert.equal(mediaExtract.isUserMessageNode(userRow), true);
    assert.equal(mediaExtract.isUserMessageNode(assistantTurn), false);
    assert.equal(mediaExtract.isBreakdownOrAnalysisTurn(breakdownTurn), true);
    assert.equal(mediaExtract.isBreakdownOrAnalysisTurn(assistantTurn), false);

    assert.equal(mediaExtract.extractMediaFromElement(userRow).length, 0);
    const extracted = mediaExtract.extractMediaFromElement(assistantTurn);
    assert.equal(extracted.length, 2);

    const merged = mediaExtract.deduplicateTurnMedia(extracted);
    assert.equal(merged.length, 1);
    assert.equal(merged.at(0)?.filename, 'render-01.png');
    assert.equal(merged.at(0)?.score, 20);
  });

  it('assistant-media-tail renders single & gallery cards, handles Arrow keys, and opens workbench', () => {
    activeDom = setupMediaDom();
    const { win, doc } = activeDom;
    const openCalls = [];
    win.__omnimuxWorkbench = {
      open: (payload) => {
        openCalls.push(payload);
        return true;
      },
    };

    const single = mediaTail.createMediaTailElement(
      [{ id: 'm-1', url: '/img/a.png', type: 'image', title: 'Cover A', turn: 3 }],
      doc,
      { turn: 3 },
    );
    assert.equal(single.getAttribute('data-omx-media-turn'), '3');
    assert.equal(single.getAttribute('data-omx-media-ids'), 'm-1');

    const singleBtn = single.querySelector('.omx-chat-media-tail__canvas-btn');
    assert.ok(singleBtn);
    singleBtn.click();
    assert.equal(openCalls.length, 1);
    assert.deepEqual(openCalls.at(0), { tabId: MEDIA_VIEWER_TAB_ID, focus: 'split' });
    assert.equal(getGlobalMediaViewerStore().getSnapshot().activeId, 'm-1');

    const gallery = mediaTail.createMediaTailElement(
      [
        { id: 'g-1', url: '/img/1.png', type: 'image', title: 'First Frame' },
        { id: 'g-2', url: '/vid/2.mp4', type: 'video', title: 'Second Clip' },
      ],
      doc,
      { turn: 4 },
    );
    const thumbs = gallery.querySelectorAll('.omx-chat-media-tail__thumb');
    assert.equal(thumbs.length, 2);
    assert.equal(thumbs.item(0)?.getAttribute('aria-selected'), 'true');

    gallery.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    assert.equal(thumbs.item(1)?.getAttribute('aria-selected'), 'true');

    const stage = gallery.querySelector('.omx-chat-media-tail__main');
    assert.ok(stage);
    stage.click();
    assert.equal(openCalls.length, 2);
  });
});
