import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';

async function loadCanvasStore() {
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
  return mod.exports.useCanvasStore;
}

test('canvasStore refPickSession: start, recordPicked deduplicates, and hydrateGraph/resetStore reset cleanly', async () => {
  const store = await loadCanvasStore();
  assert.equal(store.getState().refPickSession, null);

  store.getState().startRefPickSession({
    targetNodeId: 'gen-1',
    targetLabel: '详情图节点',
    allowedTypes: ['image', 'text'],
  });
  assert.deepEqual(store.getState().refPickSession, {
    targetNodeId: 'gen-1',
    targetLabel: '详情图节点',
    allowedTypes: ['image', 'text'],
    pickedNodeIds: [],
  });

  store.getState().recordRefPickNode('src-a');
  store.getState().recordRefPickNode('src-a');
  store.getState().recordRefPickNode('src-b');
  assert.deepEqual(store.getState().refPickSession?.pickedNodeIds, ['src-a', 'src-b']);

  store.getState().hydrateGraph([], []);
  assert.equal(store.getState().refPickSession, null, 'hydrateGraph resets refPickSession');

  store.getState().startRefPickSession({
    targetNodeId: 'gen-2',
    targetLabel: '视频节点',
    allowedTypes: ['image'],
  });
  assert.equal(store.getState().refPickSession?.targetNodeId, 'gen-2');
  store.getState().cancelRefPickSession();
  assert.equal(store.getState().refPickSession, null);

  store.getState().startRefPickSession({
    targetNodeId: 'gen-3',
    targetLabel: '音频节点',
    allowedTypes: ['text'],
  });
  store.getState().resetStore();
  assert.equal(store.getState().refPickSession, null, 'resetStore resets refPickSession');
});
