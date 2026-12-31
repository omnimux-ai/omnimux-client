import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MEDIA_VIEWER_TAB_ID,
  createMediaViewerStore,
  getGlobalMediaViewerStore,
} from '../src/media-viewer-store.js';
import * as hubStore from '../src/media-viewer-store.js?bundle=hub';
import * as viewerStore from '../src/media-viewer-store.js?bundle=viewer';

describe('@omnimux/client-shared/media-viewer-store', () => {
  it('shares one global store instance via Symbol.for across separate bundles and tracks media and annotations', () => {
    assert.equal(MEDIA_VIEWER_TAB_ID, 'omnimux:media-viewer');
    assert.notEqual(hubStore.getGlobalMediaViewerStore, viewerStore.getGlobalMediaViewerStore);
    const a = hubStore.getGlobalMediaViewerStore();
    const b = viewerStore.getGlobalMediaViewerStore();
    assert.equal(a, b);
    assert.equal(getGlobalMediaViewerStore(), a);

    const store = createMediaViewerStore();
    const item = store.addMedia({ id: 'm1', url: 'https://example.com/1.png', title: 'Item 1', sessionId: 's1' });
    assert.equal(store.getMediaList('s1').length, 1);
    assert.equal(store.getSnapshot().activeId, item.id);

    const draft = store.addDraftAnnotation('m1', { xPercent: 10, yPercent: 20 });
    store.commitAnnotation('m1', draft.id, 'Adjust lighting');
    assert.equal(store.getAnnotations('m1').length, 1);
    assert.match(store.formatAnnotationsPrompt('m1'), /Adjust lighting/);
  });

  it('heals legacy dsh-app://app and loopback managed URLs on persisted rehydration only', () => {
    const prevWindow = globalThis.window;
    const entries = new Map();
    const storage = {
      getItem: (k) => (entries.has(k) ? entries.get(k) : null),
      setItem: (k, v) => { entries.set(k, String(v)); },
      removeItem: (k) => { entries.delete(k); },
    };
    entries.set('omnimux:media-viewer:store:v1', JSON.stringify({
      mediaList: [
        {
          id: 'm_legacy_store',
          type: 'image',
          status: 'failed',
          url: 'dsh-app://app/omnimux/api/media/file?name=direct_1.png',
          request: {
            kind: 'image',
            references: [
              {
                url: 'dsh-app://app/omnimux/api/media/file?name=refs%2Fa.png',
                pathOrUrl: 'http://127.0.0.1:45120/omnimux/api/media/file?name=refs%2Fa.png',
              },
              {
                url: 'https://cdn.example.com/public.png',
                pathOrUrl: 'https://cdn.example.com/public.png',
              },
            ],
          },
          lineage: {
            references: [
              {
                url: 'http://localhost:3000/omnimux-viewer/asset?p=YWJj',
                pathOrUrl: 'dsh-app://app/unrelated/other.png',
              },
            ],
          },
        },
      ],
    }));
    globalThis.window = { location: { origin: 'dsh-app://app' }, localStorage: storage };
    try {
      const store = createMediaViewerStore();
      const item = store.getSnapshot().mediaList.at(0);
      assert.equal(item.url, '/omnimux/api/media/file?name=direct_1.png');
      assert.equal(item.request.references.at(0).url, '/omnimux/api/media/file?name=refs%2Fa.png');
      assert.equal(item.request.references.at(0).pathOrUrl, '/omnimux/api/media/file?name=refs%2Fa.png');
      assert.equal(item.request.references.at(1).url, 'https://cdn.example.com/public.png');
      assert.equal(item.lineage.references.at(0).url, '/omnimux-viewer/asset?p=YWJj');
      assert.equal(item.lineage.references.at(0).pathOrUrl, 'dsh-app://app/unrelated/other.png');
    } finally {
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    }
  });
});
