import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildDroppedCanvasNodes,
  classifyDroppedFiles,
  countDraggedFileItems,
  DROP_GRID_GAP_X,
  DROP_GRID_GAP_Y,
  extractDroppedFilesSnapshot,
  isDropTargetBlocked,
  isExternalFileDrag,
} from './canvasDropPolicy.ts';
import { MAX_PASTED_TEXT_BYTES } from './canvasPastePolicy.ts';
import { MAX_DROPPED_TABLE_BYTES } from './tableFileParser.ts';
import { MEDIA_BYTES_SAVE_LIMITS } from '../../../shared/projectAssets.ts';
import { readNodeInputSource } from '../../../shared/graph/nodeInputSource.ts';
import { resolveNodeDimensions } from './nodeVisualMath.ts';
import { buildTableDocument } from '../../../shared/types/htable.ts';

function makeFile(name, mime, bytesOrSize = 32) {
  if (typeof bytesOrSize === 'string') {
    return new File([bytesOrSize], name, { type: mime });
  }
  const f = new File([new Uint8Array(Math.min(bytesOrSize, 64))], name, { type: mime });
  if (bytesOrSize > 64) {
    Object.defineProperty(f, 'size', { value: bytesOrSize });
  }
  return f;
}

test('isExternalFileDrag & countDraggedFileItems: distinguishes OS files from internal JSON drags', () => {
  assert.equal(isExternalFileDrag({ types: ['Files'], items: [{ kind: 'file' }, { kind: 'file' }] }), true);
  assert.equal(countDraggedFileItems({ types: ['Files'], items: [{ kind: 'file' }, { kind: 'file' }] }), 2);
  assert.equal(isExternalFileDrag({ types: ['Files'], items: [] }), true);
  assert.equal(isExternalFileDrag({ types: ['application/json'] }), false);
  assert.equal(isExternalFileDrag({ types: ['application/json', 'Files'], items: [{ kind: 'string' }] }), false);
  assert.equal(isExternalFileDrag({ types: ['application/json', 'Files'], items: [{ kind: 'file' }] }), true);
  assert.equal(isExternalFileDrag(null), false);
});

test('isDropTargetBlocked: blocks modals, drawers, picker dropzones, and droppable MaterialNodes', () => {
  const makeTarget = (match) => ({ closest: (sel) => sel.split(',').some((part) => part.trim() === match) });
  assert.equal(isDropTargetBlocked(makeTarget('.wf-modal-overlay'), false), true);
  assert.equal(isDropTargetBlocked(makeTarget('.wf-assets-drawer-root'), false), true);
  assert.equal(isDropTargetBlocked(makeTarget('.wf-assets-drawer'), false), false);
  assert.equal(isDropTargetBlocked(makeTarget('.wf-picker-dropzone'), false), true);
  assert.equal(isDropTargetBlocked(makeTarget('[data-accepts-file-drop="true"]'), false), true);
  assert.equal(isDropTargetBlocked(makeTarget('.react-flow__pane'), false), false);
  assert.equal(isDropTargetBlocked(makeTarget('.react-flow__pane'), true), true);
});

test('extractDroppedFilesSnapshot: filters directories via webkitGetAsEntry', () => {
  const okFile = makeFile('shot.png', 'image/png', 16);
  const snap = extractDroppedFilesSnapshot({
    items: [
      { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => makeFile('folder', '', 0) },
      { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }), getAsFile: () => okFile },
    ],
  });
  assert.equal(snap.skippedDirectoryCount, 1);
  assert.deepEqual(snap.files, [okFile]);
});

test('classifyDroppedFiles: routes all supported formats, rejects SVG/unknown/oversized, falls back tif/tiff/heif to upload', () => {
  const png = makeFile('hero.png', 'image/png');
  const tif = makeFile('scan.tiff', 'image/tiff');
  const heif = makeFile('photo.heif', 'image/heif');
  const mp4 = makeFile('clip.mp4', 'video/mp4');
  const wav = makeFile('bgm.wav', 'audio/wav');
  const md = makeFile('notes.md', 'text/markdown', '# Title');
  const srt = makeFile('sub.srt', 'application/x-subrip', '1\n00:00:00,000 --> 00:00:01,000\nHi');
  const jsonLocal = makeFile('params.json', 'application/json', '{"prompt":"cat"}');
  const jsonBrowser = makeFile('inline.json', 'application/json', '{"prompt":"dog"}');
  const csv = makeFile('shots.csv', 'text/csv', 'a,b\n1,2');
  const tsv = makeFile('shots.tsv', 'text/tab-separated-values', 'a\tb\n1\t2');
  const htable = makeFile('board.htable', 'application/json', '{"version":1,"columns":[],"rows":[]}');
  const svg = makeFile('icon.svg', 'image/svg+xml', '<svg/>');
  const svgDisguised = makeFile('fake.png', 'image/svg+xml', '<svg/>');
  const pdf = makeFile('doc.pdf', 'application/pdf');
  const hugeMedia = makeFile('huge.mp4', 'video/mp4', MEDIA_BYTES_SAVE_LIMITS.bytes + 1);
  const hugeText = makeFile('huge.txt', 'text/plain', MAX_PASTED_TEXT_BYTES + 1);
  const hugeTable = makeFile('huge.csv', 'text/csv', MAX_DROPPED_TABLE_BYTES + 1);

  const nativeMap = new Map([
    [png, '/fixtures/hero.png'],
    [tif, '/fixtures/scan.tiff'],
    [heif, '/fixtures/photo.heif'],
    [jsonLocal, '/fixtures/params.json'],
    [svg, '/fixtures/icon.svg'],
  ]);

  const result = classifyDroppedFiles(
    {
      files: [
        png, tif, heif, mp4, wav, md, srt, jsonLocal, jsonBrowser,
        csv, tsv, htable, svg, svgDisguised, pdf, hugeMedia, hugeText, hugeTable,
      ],
      skippedDirectoryCount: 1,
    },
    { getNativePath: (file) => nativeMap.get(file) ?? '' },
  );

  assert.deepEqual(
    result.entries.map((entry) => [entry.file.name, entry.kind, entry.contentFormat ?? entry.materialType ?? (entry.localDraft ? 'local' : '')]),
    [
      ['hero.png', 'upload-media', 'image'],
      ['scan.tiff', 'upload-media', 'image'],
      ['photo.heif', 'upload-media', 'image'],
      ['clip.mp4', 'upload-media', 'video'],
      ['bgm.wav', 'upload-media', 'audio'],
      ['notes.md', 'text-file', ''],
      ['sub.srt', 'text-file', 'srt'],
      ['params.json', 'document-file', ''],
      ['inline.json', 'document-file', ''],
      ['shots.csv', 'table-file', ''],
      ['shots.tsv', 'table-file', ''],
      ['board.htable', 'table-file', ''],
    ],
  );
  // skipped dir (1) + svg (1) + disguised svg (1) + pdf (1) = 4
  assert.equal(result.unsupportedCount, 4);
  assert.equal(result.mediaTooLargeCount, 1);
  assert.equal(result.textTooLargeCount, 1);
  assert.equal(result.tableTooLargeCount, 1);
});

test('buildDroppedCanvasNodes: centers single node and arranges multi-node batch in non-overlapping 3-column grid', () => {
  const single = buildDroppedCanvasNodes(
    [{ kind: 'text', label: 'script', content: 'Hello world' }],
    { dropPosition: { x: 500, y: 400 } },
  );
  assert.equal(single.length, 1);
  const singleDims = resolveNodeDimensions(single[0]);
  assert.equal(single[0].position.x, Math.round(500 - singleDims.width / 2));
  assert.equal(single[0].position.y, Math.round(400 - singleDims.height / 2));
  assert.equal(readNodeInputSource(single[0]).availability, 'ready');

  const doc = buildTableDocument({
    title: 'shots',
    columns: [{ title: '画面', type: 'text' }],
    rows: [{ cells: ['开场全景'] }],
  });
  const batch = buildDroppedCanvasNodes(
    [
      { kind: 'text', label: 'notes', content: 'Scene 1' },
      { kind: 'text', label: 'sub', content: '1\n00:00:00,000 --> 00:00:01,000\nHi', contentFormat: 'srt' },
      { kind: 'document-inline', name: 'params.json', label: 'params', documentText: '{"prompt":"sunrise"}', size: 20 },
      { kind: 'table', tableId: 'tbl_123456789012', tablePath: '.omnimux/tables/tbl_123456789012.htable', document: doc, contentRev: 1 },
    ],
    { dropPosition: { x: 600, y: 500 } },
  );

  assert.equal(batch.length, 4);
  assert.equal(batch[1].data.contentFormat, 'srt');
  assert.equal(readNodeInputSource(batch[2]).availability, 'ready');
  assert.equal(batch[3].type, 'table');
  assert.equal(batch[3].data.rowCount, 1);

  // Verify zero pairwise overlap across all nodes including headers.
  const boxes = batch.map((node) => {
    const dims = resolveNodeDimensions(node);
    return {
      left: node.position.x,
      right: node.position.x + dims.width,
      top: node.position.y - dims.headerOffset,
      bottom: node.position.y + dims.height,
    };
  });
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      assert.equal(overlap, false, `nodes ${i} and ${j} overlap`);
    }
  }
  assert.ok(batch[1].position.x - (batch[0].position.x + resolveNodeDimensions(batch[0]).width) >= DROP_GRID_GAP_X);
  assert.ok(batch[3].position.y - resolveNodeDimensions(batch[3]).headerOffset - (batch[0].position.y + resolveNodeDimensions(batch[0]).height) >= DROP_GRID_GAP_Y);
});
