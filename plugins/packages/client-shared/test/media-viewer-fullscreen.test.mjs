import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createMediaViewerStore,
  MEDIA_VIEWER_STORAGE_KEY,
} from '../src/media-viewer-store.js';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe('MediaViewerStore fullscreen preview state', () => {
  it('tracks fullscreen host count idempotently and clears open state when last host unmounts', () => {
    const store = createMediaViewerStore();
    assert.equal(store.hasFullscreenHost(), false);

    const stopA = store.registerFullscreenHost();
    const stopB = store.registerFullscreenHost();
    assert.equal(store.hasFullscreenHost(), true);

    const opened = store.openFullscreenPreview({
      item: { id: 'img-1', url: 'https://example.test/1.png', title: '图1' },
      source: 'viewer-card',
    });
    assert.equal(opened, true);
    assert.equal(store.getSnapshot().fullscreenPreview.open, true);

    const events = [];
    const unsubscribe = store.subscribe((next) => events.push(next.fullscreenPreview.open));

    // 重复调用卸载函数不得多减计数
    stopA();
    stopA();
    assert.equal(store.hasFullscreenHost(), true);
    assert.equal(store.getSnapshot().fullscreenPreview.open, true);
    assert.equal(events.length, 0);

    stopB();
    unsubscribe();
    assert.equal(store.hasFullscreenHost(), false);
    assert.equal(store.getSnapshot().fullscreenPreview.open, false);
    assert.equal(store.getSnapshot().fullscreenPreview.items.length, 0);
    assert.deepEqual(events, [false]);
  });

  it('does not pollute mediaList on open and does not persist fullscreenPreview to localStorage', () => {
    const prevWindow = globalThis.window;
    const storage = createMemoryStorage();
    globalThis.window = { localStorage: storage };
    try {
      const store = createMediaViewerStore();
      store.registerFullscreenHost();
      store.openFullscreenPreview({
        items: [
          { id: 'v1', url: 'https://example.test/a.png', title: 'A' },
          { id: 'v2', url: 'https://example.test/b.png', title: 'B' },
        ],
        activeId: 'v2',
        source: 'chat-attachment',
        sessionId: 'sess-1',
      });

      const snap = store.getSnapshot();
      assert.equal(snap.mediaList.length, 0);
      assert.equal(snap.fullscreenPreview.open, true);
      assert.equal(snap.fullscreenPreview.activeId, 'v2');
      assert.equal(snap.fullscreenPreview.sessionId, 'sess-1');

      const persistedRaw = storage.getItem(MEDIA_VIEWER_STORAGE_KEY);
      assert.ok(persistedRaw);
      const persisted = JSON.parse(persistedRaw);
      assert.equal('fullscreenPreview' in persisted, false);
    } finally {
      globalThis.window = prevWindow;
    }
  });

  it('preserves zoom on fullscreen item switch and mirrors updateMedia patches into fullscreen items', () => {
    const store = createMediaViewerStore();
    store.registerFullscreenHost();
    store.openFullscreenPreview({
      item: { id: 'orig', url: 'https://example.test/orig.png', title: '原图' },
    });
    store.setZoom(160);

    const task = {
      id: 'task-1',
      status: 'generating',
      type: 'image',
      url: '',
      title: '换背景',
    };
    store.addMedia(task);
    store.appendFullscreenItem(task, { activate: true });
    assert.equal(store.getSnapshot().fullscreenPreview.activeId, 'task-1');
    assert.equal(store.getSnapshot().zoom, 160);

    store.updateMedia('task-1', {
      status: 'completed',
      url: 'https://example.test/edited.png',
    });

    const mediaRow = store.getSnapshot().mediaList.find((m) => m.id === 'task-1');
    const fpRow = store.getSnapshot().fullscreenPreview.items.find((m) => m.id === 'task-1');
    assert.equal(mediaRow?.status, 'completed');
    assert.equal(fpRow?.status, 'completed');
    assert.equal(fpRow?.url, 'https://example.test/edited.png');

    store.setFullscreenActiveId('orig');
    assert.equal(store.getSnapshot().fullscreenPreview.activeId, 'orig');
    assert.equal(store.getSnapshot().zoom, 160);
  });

  it('cancels draft annotations across all fullscreen items on closeFullscreenPreview while keeping saved annotations', () => {
    const store = createMediaViewerStore();
    store.registerFullscreenHost();
    store.openFullscreenPreview({
      items: [
        { id: 'pic-9', url: 'https://example.test/9.png' },
        { id: 'pic-10', url: 'https://example.test/10.png' },
      ],
      activeId: 'pic-9',
    });
    store.setAnnotating(true);
    const savedDraft = store.addDraftAnnotation('pic-9', { xPercent: 20, yPercent: 30 });
    store.commitAnnotation('pic-9', savedDraft.id, '换颜色');
    store.addDraftAnnotation('pic-9', { xPercent: 60, yPercent: 70 });
    store.setFullscreenActiveId('pic-10');

    store.closeFullscreenPreview();
    assert.equal(store.getSnapshot().isAnnotating, false);
    const remaining = store.getAnnotations('pic-9');
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].status, 'saved');
    assert.equal(remaining[0].text, '换颜色');
  });
});
