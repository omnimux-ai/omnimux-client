import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createSessionPageStore,
  isValidSessionBindingId,
  SESSION_PAGE_STORE_VERSION,
} from './SessionPageStore.ts';

function makeTempFile() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-session-pages-'));
  return { dir, filePath: join(dir, 'session-pages.json') };
}

function makeProject() {
  return {
    schemaVersion: 2,
    id: 'proj-1',
    title: '演示项目',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    activePageId: 'page-1',
    path: '/tmp/proj-1',
    pages: [
      { id: 'page-1', title: '创作页 1', createdAt: '', updatedAt: '', canvasWorkspaceId: 'ws_page_1' },
      { id: 'page-2', title: '创作页 2', createdAt: '', updatedAt: '', canvasWorkspaceId: 'ws_page_2' },
    ],
  };
}

test('isValidSessionBindingId rejects empty, default, whitespace and overlong IDs', () => {
  assert.equal(isValidSessionBindingId('sess-a'), true);
  assert.equal(isValidSessionBindingId('  sess-b  '), true);
  assert.equal(isValidSessionBindingId(''), false);
  assert.equal(isValidSessionBindingId('   '), false);
  assert.equal(isValidSessionBindingId('default'), false);
  assert.equal(isValidSessionBindingId('bad id'), false);
  assert.equal(isValidSessionBindingId('bad\nid'), false);
  assert.equal(isValidSessionBindingId('a'.repeat(161)), false);
});

test('SessionPageStore isolates per-session bindings, persists asynchronously, and reloads cleanly', async () => {
  const { dir, filePath } = makeTempFile();
  try {
    const store = createSessionPageStore({ filePath });
    store.set({
      sessionId: 'sess-a',
      projectId: 'proj-1',
      projectPath: '/tmp/proj-1',
      pageId: 'page-1',
      canvasWorkspaceId: 'ws_page_1',
    });
    store.set({
      sessionId: 'sess-b',
      projectId: 'proj-1',
      projectPath: '/tmp/proj-1',
      pageId: 'page-2',
      canvasWorkspaceId: 'ws_page_2',
    });
    await store.flush();

    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    assert.equal(raw.version, SESSION_PAGE_STORE_VERSION);
    assert.equal(raw.bindings['sess-a'].canvasWorkspaceId, 'ws_page_1');
    assert.equal(raw.bindings['sess-b'].canvasWorkspaceId, 'ws_page_2');

    const reloaded = createSessionPageStore({ filePath });
    const project = makeProject();
    assert.equal(reloaded.resolveForProject('sess-a', project).page.id, 'page-1');
    assert.equal(reloaded.resolveForProject('sess-a', project).source, 'session');
    assert.equal(reloaded.resolveForProject('sess-b', project).page.id, 'page-2');
    assert.equal(reloaded.resolveForProject('sess-b', project).source, 'session');
    assert.equal(reloaded.resolveForProject('sess-c', project).page.id, 'page-1');
    assert.equal(reloaded.resolveForProject('sess-c', project).source, 'project-default');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionPageStore falls back on deleted page or foreign projectId', async () => {
  const { dir, filePath } = makeTempFile();
  try {
    const store = createSessionPageStore({ filePath });
    store.set({
      sessionId: 'sess-deleted',
      projectId: 'proj-1',
      pageId: 'page-deleted',
      canvasWorkspaceId: 'ws_deleted',
    });
    store.set({
      sessionId: 'sess-other-project',
      projectId: 'proj-2',
      pageId: 'page-2',
      canvasWorkspaceId: 'ws_page_2',
    });
    await store.flush();

    const project = makeProject();
    const deletedResolved = store.resolveForProject('sess-deleted', project);
    assert.equal(deletedResolved.source, 'project-default');
    assert.equal(deletedResolved.page.id, 'page-1');

    const foreignResolved = store.resolveForProject('sess-other-project', project);
    assert.equal(foreignResolved.source, 'project-default');
    assert.equal(foreignResolved.page.id, 'page-1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SessionPageStore handles soft occupancy lists, workspace removal, LRU eviction, and corrupt file recovery', async () => {
  const { dir, filePath } = makeTempFile();
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    writeFileSync(filePath, '{corrupt json', 'utf8');
    const recovered = createSessionPageStore({ filePath, maxEntries: 2 });
    assert.equal(warnings.length, 1);

    recovered.set({ sessionId: 'sess-1', projectId: 'p1', pageId: 'pg1', canvasWorkspaceId: 'ws_1' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    recovered.set({ sessionId: 'sess-2', projectId: 'p1', pageId: 'pg1', canvasWorkspaceId: 'ws_1' });
    assert.deepEqual(
      recovered.listSessionsForCanvas('ws_1', { excludeSessionId: 'sess-1' }).map((b) => b.sessionId),
      ['sess-2'],
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    recovered.set({ sessionId: 'sess-3', projectId: 'p1', pageId: 'pg2', canvasWorkspaceId: 'ws_2' });
    await recovered.flush();

    assert.equal(recovered.get('sess-1'), null, 'oldest binding evicted by LRU cap');
    assert.ok(recovered.get('sess-2'));
    assert.ok(recovered.get('sess-3'));
    assert.equal(recovered.removeByCanvasWorkspaceId('ws_1'), 1);
    assert.equal(recovered.get('sess-2'), null);
    assert.equal(recovered.listSessionsForProject('p1').length, 1);
  } finally {
    console.warn = origWarn;
    rmSync(dir, { recursive: true, force: true });
  }
});
