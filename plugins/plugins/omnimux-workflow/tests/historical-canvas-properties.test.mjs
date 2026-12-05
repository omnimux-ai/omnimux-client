import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const pluginDir = fileURLToPath(new URL('../', import.meta.url));
const bundle = await build({
  stdin: {
    contents: `
      export { default as CanvasEditor } from './src/canvas/editor/CanvasEditor.tsx';
      export { default as MaterialNode } from './src/canvas/editor/components/MaterialNode/index.tsx';
      export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
      export { createDefaultMaterialNodeData } from './src/canvas/types/materialNode.ts';
      export { ReactFlowProvider } from '@xyflow/react';
    `,
    resolveDir: pluginDir,
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  loader: { '.css': 'empty', '.svg': 'dataurl' },
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require);
const { CanvasEditor, MaterialNode, ReactFlowProvider, createDefaultMaterialNodeData, useCanvasStore } = mod.exports;

function setupDom(t) {
  const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost/',
  });
  const { window } = dom;
  const keys = [
    'window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'HTMLButtonElement',
    'HTMLIFrameElement', 'MutationObserver', 'localStorage', 'ResizeObserver', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia', 'IS_REACT_ACT_ENVIRONMENT',
  ];
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const descriptors = new Map(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of keys) {
    const value = key === 'window' ? window : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : window[key];
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  const container = window.document.querySelector('main');
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    dom.window.close();
  });
  return { root, container };
}

test('canvas tidy property: reversing insertion order of upstream nodes does not reverse dependency direction (#607)', async (t) => {
  const { root, container } = setupDom(t);
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, '/omnimux-workflow/api/templates');
    return Response.json({ ok: true, templates: [] });
  });
  await act(async () => root.render(React.createElement(CanvasEditor, { catalog: null })));

  for (const count of [2, 3, 5]) {
    const dag = Array.from({ length: count }, (_, index) => ({
      id: `node-${index}`,
      type: 'material',
      position: { x: 100 * (count - index), y: 150 * index },
      data: createDefaultMaterialNodeData('text'),
    }));
    const edges = dag.slice(1).map((node, index) => ({
      id: `edge-${index}`,
      source: dag[index].id,
      target: node.id,
      sourceHandle: 'out',
      targetHandle: 'in',
    }));
    for (const order of [dag, [...dag].reverse()]) {
      await act(async () => useCanvasStore.getState().hydrateGraph(order, edges));
      const tidy = [...container.querySelectorAll('button')].find(button => /Tidy Layout|整理/.test(button.title));
      assert.ok(tidy, 'layout control must be mounted');
      await act(async () => tidy.click());
      const positions = new Map(useCanvasStore.getState().nodes.map(node => [node.id, node.position]));
      for (const edge of edges) {
        assert.ok(positions.get(edge.source).x < positions.get(edge.target).x, `${edge.source} should stay left of ${edge.target}`);
      }
      await act(async () => useCanvasStore.getState().undo());
      assert.deepEqual(useCanvasStore.getState().nodes.map(node => node.position), order.map(node => node.position));
    }
  }
});

test('material node property: a selected text or video node never exposes the removed output picker (#653)', () => {
  for (const [materialType, savedCapability] of [['text', 'text-to-text'], ['video', 'video-extraction']]) {
    for (const outputCapabilityId of [undefined, savedCapability]) {
      const markup = renderToStaticMarkup(React.createElement(
        ReactFlowProvider,
        null,
        React.createElement(MaterialNode, {
          id: 'selected-node',
          selected: true,
          dragging: false,
          data: { ...createDefaultMaterialNodeData(materialType), outputCapabilityId },
        }),
      ));
      const node = JSDOM.fragment(markup);
      assert.ok(node.querySelector('.wf-material-node__card'), 'selected node card must render');
      assert.equal(node.querySelector('.wf-material-node__capability'), null, `${materialType} node exposes the old picker`);
    }
  }
});
