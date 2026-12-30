import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectCoverService } from './ProjectCoverService.ts';
test('summaries are shared, versioned, survive restart and preserve stable order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cover-service-'));
  try {
    const file = join(dir, 'canvas.json');
    let reads = 0;
    let nodes = [{ id: 'a', data: { materialType: 'image', mediaUrl: 'https://e.test/a.png' } }];
    writeFileSync(file, '1');
    const store = { workspacesDir: dir, canvasFileOf: () => file, get: () => { reads++; return { nodes }; } };
    const project = { pages: [{ id: 'page', canvasWorkspaceId: 'ws_a' }] };
    let enrich = createProjectCoverService(store);
    assert.equal(enrich(project).cover.nodeId, 'a');
    assert.deepEqual(enrich(project).cover, enrich(project).pages[0].cover);
    assert.equal(reads, 1);
    enrich = createProjectCoverService(store);
    assert.equal(enrich(project).cover.nodeId, 'a');
    assert.equal(reads, 1);
    nodes = [{ id: 'b', data: { materialType: 'audio', mediaUrl: 'https://e.test/b.wav' } }, ...nodes];
    writeFileSync(file, '22');
    assert.equal(enrich(project).cover.nodeId, 'a');
    nodes = nodes.slice(0, 1);
    writeFileSync(file, '333');
    assert.equal(enrich(project).cover.nodeId, 'b');
    rmSync(file);
    assert.deepEqual(enrich(project).cover, { kind: 'empty', unavailable: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('source versions refresh independently of canvas and missing posters preserve video fallback', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cover-source-'));
  try {
    const file = join(dir, 'canvas.json'); writeFileSync(file, '1');
    let reads = 0, revision = 'one', missingPoster = false;
    const store = { workspacesDir: dir, canvasFileOf: () => file, get: () => { reads++; return { nodes: [{ id: 'video', data: { materialType: 'video', mediaUrl: 'https://e.test/body.mp4', thumbnailUrl: 'https://e.test/poster.png' } }] }; } };
    const enrich = createProjectCoverService(store, (url) => { if (missingPoster && url.endsWith('png')) throw new Error('missing'); return revision; });
    const project = { pages: [{ id: 'page', canvasWorkspaceId: 'ws_a' }] };
    const first = enrich(project).cover;
    revision = 'two';
    assert.notEqual(enrich(project).cover.sourceRevision, first.sourceRevision);
    assert.equal(reads, 1);
    missingPoster = true;
    const cover = enrich(project).cover;
    assert.equal(cover.thumbnailUrl, undefined);
    assert.equal(cover.mediaUrl, 'https://e.test/body.mp4');
    assert.equal(cover.unavailable, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('corrupt cached fields never escape into a response', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cover-corrupt-'));
  try {
    mkdirSync(join(dir, 'ws_a'));
    writeFileSync(join(dir, 'ws_a', 'cover-summary.json'), JSON.stringify({ schemaVersion: 1, stamp: 'x', order: [null], cover: { kind: 'image', thumbnailUrl: 'javascript:bad' } }));
    const enrich = createProjectCoverService({ workspacesDir: dir, canvasFileOf: () => { throw new Error('unreadable'); } });
    assert.deepEqual(enrich({ pages: [{ id: 'page', canvasWorkspaceId: 'ws_a' }] }).cover, { kind: 'empty', unavailable: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('v1 cache migrates to v2 preserving order, deduplicates mediaRevision calls, and tracks item availability', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cover-v2-'));
  try {
    const wsDir = join(dir, 'ws_m');
    mkdirSync(wsDir);
    const file = join(wsDir, 'canvas.json');
    writeFileSync(file, 'v1');
    writeFileSync(join(wsDir, 'cover-summary.json'), JSON.stringify({
      schemaVersion: 1,
      stamp: 'old-stamp',
      order: ['second', 'first'],
      cover: { kind: 'image', nodeId: 'second', mediaUrl: 'https://e.test/2.png', thumbnailUrl: 'https://e.test/2.png' },
    }));
    const calls = new Map();
    let missingSecond = false;
    const nodes = [
      { id: 'first', data: { materialType: 'image', mediaUrl: 'https://e.test/1.png' } },
      { id: 'second', data: { materialType: 'image', mediaUrl: 'https://e.test/2.png' } },
      { id: 'third', data: { materialType: 'image', mediaUrl: 'https://e.test/3.png' } },
      { id: 'fourth', data: { materialType: 'image', mediaUrl: 'https://e.test/4.png' } },
    ];
    const store = { workspacesDir: dir, canvasFileOf: () => file, get: () => ({ nodes }) };
    const enrich = createProjectCoverService(store, (url) => {
      calls.set(url, (calls.get(url) || 0) + 1);
      if (missingSecond && url.endsWith('/2.png')) throw new Error('gone');
      return `rev:${url}`;
    });
    const project = { pages: [{ id: 'p1', canvasWorkspaceId: 'ws_m' }] };
    const first = enrich(project).cover;
    assert.equal(first.nodeId, 'second');
    assert.deepEqual(first.items.map((item) => item.nodeId), ['second', 'first', 'third']);
    assert.equal(calls.get('https://e.test/2.png'), 1, 'same URL shared by primary cover and items[0] must only call mediaRevision once');

    const saved = JSON.parse(readFileSync(join(wsDir, 'cover-summary.json'), 'utf8'));
    assert.equal(saved.schemaVersion, 2);
    assert.equal(saved.cover.items.length, 3);

    missingSecond = true;
    const afterMissing = enrich(project).cover;
    assert.equal(afterMissing.unavailable, true);
    assert.equal(afterMissing.items[0].unavailable, true);
    assert.equal(afterMissing.items[1].unavailable, undefined);
    assert.equal(afterMissing.items[2].unavailable, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
