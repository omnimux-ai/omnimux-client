import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildPastedCanvasNodes,
  CANVAS_CLIPBOARD_MIME,
  classifyClipboardSnapshot,
  extractClipboardSnapshot,
  MAX_PASTED_TEXT_BYTES,
  MAX_PASTED_TEXT_CHARS,
  shouldHandleCanvasClipboardEvent,
} from './canvasPastePolicy.ts';
import { readNodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
import { sanitizeNodes } from '../../bridge/persistSanitize.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '../../../..');
const pluginRequire = createRequire(join(pluginRoot, 'package.json'));

function compileCanvasStore() {
  const result = buildSync({
    entryPoints: [join(here, '../../store/canvasStore.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    packages: 'external',
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(pluginRequire, mod, mod.exports);
  return mod.exports;
}

const { useCanvasStore } = compileCanvasStore();

function makeEl(opts = {}) {
  return {
    tagName: opts.tagName ?? 'DIV',
    isContentEditable: Boolean(opts.isContentEditable),
    contentEditable: opts.contentEditable,
    getAttribute: (name) => (name === 'contenteditable' ? (opts.contentEditable ?? null) : null),
    closest: (sel) => Boolean(opts.closestMatch?.(sel)),
  };
}

test('shouldHandleCanvasClipboardEvent: protects inputs, editors, modals, director, outside canvas, and text selections', () => {
  const canvasDiv = makeEl({ closestMatch: (sel) => sel.includes('.wf-canvas-editor') });
  const chatTextarea = makeEl({ tagName: 'TEXTAREA', closestMatch: (sel) => sel.includes('textarea') });
  const outsideDiv = makeEl({ tagName: 'DIV', closestMatch: () => false });
  const cmDiv = makeEl({ tagName: 'DIV', closestMatch: (sel) => sel.includes('.cm-editor') || sel.includes('.wf-canvas-editor') });
  const editableDiv = makeEl({ isContentEditable: true, closestMatch: (sel) => sel.includes('.wf-canvas-editor') });

  assert.equal(shouldHandleCanvasClipboardEvent({ target: canvasDiv, activeElement: canvasDiv, hasOpenModal: false }), true);
  assert.equal(shouldHandleCanvasClipboardEvent({ defaultPrevented: true, target: canvasDiv, activeElement: canvasDiv, hasOpenModal: false }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: canvasDiv, activeElement: canvasDiv, hasOpenModal: false, isCanvasVisible: false }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: canvasDiv, activeElement: canvasDiv, hasOpenModal: true }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: chatTextarea, activeElement: chatTextarea, hasOpenModal: false }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: canvasDiv, activeElement: chatTextarea, hasOpenModal: false }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: cmDiv, activeElement: cmDiv, hasOpenModal: false }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: editableDiv, activeElement: editableDiv, hasOpenModal: false }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: outsideDiv, activeElement: outsideDiv, hasOpenModal: false }), false);
  assert.equal(shouldHandleCanvasClipboardEvent({ target: canvasDiv, activeElement: outsideDiv, hasOpenModal: false }), false);

  // Copy allows native selection copy when text is highlighted
  assert.equal(
    shouldHandleCanvasClipboardEvent({
      target: canvasDiv,
      activeElement: canvasDiv,
      hasOpenModal: false,
      requireNoTextSelection: true,
      selectedText: 'highlighted prose',
    }),
    false,
  );
  assert.equal(
    shouldHandleCanvasClipboardEvent({
      target: canvasDiv,
      activeElement: canvasDiv,
      hasOpenModal: false,
      requireNoTextSelection: true,
      selectedText: '   ',
    }),
    true,
  );
});

test('extractClipboardSnapshot & classifyClipboardSnapshot: respects priority, skips Finder filename text, handles batches and limits', () => {
  const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', { type: 'image/png' });
  const mp4File = new File([new Uint8Array(64)], 'demo-reel.mp4', { type: 'video/mp4' });
  const wavFile = new File([new Uint8Array(64)], 'narration.wav', { type: 'audio/wav' });
  const mdFile = new File(['# Scene 1\nAction'], 'script.md', { type: 'text/markdown' });
  const zipFile = new File([new Uint8Array(32)], 'archive.zip', { type: 'application/zip' });
  const svgFile = new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' });

  // 1. Matching in-canvas token takes priority over stale files/text
  const canvasSnap = extractClipboardSnapshot({
    getData: (fmt) => (fmt === CANVAS_CLIPBOARD_MIME ? 'tok-123' : 'stale text'),
    items: [{ kind: 'file', getAsFile: () => pngFile }],
  });
  const dCanvas = classifyClipboardSnapshot(canvasSnap, {
    activeCanvasToken: 'tok-123',
    hasInIslandNodes: true,
  });
  assert.equal(dCanvas.kind, 'canvas-nodes');

  // 2. Stale/mismatched token + newer external file -> external file wins!
  const staleTokenSnap = extractClipboardSnapshot({
    getData: (fmt) => (fmt === CANVAS_CLIPBOARD_MIME ? 'tok-old' : 'demo-reel.mp4'),
    items: [{ kind: 'file', getAsFile: () => mp4File }],
  });
  const dLocal = classifyClipboardSnapshot(staleTokenSnap, {
    activeCanvasToken: 'tok-123',
    hasInIslandNodes: true,
    getNativePath: (file) => (file === mp4File ? '/fixtures/Movies/demo-reel.mp4' : ''),
  });
  assert.equal(dLocal.kind, 'entries');
  assert.equal(dLocal.entries.length, 1);
  assert.equal(dLocal.entries[0].kind, 'local-media');
  assert.equal(dLocal.entries[0].draft.materialType, 'video');
  assert.equal(dLocal.entries[0].draft.realPath, '/fixtures/Movies/demo-reel.mp4');

  // 3. Screenshot blob without native path -> upload-media with blank displayLabel (NodeHeader fallback)
  const screenshotSnap = extractClipboardSnapshot({
    getData: () => '',
    items: [{ kind: 'file', getAsFile: () => pngFile }],
  });
  const dScreenshot = classifyClipboardSnapshot(screenshotSnap, {
    activeCanvasToken: 'tok-123',
    hasInIslandNodes: true,
    getNativePath: () => '',
  });
  assert.equal(dScreenshot.kind, 'entries');
  assert.equal(dScreenshot.entries[0].kind, 'upload-media');
  assert.equal(dScreenshot.entries[0].materialType, 'image');
  assert.equal(dScreenshot.entries[0].displayLabel, '');

  // 4. Mixed batch with directory, zip, svg, video, audio, image, md
  const mixedSnap = extractClipboardSnapshot({
    getData: () => '',
    items: [
      { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => null },
      { kind: 'file', getAsFile: () => mp4File },
      { kind: 'file', getAsFile: () => wavFile },
      { kind: 'file', getAsFile: () => pngFile },
      { kind: 'file', getAsFile: () => mdFile },
      { kind: 'file', getAsFile: () => zipFile },
      { kind: 'file', getAsFile: () => svgFile },
    ],
  });
  const dMixed = classifyClipboardSnapshot(mixedSnap, {
    activeCanvasToken: null,
    hasInIslandNodes: false,
    getNativePath: () => '',
  });
  assert.equal(dMixed.kind, 'entries');
  assert.equal(dMixed.entries.length, 4);
  assert.deepEqual(
    dMixed.entries.map((e) => e.kind),
    ['upload-media', 'upload-media', 'upload-media', 'text-file'],
  );
  assert.equal(dMixed.unsupportedCount, 3); // directory + zip + svg

  // 5. Oversized text file and oversized plain text rejected
  const hugeTxt = new File(['a'.repeat(MAX_PASTED_TEXT_BYTES + 1)], 'huge.txt', { type: 'text/plain' });
  const dHugeTxt = classifyClipboardSnapshot(
    { canvasToken: '', files: [hugeTxt], skippedDirectoryCount: 0, plainText: '' },
    { activeCanvasToken: null, hasInIslandNodes: false },
  );
  assert.equal(dHugeTxt.kind, 'entries');
  assert.equal(dHugeTxt.entries.length, 0);
  assert.equal(dHugeTxt.textTooLargeCount, 1);

  const dHugePlain = classifyClipboardSnapshot(
    { canvasToken: '', files: [], skippedDirectoryCount: 0, plainText: 'x'.repeat(MAX_PASTED_TEXT_CHARS + 1) },
    { activeCanvasToken: null, hasInIslandNodes: false },
  );
  assert.deepEqual(dHugePlain, { kind: 'rejected', reason: 'textTooLarge' });

  // 6. Plain text & whitespace-only fallback
  const dPlain = classifyClipboardSnapshot(
    { canvasToken: '', files: [], skippedDirectoryCount: 0, plainText: '  hello scene  ' },
    { activeCanvasToken: null, hasInIslandNodes: true },
  );
  assert.deepEqual(dPlain, { kind: 'plain-text', text: '  hello scene  ' });

  const dFallback = classifyClipboardSnapshot(
    { canvasToken: '', files: [], skippedDirectoryCount: 0, plainText: '   ' },
    { activeCanvasToken: null, hasInIslandNodes: true },
  );
  assert.equal(dFallback.kind, 'canvas-nodes');

  const dEmpty = classifyClipboardSnapshot(
    { canvasToken: '', files: [], skippedDirectoryCount: 0, plainText: '   ' },
    { activeCanvasToken: null, hasInIslandNodes: false },
  );
  assert.equal(dEmpty.kind, 'empty');
});

test('buildPastedCanvasNodes: produces ready nodes for all 4 modalities, avoids overlap, sanitizes cleanly, and supports single-step undo', () => {
  useCanvasStore.getState().resetStore();

  const created = buildPastedCanvasNodes(
    [
      {
        kind: 'media',
        draft: {
          id: 'ws_p:assets/imported/shot-1.mp4',
          name: 'shot-1.mp4',
          mime: 'video/mp4',
          size: 4096,
          materialType: 'video',
          relativePath: 'assets/imported/shot-1.mp4',
          workspaceId: 'ws_p',
          assetId: 'ast_v1',
          sha256: 'a'.repeat(64),
          previewUrl: `/omnimux-workflow/api/workspaces/ws_p/file?rel=assets%2Fimported%2Fshot-1.mp4&rev=${encodeURIComponent(`sha256:${'a'.repeat(64)}`)}`,
        },
      },
      {
        kind: 'media',
        draft: {
          id: 'local-audio',
          name: 'bgm.mp3',
          mime: 'audio/mpeg',
          size: 2048,
          realPath: '/tmp/bgm.mp3',
          materialType: 'audio',
          previewUrl: '/omnimux-workflow/api/local-file?path=%2Ftmp%2Fbgm.mp3',
        },
      },
      {
        kind: 'media',
        draft: {
          id: 'ws_p:assets/imported/img-1.png',
          name: 'pasted-image-1234.png',
          mime: 'image/png',
          size: 1024,
          materialType: 'image',
          relativePath: 'assets/imported/img-1.png',
          workspaceId: 'ws_p',
          assetId: 'ast_i1',
          sha256: 'b'.repeat(64),
          previewUrl: `/omnimux-workflow/api/workspaces/ws_p/file?rel=assets%2Fimported%2Fimg-1.png&rev=${encodeURIComponent(`sha256:${'b'.repeat(64)}`)}`,
        },
        labelOverride: '',
      },
      {
        kind: 'text',
        content: 'Narrator reads the opening title',
      },
    ],
    {
      anchorCenter: { x: 600, y: 400 },
      existingNodes: [],
      zoom: 1,
    },
  );

  assert.equal(created.length, 4);
  assert.deepEqual(
    created.map((n) => n.data.materialType),
    ['video', 'audio', 'image', 'text'],
  );
  assert.equal(created[2].data.label, '');
  assert.equal(created[3].data.nodeKind, 'import');
  assert.equal(created[3].data.selectedTool, 'text-editor');
  assert.equal(created[3].data.status, 'ready');
  assert.equal(created[3].data.prompt, undefined);

  // Downstream readiness for all 4 types
  for (const node of created) {
    const src = readNodeInputSource(node, 'ws_p');
    assert.equal(src.availability, 'ready', `node ${node.data.materialType} must be ready downstream`);
  }

  // Vertical spacing ensures no two pasted nodes overlap
  for (let i = 1; i < created.length; i += 1) {
    assert.ok(created[i].position.y > created[i - 1].position.y);
  }

  // Persistence sanitization strips realPath & zero blob URLs
  const sanitized = sanitizeNodes(created, { workspaceId: 'ws_p' });
  assert.equal(JSON.stringify(sanitized).includes('blob:'), false);
  assert.equal(sanitized[0].data.relativePath, 'assets/imported/shot-1.mp4');
  assert.equal(sanitized[1].data.realPath, undefined);
  assert.equal(sanitized[3].data.content, 'Narrator reads the opening title');

  // Consecutive viewport paste avoids already-placed nodes
  const second = buildPastedCanvasNodes(
    [{ kind: 'text', content: 'Second pasted note' }],
    { anchorCenter: { x: 600, y: 400 }, existingNodes: created, zoom: 1 },
  );
  assert.equal(second.length, 1);
  assert.notDeepEqual(second[0].position, created[0].position);

  // Single-step undo removes entire batch cleanly
  const applied = useCanvasStore.getState().applyCanvasInputMutation(
    { addNodes: created },
    { undoStep: true },
  );
  assert.equal(applied.status, 'allowed');
  assert.equal(useCanvasStore.getState().nodes.length, 4);
  useCanvasStore.getState().undo();
  assert.equal(useCanvasStore.getState().nodes.length, 0);
});
