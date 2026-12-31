import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MEDIA_VIEWER_STORAGE_KEY,
  createMediaViewerStore,
} from '@omnimux/client-shared/media-viewer-store';
import { materializeAssetFile } from './direct-submit.js';
import { runGenerationTask } from './generation-runner.js';
import {
  isAllowedReferenceUrl,
  serializeReferenceAssets,
  stripLegacyManagedOrigin,
} from './media-slot.js';

function createMemoryStorage() {
  const entries = new Map();
  return {
    getItem: (key) => (entries.has(key) ? entries.get(key) : null),
    setItem: (key, value) => { entries.set(key, String(value)); },
    removeItem: (key) => { entries.delete(key); },
    clear: () => { entries.clear(); },
  };
}

function withMockWindow(origin, storage, run) {
  const prevWindow = globalThis.window;
  globalThis.window = {
    location: { origin },
    ...(storage ? { localStorage: storage } : {}),
  };
  return Promise.resolve()
    .then(run)
    .finally(() => {
      if (prevWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = prevWindow;
      }
    });
}

describe('desktop reference URL normalization and legacy retry recovery', () => {
  it('keeps canonical relative managed URLs under dsh-app://app and loopback origins without loosening allowlist', async () => {
    const managedRefs = [
      '/omnimux/api/media/file?name=refs%2Fabc123.png',
      '/omnimux-workflow/api/local-file?path=%2Fmanaged%2Fframe.png',
      '/omnimux-viewer/asset?p=YWJj&s=sig',
    ];
    for (const origin of ['dsh-app://app', 'http://127.0.0.1:45120']) {
      await withMockWindow(origin, null, async () => {
        const serialized = serializeReferenceAssets(
          managedRefs.map((url, idx) => ({
            slot: 'reference_image',
            type: 'image',
            role: 'reference',
            name: `ref-${idx}.png`,
            url,
          })),
          { inputs: [{ slot: 'reference_image', type: 'image', role: 'reference' }] },
        );
        assert.equal(serialized.length, managedRefs.length);
        assert.deepEqual(serialized.map((item) => item.url), managedRefs);
        assert.deepEqual(serialized.map((item) => item.pathOrUrl), managedRefs);
      });
    }

    await withMockWindow('dsh-app://app', null, async () => {
      const legacy = serializeReferenceAssets([
        {
          slot: 'reference_image',
          type: 'image',
          role: 'reference',
          url: 'dsh-app://app/omnimux/api/media/file?name=refs%2Flegacy.png',
        },
        {
          slot: 'reference_image',
          type: 'image',
          role: 'reference',
          url: 'http://127.0.0.1:45120/omnimux/api/media/file?name=refs%2Floopback.jpg',
        },
      ]);
      assert.deepEqual(legacy.map((item) => item.url), [
        '/omnimux/api/media/file?name=refs%2Flegacy.png',
        '/omnimux/api/media/file?name=refs%2Floopback.jpg',
      ]);
    });

    assert.equal(stripLegacyManagedOrigin('dsh-app://app/other.png'), 'dsh-app://app/other.png');
    assert.equal(isAllowedReferenceUrl('dsh-app://app/other.png'), false);
    assert.equal(isAllowedReferenceUrl('http://127.0.0.1:45120/other.png'), false);
    assert.equal(isAllowedReferenceUrl('https://127.0.0.1/a.png'), false);
    assert.equal(isAllowedReferenceUrl('dsh-app://app/omnimux/api/media/file?name=refs%2Flegacy.png'), false);
  });

  it('passes persisted /omnimux/api/media/file? URLs through materializeAssetFile without refetching', async () => {
    const prevFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('materializeAssetFile must not fetch backend stream URLs');
    };
    try {
      await withMockWindow('dsh-app://app', null, async () => {
        const direct = await materializeAssetFile({
          type: 'image',
          url: '/omnimux/api/media/file?name=direct_image_1.png',
        });
        assert.equal(direct.url, '/omnimux/api/media/file?name=direct_image_1.png');

        const legacy = await materializeAssetFile({
          type: 'image',
          url: 'dsh-app://app/omnimux/api/media/file?name=direct_image_1.png',
        });
        assert.equal(legacy.url, '/omnimux/api/media/file?name=direct_image_1.png');
        assert.equal(legacy.path, '/omnimux/api/media/file?name=direct_image_1.png');
      });
      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('heals legacy persisted failed cards on store rehydration and normalizes in-memory retries', async () => {
    const storage = createMemoryStorage();
    storage.setItem(MEDIA_VIEWER_STORAGE_KEY, JSON.stringify({
      mediaList: [
        {
          id: 'm_legacy_persisted',
          type: 'image',
          status: 'failed',
          requestKey: 'm_legacy_persisted',
          requestReplayable: true,
          failure: { reason: '生成失败，请稍后重试', retryable: true },
          request: {
            kind: 'image',
            model: 'muse-image',
            channel: 'pool',
            operation: 'image_to_image',
            prompt: 'retry test',
            references: [
              {
                slot: 'reference_image',
                type: 'image',
                role: 'reference',
                url: 'dsh-app://app/omnimux/api/media/file?name=refs%2Fold.png',
                pathOrUrl: 'dsh-app://app/omnimux/api/media/file?name=refs%2Fold.png',
              },
              {
                slot: 'reference_image',
                type: 'image',
                role: 'reference',
                url: 'http://127.0.0.1:45120/omnimux/api/media/file?name=refs%2Fport.jpg',
                pathOrUrl: 'http://127.0.0.1:45120/omnimux/api/media/file?name=refs%2Fport.jpg',
              },
            ],
          },
        },
      ],
    }));

    const sentBodies = [];
    const fetchImpl = async (_url, init) => {
      sentBodies.push(JSON.parse(String(init?.body || '{}')));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          mode: 'live',
          taskRef: 'mtask_retry_ok',
          localUrl: '/omnimux/api/media/file?name=direct_image_ok.png',
        }),
      };
    };

    await withMockWindow('dsh-app://app', storage, async () => {
      const store = createMediaViewerStore();
      const rehydrated = store.getSnapshot().mediaList.find((item) => item.id === 'm_legacy_persisted');
      assert.ok(rehydrated);
      assert.deepEqual(
        rehydrated.request.references.map((ref) => ref.url),
        [
          '/omnimux/api/media/file?name=refs%2Fold.png',
          '/omnimux/api/media/file?name=refs%2Fport.jpg',
        ],
      );

      store.addMedia({
        id: 'm_legacy_memory',
        type: 'image',
        status: 'failed',
        requestKey: 'm_legacy_memory',
        requestReplayable: true,
        failure: { reason: '生成失败，请稍后重试', retryable: true },
        request: {
          kind: 'image',
          model: 'muse-image',
          channel: 'pool',
          operation: 'image_to_image',
          prompt: 'in memory retry',
          references: [
            {
              slot: 'reference_image',
              type: 'image',
              role: 'reference',
              url: 'dsh-app://app/omnimux/api/media/file?name=refs%2Fmem.png',
              pathOrUrl: 'dsh-app://app/omnimux/api/media/file?name=refs%2Fmem.png',
            },
          ],
        },
      });

      await runGenerationTask('m_legacy_memory', { store, fetchImpl });
      assert.equal(sentBodies.length, 1);
      const firstBody = sentBodies.at(0);
      assert.deepEqual(
        firstBody.references.map((ref) => ({ url: ref.url, pathOrUrl: ref.pathOrUrl })),
        [
          {
            url: '/omnimux/api/media/file?name=refs%2Fmem.png',
            pathOrUrl: '/omnimux/api/media/file?name=refs%2Fmem.png',
          },
        ],
      );
      const updated = store.getSnapshot().mediaList.find((item) => item.id === 'm_legacy_memory');
      assert.equal(updated.status, 'completed');
    });
  });
});
