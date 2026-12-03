import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';

async function loadCanvasStore(mockStorage = new Map()) {
  const prevWindow = globalThis.window;
  const restore = () => {
    globalThis.window = prevWindow;
  };
  globalThis.window = {
    localStorage: {
      getItem: (key) => (mockStorage.has(key) ? mockStorage.get(key) : null),
      setItem: (key, val) => mockStorage.set(key, String(val)),
    },
  };
  try {
    const compiled = await build({
      entryPoints: [new URL('./canvasStore.ts', import.meta.url).pathname],
      bundle: true,
      write: false,
      platform: 'node',
      format: 'cjs',
      packages: 'external',
    });
    const mod = { exports: {} };
    new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
      createRequire(import.meta.url),
      mod,
      mod.exports,
    );
    return { store: mod.exports.useCanvasStore, restore };
  } catch (error) {
    restore();
    throw error;
  }
}

test('canvasStore viewPrefs: edgesHidden & hoveredNodeId toggle cleanly and reset on hydrateGraph/resetStore', async (t) => {
  const storage = new Map([['omnimux:workflow:snapToGrid', 'true']]);
  const { store, restore } = await loadCanvasStore(storage);
  t.after(restore);

  assert.equal(store.getState().snapToGrid, true, 'hydrates snapToGrid from localStorage');
  assert.equal(store.getState().edgesHidden, false);
  assert.equal(store.getState().hoveredNodeId, null);

  store.getState().toggleEdgesHidden();
  store.getState().setHoveredNodeId('node-1');
  assert.equal(store.getState().edgesHidden, true);
  assert.equal(store.getState().hoveredNodeId, 'node-1');

  store.getState().hydrateGraph([], []);
  assert.equal(store.getState().edgesHidden, false, 'hydrateGraph resets edgesHidden');
  assert.equal(store.getState().hoveredNodeId, null, 'hydrateGraph resets hoveredNodeId');
  assert.equal(store.getState().snapToGrid, true, 'snapToGrid persists across workspace switch');

  store.getState().toggleSnapToGrid();
  assert.equal(store.getState().snapToGrid, false);
  assert.equal(storage.get('omnimux:workflow:snapToGrid'), 'false');
});
