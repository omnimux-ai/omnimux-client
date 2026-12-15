import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

import {
  indexSessionEventEntries,
  normalizeReferenceEntries,
  resolveMediaLineage,
} from './session-lineage.js';
import {
  LOCATE_HIGHLIGHT_CLASS,
  locateMediaInChat,
  resetLocateHighlightForTests,
} from './view-in-chat.js';
import {
  SHARE_SNAPSHOT_SCHEMA_VERSION,
  buildSessionShareSnapshot,
  buildShareOgMeta,
  deduplicateHighlightAssets,
  renderReadonlyShareHtml,
  sanitizePublicAssetUrl,
  sanitizeShareText,
} from './share-snapshot.js';
import { HIGHLIGHTS_LINEAGE_CSS } from './highlights-styles.js';
import { en, zh } from '../client/locales.ts';

test('session-lineage: extracts genuine prompt, model, params, and typed references from tool/call and tool/result without fabricating missing fields', () => {
  const entries = [
    {
      type: 'event',
      event: {
        type: 'tool/call',
        data: {
          callId: 'call_img_1',
          name: 'omnimux_image_submit',
          turn: 3,
          arguments: JSON.stringify({
            prompt: 'Editorial portrait in soft window light',
            model: 'seedream-5-0-pro',
            operation: 'image_edit',
            aspectRatio: '9:16',
            resolution: '2k',
            image: 'https://cdn.example.com/refs/char-sheet.png',
            dest: '/Users/dev/output/shot-03.png',
          }),
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'tool/result',
        data: {
          turn: 3,
          message: {
            id: 'msg_turn_3',
            source: { callId: 'call_img_1' },
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  mode: 'live',
                  taskRef: 'mtask_abc12345',
                  url: 'https://cdn.example.com/outputs/shot-03.png?token=signed',
                }),
              },
            ],
          },
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'tool/call',
        data: {
          callId: 'call_vid_2',
          name: 'omnimux_video_submit',
          turn: 5,
          arguments: {
            prompt: 'Natural handheld UGC speech',
            model: 'seedance-2.0-fast',
            operation: 'first_frame',
            aspectRatio: '9:16',
            duration: 8,
            sound: false,
            image: 'https://cdn.example.com/outputs/shot-03.png',
            image_tail: 'https://cdn.example.com/outputs/shot-tail.png',
            audio: 'https://cdn.example.com/audio/master-en.mp3',
            dest: '/Users/dev/output/shot-05.mp4',
          },
        },
      },
    },
    {
      type: 'event',
      event: {
        type: 'tool/result',
        data: {
          turn: 5,
          message: {
            id: 'msg_turn_5',
            source: { callId: 'call_vid_2' },
            content: [
              {
                type: 'text',
                text: 'Saved video to /Users/dev/output/shot-05.mp4 (8s)\nTemporary provider URL (expires soon): https://cdn.example.com/outputs/shot-05.mp4',
              },
            ],
          },
        },
      },
    },
  ];

  const idx = indexSessionEventEntries(entries);
  const imgLineage = resolveMediaLineage(
    {
      id: 'm_img',
      type: 'image',
      url: 'https://cdn.example.com/outputs/shot-03.png',
      aspectRatio: '1:1', // implicit store default must NOT leak as real parameter when lineage exists
      filename: 'shot-03.png',
    },
    idx,
  );
  assert.equal(imgLineage.prompt, 'Editorial portrait in soft window light');
  assert.equal(imgLineage.model, 'seedream-5-0-pro');
  assert.equal(imgLineage.operation, 'image_edit');
  assert.equal(imgLineage.aspectRatio, '9:16');
  assert.equal(imgLineage.resolution, '2k');
  assert.equal(imgLineage.turn, 3);
  assert.equal(imgLineage.messageId, 'msg_turn_3');
  assert.equal(imgLineage.references.length, 1);
  assert.equal(imgLineage.references[0].url, 'https://cdn.example.com/refs/char-sheet.png');

  // Lookup by canonicalKey: "file:shot-03.png" without explicit filename, and direct byCallId
  const canonicalLineage = resolveMediaLineage(
    { id: 'm_canon', type: 'image', canonicalKey: 'file:shot-03.png', url: 'data:image/png;base64,AAA' },
    idx,
  );
  assert.equal(canonicalLineage.prompt, 'Editorial portrait in soft window light');
  const byCallLineage = resolveMediaLineage(
    { id: 'm_callid', type: 'image', callId: 'call_img_1' },
    idx,
  );
  assert.equal(byCallLineage.prompt, 'Editorial portrait in soft window light');

  const vidLineage = resolveMediaLineage(
    { id: 'm_vid', type: 'video', url: '/omnimux-workflow/api/local-file?path=%2FUsers%2Fdev%2Foutput%2Fshot-05.mp4' },
    idx,
  );
  assert.equal(vidLineage.model, 'seedance-2.0-fast');
  assert.equal(vidLineage.duration, 8);
  assert.equal(vidLineage.sound, false);
  assert.equal(vidLineage.references.map((r) => r.label).join(','), '首帧,尾帧,音频参考');

  // Honest degradation: local/unrecorded item must NEVER fabricate prompt, references, or fake aspectRatio
  const bareLineage = resolveMediaLineage(
    { id: 'm_local', type: 'image', url: 'blob:http://localhost/abc', aspectRatio: '1:1' },
    idx,
  );
  assert.equal(bareLineage.prompt, '');
  assert.equal(bareLineage.model, '');
  assert.equal(bareLineage.aspectRatio, '');
  assert.deepEqual(bareLineage.references, []);
  assert.equal(bareLineage.turn, undefined);

  // Ambiguous multi-call turn fallback refuses guessing unless unambiguous
  const multiIdx = indexSessionEventEntries([
    { type: 'event', event: { type: 'tool/call', data: { callId: 'c1', name: 'omnimux_image_submit', turn: 9, arguments: { prompt: 'A' } } } },
    { type: 'event', event: { type: 'tool/call', data: { callId: 'c2', name: 'omnimux_image_submit', turn: 9, arguments: { prompt: 'B' } } } },
  ]);
  const ambiguous = resolveMediaLineage({ id: 'm_amb', type: 'image', turn: 9 }, multiIdx);
  assert.equal(ambiguous.prompt, '');

  // normalizeReferenceEntries keeps role label even when inline data: was stripped
  const stripped = normalizeReferenceEntries({
    references: [{ role: 'reference', type: 'image', filename: 'face.png' }],
  });
  assert.equal(stripped.length, 1);
  assert.equal(stripped[0].label, 'face.png');

  // normalizeReferenceEntries supports plural images array (strings and objects) for multi-ref edits
  const multiImages = normalizeReferenceEntries({
    operation: 'image_edit',
    images: [
      'https://cdn.example.com/refs/pose-1.png',
      { url: 'https://cdn.example.com/refs/product-2.png', role: 'subject', label: '商品主体' },
    ],
  });
  assert.equal(multiImages.length, 2);
  assert.equal(multiImages[0].url, 'https://cdn.example.com/refs/pose-1.png');
  assert.equal(multiImages[1].role, 'subject');
  assert.equal(multiImages[1].label, '商品主体');
});

test('view-in-chat: ensures conversation visible, locates by priority, skips viewer DOM, highlights target, and reports missing target cleanly', () => {
  resetLocateHighlightForTests();
  const dom = new JSDOM(`<!DOCTYPE html><html><body>
    <div id="chat">
      <div class="flowItem" data-chat-turn="2" data-chat-flow-kind="assistant-step">
        <div class="bubble">Turn 2
          <div class="omx-chat-media-tail" data-omx-media-tail="true" data-omx-media-turn="2" data-omx-media-ids="media_2a">
            <div class="omx-chat-media-tail__card" data-omx-media-id="media_2a"></div>
          </div>
        </div>
      </div>
      <div class="flowItem" data-chat-turn="5" data-chat-flow-kind="assistant-step">
        <div class="bubble">Turn 5 Text Only</div>
      </div>
    </div>
    <div class="omx-media-viewer">
      <div data-omx-media-id="media_2a">Inside viewer must be ignored</div>
    </div>
  </body></html>`);

  const scrolled = [];
  const doc = dom.window.document;
  for (const el of doc.querySelectorAll('*')) {
    el.scrollIntoView = function scrollSpy(opts) {
      scrolled.push({ el: this, opts });
    };
  }

  let ensureCalled = 0;
  const fakeWin = {
    matchMedia: () => ({ matches: false }),
    __omnimuxWorkbench: {
      ensureConversationVisible: () => {
        ensureCalled += 1;
      },
    },
  };

  // 1. Exact media-id match skips .omx-media-viewer duplicate
  const res1 = locateMediaInChat({
    item: { id: 'media_2a', turn: 2 },
    lineage: { turn: 2 },
    doc,
    win: fakeWin,
    highlightMs: 5000,
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.matchedBy, 'media-id');
  assert.equal(ensureCalled, 1);
  assert.equal(scrolled.length, 1);
  assert.equal(res1.element.closest('.omx-media-viewer'), null);
  assert.equal(res1.element.classList.contains(LOCATE_HIGHLIGHT_CLASS), true);

  // 2. Fallback to visible turn node when no media-tail exists
  const res2 = locateMediaInChat({
    item: { id: 'media_5_untagged', turn: 5 },
    lineage: { turn: 5 },
    doc,
    win: fakeWin,
    highlightMs: 5000,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.matchedBy, 'chat-turn');
  assert.equal(res1.element.classList.contains(LOCATE_HIGHLIGHT_CLASS), false, 'Previous highlight clears');
  assert.equal(res2.element.classList.contains(LOCATE_HIGHLIGHT_CLASS), true);

  // 3. Unlinked / missing turn returns ok:false without throwing
  const res3 = locateMediaInChat({
    item: { id: 'missing_999', turn: 999 },
    lineage: { turn: 999 },
    doc,
    win: fakeWin,
  });
  assert.equal(res3.ok, false);
  assert.equal(res3.reason, 'not-found');
  resetLocateHighlightForTests();
});

test('share-snapshot: redacts secrets/paths, rejects unsafe URLs, deduplicates assets & OG tags, and escapes XSS cleanly', () => {
  assert.equal(
    sanitizeShareText('Bearer abc123456789 with sk-secret123456789 in /Users/alice/work/out.png and http://127.0.0.1:45120/test'),
    'Bearer [redacted] with sk-[redacted] in [local-path] and [local-endpoint]',
  );

  assert.equal(sanitizePublicAssetUrl('https://cdn.example.com/a.png?token=xyz&width=720'), 'https://cdn.example.com/a.png?width=720');
  assert.equal(sanitizePublicAssetUrl('file:///Users/alice/a.png'), '');
  assert.equal(sanitizePublicAssetUrl('data:image/png;base64,AAA'), '');
  assert.equal(sanitizePublicAssetUrl('http://cdn.example.com/insecure.png'), '');
  assert.equal(sanitizePublicAssetUrl('https://127.0.0.1/a.png'), '');
  assert.equal(sanitizePublicAssetUrl('https://192.168.1.10/a.png'), '');
  assert.equal(sanitizePublicAssetUrl('https://localhost/a.png'), '');

  const rawItems = [
    { id: 'pending', status: 'generating', type: 'image', url: '' },
    { id: 'failed', status: 'failed', type: 'image', url: 'https://cdn.example.com/fail.png' },
    { id: 'img_data', status: 'completed', type: 'image', url: 'data:image/png;base64,AAA', canonicalKey: 'file:hero.png' },
    { id: 'img_pub', status: 'completed', type: 'image', url: 'https://cdn.example.com/hero.png', canonicalKey: 'file:hero.png', title: '主视觉 <script>alert(1)</script>' },
    { id: 'img_local', status: 'completed', type: 'image', url: 'file:///Users/alice/secret.png', title: '本地参考' },
  ];
  const lineageById = {
    img_pub: {
      prompt: 'Prompt with sk-secretkey999 and </script><img onerror=alert(1)>',
      model: 'nanobanana-2',
      aspectRatio: '9:16',
      references: [{ role: 'reference', label: 'Ref /Users/alice/ref.png', type: 'image', url: 'https://cdn.example.com/ref.png' }],
    },
  };

  const deduped = deduplicateHighlightAssets(rawItems, lineageById);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].id, 'img_pub');

  const snapshot = buildSessionShareSnapshot({
    sessionId: 'sess_share',
    sessionTitle: 'UGC 测试归档',
    items: rawItems,
    lineageById,
    generatedAt: '2026-12-02T12:00:00Z',
  });
  assert.equal(snapshot.schemaVersion, SHARE_SNAPSHOT_SCHEMA_VERSION);
  assert.equal(snapshot.highlights.length, 2);
  assert.equal(snapshot.highlights[0].url, 'https://cdn.example.com/hero.png');
  assert.equal(snapshot.highlights[1].url, '');
  assert.equal(snapshot.highlights[1].localAssetOmitted, true);
  assert.ok(snapshot.redactedCount >= 2);

  const og = buildShareOgMeta(snapshot, { shareUrl: 'https://share.example.com/s/1' });
  assert.equal(og.image, 'https://cdn.example.com/hero.png');
  assert.equal(og.tags.filter((t) => t.property === 'og:image').length, 1);
  assert.equal(og.tags.filter((t) => t.name === 'twitter:image').length, 1);
  assert.equal(og.title.includes('·'), false);
  assert.equal(og.description.includes('·'), false);

  const html = renderReadonlyShareHtml(snapshot, { shareUrl: 'https://share.example.com/s/1' });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), true);
  assert.equal(html.includes('<script'), false, 'Exported share HTML must contain zero script tags');
  assert.match(html, /Content-Security-Policy/);
  assert.equal(html.includes('sk-secretkey999'), false);
  assert.equal(html.includes('/Users/alice'), false);

  // Distinct local-file, viewer-asset, and extensionless query URLs must never collapse on route segment
  const queryAssets = [
    { id: 'lf1', status: 'completed', type: 'image', url: '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fout1.png' },
    { id: 'lf2', status: 'completed', type: 'image', url: '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fout2.png' },
    { id: 'va1', status: 'completed', type: 'image', url: '/omnimux-viewer/asset?p=AAA111' },
    { id: 'va2', status: 'completed', type: 'image', url: '/omnimux-viewer/asset?p=BBB222' },
    { id: 'r1', status: 'completed', type: 'image', url: '/render?id=1' },
    { id: 'r2', status: 'completed', type: 'image', url: '/render?id=2' },
  ];
  assert.equal(deduplicateHighlightAssets(queryAssets).length, 6);

  // Video-only share preserves sanitized thumbnail/posterUrl for OG card preview
  const videoOnlySnap = buildSessionShareSnapshot({
    sessionTitle: 'Video Only Session',
    items: [
      {
        id: 'vid_only',
        status: 'completed',
        type: 'video',
        url: 'https://cdn.example.com/vid.mp4',
        thumbnail: 'https://cdn.example.com/vid-poster.jpg?width=640',
      },
    ],
  });
  const vidOg = buildShareOgMeta(videoOnlySnap);
  assert.equal(videoOnlySnap.highlights[0].posterUrl, 'https://cdn.example.com/vid-poster.jpg?width=640');
  assert.equal(vidOg.image, 'https://cdn.example.com/vid-poster.jpg?width=640');
});

test('CSS & locales invariants: real DSW tokens only, zero backdrop-filter, zero undefined bg-elevated, 1:1 locales, zero middle dots', () => {
  assert.equal(HIGHLIGHTS_LINEAGE_CSS.includes('backdrop-filter'), false);
  assert.equal(HIGHLIGHTS_LINEAGE_CSS.includes('--dsw-alias-bg-elevated'), false);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/i.test(HIGHLIGHTS_LINEAGE_CSS), false, 'New CSS must not contain bare hex or rgba literals');
  assert.equal(HIGHLIGHTS_LINEAGE_CSS.includes('transition: all'), false, 'New CSS must never use transition: all');

  const stageRule = HIGHLIGHTS_LINEAGE_CSS.match(/\.omx-mv-gallery-card__stage\s*\{[^}]*\}/)?.[0] || '';
  assert.match(stageRule, /padding:\s*0\b/);
  const stageMediaRule = HIGHLIGHTS_LINEAGE_CSS.match(/\.omx-mv-gallery-card__stage\s*>\s*img,\s*\.omx-mv-gallery-card__stage\s*>\s*video\s*\{[^}]*\}/)?.[0] || '';
  assert.match(stageMediaRule, /object-fit:\s*cover/);

  const previewMediaRule = HIGHLIGHTS_LINEAGE_CSS.match(/\.omx-mv-lineage-preview\s*>\s*img,\s*\.omx-mv-lineage-preview\s*>\s*video\s*\{[^}]*\}/)?.[0] || '';
  assert.match(previewMediaRule, /object-fit:\s*contain/);
  const refMediaRule = HIGHLIGHTS_LINEAGE_CSS.match(/\.omx-mv-ref-card__thumb\s*>\s*img\s*\{[^}]*\}/)?.[0] || '';
  assert.match(refMediaRule, /object-fit:\s*contain/);

  assert.equal(HIGHLIGHTS_LINEAGE_CSS.includes('.omx-mv-gallery__header'), false, 'Legacy double gallery header CSS must be removed');
  assert.equal(HIGHLIGHTS_LINEAGE_CSS.includes('.omx-mv-mini-btn'), false, 'Legacy per-card mini button CSS must be removed');

  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zh).sort();
  assert.deepEqual(enKeys, zhKeys);
  for (const key of zhKeys) {
    assert.equal(zh[key].includes('·'), false, `zh[${key}] must not contain middle dot`);
    assert.equal(en[key].includes('·'), false, `en[${key}] must not contain middle dot`);
  }
});

test('gallery badge contrast in dark theme, broken-preview fallbacks, and lineage prompt box overflow guard', () => {
  assert.equal(HIGHLIGHTS_LINEAGE_CSS.includes('.omx-mv-gallery-card__badge'), false, 'Cover overlay badge CSS must be removed');
  const durationRule = HIGHLIGHTS_LINEAGE_CSS.match(/\.omx-mv-gallery-card__duration\s*\{[^}]*\}/)?.[0] || '';
  assert.match(durationRule, /color:\s*var\(--dsw-alias-label-tertiary\)/);
  assert.match(durationRule, /font-variant-numeric:\s*tabular-nums/);
  assert.doesNotMatch(durationRule, /position:\s*absolute/);
  assert.doesNotMatch(durationRule, /--dsw-alias-label-primary-foreground/);

  assert.equal(HIGHLIGHTS_LINEAGE_CSS.includes('.omx-mv-prompt-box'), false, 'Drawer CSS must not collide with Composer .omx-mv-prompt-box');
  const promptRule = HIGHLIGHTS_LINEAGE_CSS.match(/\.omx-mv-lineage-prompt\s*\{[^}]*\}/)?.[0] || '';
  assert.match(promptRule, /box-sizing:\s*border-box/);
  assert.match(promptRule, /max-width:\s*100%/);
  const bodyRule = HIGHLIGHTS_LINEAGE_CSS.match(/\.omx-mv-lineage-drawer__body\s*\{[^}]*\}/)?.[0] || '';
  assert.match(bodyRule, /overflow-x:\s*hidden/);

  const gallerySrc = readFileSync(new URL('./SessionHighlightsGallery.jsx', import.meta.url), 'utf8');
  assert.equal(gallerySrc.includes('data-omx-gallery-broken="true"'), true);
  assert.match(gallerySrc, /onError=\{.*markBroken/);
  assert.equal(gallerySrc.includes('omx-mv-mini-btn'), false);

  const drawerSrc = readFileSync(new URL('./MediaLineageDrawer.jsx', import.meta.url), 'utf8');
  assert.equal(drawerSrc.includes('omx-mv-lineage-prompt'), true);
  assert.equal(drawerSrc.includes('omx-mv-prompt-box'), false);
  assert.equal(drawerSrc.includes('data-omx-lineage-preview-broken="true"'), true);
  assert.match(drawerSrc, /setBrokenPreviewKey\(previewKey\)/);
});
