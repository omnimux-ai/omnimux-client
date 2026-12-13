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
});
