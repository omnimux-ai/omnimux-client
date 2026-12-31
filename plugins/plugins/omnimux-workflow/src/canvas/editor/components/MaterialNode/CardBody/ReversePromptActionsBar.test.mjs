/**
 * JSDOM tests for ReversePromptActionsBar:
 * - Copy button writes prompt text to clipboard and displays transient copied state.
 * - Continue-to-Image button spawns a linked unsubmitted downstream image node
 *   with `autoRun: false` and leaves the source text card untouched.
 */

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

function getCreateRoot() {
  return req('react-dom/client').createRoot;
}

const SAVED_GLOBALS = new Map();
const GLOBAL_KEYS = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT', 'MutationObserver', 'HTMLElement', 'SVGElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent'];

let sharedDom = null;
let activeRoot = null;
let copiedTexts = [];

before(() => {
  for (const key of GLOBAL_KEYS) {
    SAVED_GLOBALS.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  sharedDom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  Object.defineProperty(sharedDom.window.navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text) => { copiedTexts.push(text); },
    },
  });
  globalThis.window = sharedDom.window;
  globalThis.document = sharedDom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: sharedDom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const k of GLOBAL_KEYS) {
    if (k === 'window' || k === 'document' || k === 'navigator' || k === 'IS_REACT_ACT_ENVIRONMENT') continue;
    if (sharedDom.window[k]) globalThis[k] = sharedDom.window[k];
  }
});

beforeEach(() => {
  copiedTexts = [];
  const rootEl = document.getElementById('root');
  if (rootEl) rootEl.innerHTML = '';
});

afterEach(async () => {
  if (activeRoot) {
    await act(async () => { activeRoot.unmount(); });
    activeRoot = null;
  }
});

after(() => {
  if (sharedDom) {
    sharedDom.window.close();
    sharedDom = null;
  }
  for (const [key, desc] of SAVED_GLOBALS.entries()) {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete globalThis[key];
  }
});

async function loadActionsBar() {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { ReversePromptActionsBar, REVERSE_PROMPT_CONTINUE_ORIGIN } from './src/canvas/editor/components/MaterialNode/CardBody/ReversePromptActionsBar.tsx';
        export { useCanvasStore } from './src/canvas/store/canvasStore.ts';
        export { resolveGenerationPrompt } from './src/shared/graph/generationPrompt.ts';
        export { assignOperationSlots } from './src/shared/validation/assignOperationSlots.ts';
        export { canvasNoticeService } from './src/canvas/editor/notices/canvasNoticeService.ts';
      `,
      resolveDir: pkgRoot,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'lucide-react', '@xyflow/react'],
    plugins: [{
      name: 'stubs',
      setup(build) {
        build.onResolve({ filter: /^(lucide-react|@xyflow\/react)$/ }, (args) => ({ path: args.path, namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
          if (args.path === '@xyflow/react') {
            return { contents: 'module.exports = { useStore: (fn) => fn({ transform: [0, 0, 1] }) };', loader: 'js' };
          }
          return {
            contents: `const React = require('react'); const I = (p) => React.createElement('svg', p); module.exports = { Check: I, Copy: I, ImagePlus: I, CheckCircle2: I, AlertTriangle: I, AlertCircle: I, Info: I, X: I };`,
            loader: 'js',
          };
        });
      },
    }],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', built.outputFiles[0].text)((id) => (id === 'react' ? React : req(id)), mod, mod.exports);
  return mod.exports;
}

test('ReversePromptActionsBar copies prompt and spawns linked downstream image node without duplicating prompt or mutating source text', async () => {
  const {
    ReversePromptActionsBar,
    REVERSE_PROMPT_CONTINUE_ORIGIN,
    useCanvasStore,
    resolveGenerationPrompt,
    assignOperationSlots,
  } = await loadActionsBar();
  const rootEl = document.getElementById('root');
  activeRoot = getCreateRoot()(rootEl);

  const sourceText = {
    id: 'txt-rev-1',
    type: 'material',
    position: { x: 100, y: 120 },
    data: {
      label: 'Portrait Prompt',
      materialType: 'text',
      origin: 'image_reverse_prompt',
      status: 'ready',
      executionStatus: 'completed',
      content: 'Studio portrait, soft rim lighting',
      nodeWidth: 350,
    },
  };
  useCanvasStore.setState({
    nodes: [sourceText],
    edges: [],
    catalogRuntime: null,
  });

  const bubbled = [];
  const createdIds = [];
  await act(async () => {
    activeRoot.render(React.createElement(
      'div',
      {
        onPointerDown: () => bubbled.push('pointerdown'),
        onMouseDown: () => bubbled.push('mousedown'),
        onClick: () => bubbled.push('click'),
        onDoubleClick: () => bubbled.push('dblclick'),
      },
      React.createElement(ReversePromptActionsBar, {
        sourceNodeId: 'txt-rev-1',
        promptText: 'Studio portrait, soft rim lighting',
        sourceLabel: 'Portrait Prompt',
        workspaceId: 'ws-1',
        onNodeCreated: (id) => createdIds.push(id),
      }),
    ));
  });

  // Event propagation guard blocks parent React card drag/edit triggers
  const container = rootEl.querySelector('[data-reverse-prompt-actions="true"]');
  await act(async () => {
    for (const evtName of ['mousedown', 'click', 'dblclick']) {
      container.dispatchEvent(new globalThis.MouseEvent(evtName, { bubbles: true, cancelable: true }));
    }
    container.dispatchEvent(new globalThis.Event('pointerdown', { bubbles: true, cancelable: true }));
  });
  assert.deepEqual(bubbled, []);

  await act(async () => {
    rootEl.querySelector('[data-reverse-prompt-copy="true"]').click();
  });
  assert.deepEqual(copiedTexts, ['Studio portrait, soft rim lighting']);
  assert.match(rootEl.querySelector('[data-reverse-prompt-copy="true"]').textContent, /已复制|Copied/);

  await act(async () => {
    rootEl.querySelector('[data-reverse-prompt-continue="true"]').click();
  });
  const state = useCanvasStore.getState();
  assert.equal(state.nodes.length, 2);
  const spawned = state.nodes.find((n) => n.id !== 'txt-rev-1');
  assert.ok(spawned);
  assert.equal(spawned.data.materialType, 'image');
  assert.equal(spawned.data.nodeKind, 'generate');
  assert.equal(spawned.data.status, 'empty');
  assert.equal(spawned.data.executionStatus, 'idle');
  assert.equal(spawned.data.origin, REVERSE_PROMPT_CONTINUE_ORIGIN);
  assert.equal(spawned.data.prompt, 'Studio portrait, soft rim lighting');
  assert.equal(spawned.data.inputBindingVersion, 1);
  assert.equal(spawned.data.__workspaceId, 'ws-1');
  assert.equal(spawned.selected, true);
  assert.deepEqual(createdIds, [spawned.id]);
  assert.equal(state.edges.length, 1);
  assert.equal(state.edges[0].source, 'txt-rev-1');
  assert.equal(state.edges[0].target, spawned.id);
  assert.deepEqual(spawned.data.slotStandbyEdgeIds, [state.edges[0].id]);

  // Verify standby edge keeps the reverse-prompt text from being duplicated on execution
  const slotResult = assignOperationSlots(
    {
      preset: 'prompt_only',
      acceptsText: true,
      slots: [{ slot: 'prompt', type: 'text', role: 'prompt', required: false, min: 0, max: 1 }],
    },
    {
      localText: spawned.data.prompt,
      assets: [{
        edgeId: state.edges[0].id,
        sourceNodeId: 'txt-rev-1',
        type: 'text',
        availability: 'ready',
        textContent: sourceText.data.content,
      }],
    },
    {
      ignoredEdgeIds: spawned.data.slotStandbyEdgeIds,
      slotBindings: spawned.data.slotBindings,
      inputBindingVersion: 1,
    },
  );
  const activeBindings = Object.values(slotResult.bindings ?? {}).flat().filter((b) => b.use !== 'inactive');
  assert.equal(activeBindings.length, 0);
  const upstreamTexts = activeBindings.map(() => sourceText.data.content);
  assert.equal(resolveGenerationPrompt(spawned.data, upstreamTexts), 'Studio portrait, soft rim lighting');

  // Source text node stays untouched
  const srcAfter = state.nodes.find((n) => n.id === 'txt-rev-1');
  assert.equal(srcAfter.data.content, 'Studio portrait, soft rim lighting');
  assert.equal(srcAfter.data.status, 'ready');
});

test('ReversePromptActionsBar guards rejected/missing clipboard writes, unmount while pending, and blocked mutations', async () => {
  const { ReversePromptActionsBar, useCanvasStore, canvasNoticeService } = await loadActionsBar();
  const rootEl = document.getElementById('root');
  activeRoot = getCreateRoot()(rootEl);

  // 1. Pending clipboard write resolves after unmount without setting state or leaking timer
  let resolveWrite;
  const savedWrite = sharedDom.window.navigator.clipboard.writeText;
  sharedDom.window.navigator.clipboard.writeText = () => new Promise((res) => { resolveWrite = res; });
  try {
    await act(async () => {
      activeRoot.render(React.createElement(ReversePromptActionsBar, {
        sourceNodeId: 'txt-rev-2',
        promptText: 'Pending copy',
      }));
    });
    await act(async () => {
      rootEl.querySelector('[data-reverse-prompt-copy="true"]').click();
    });
    await act(async () => {
      activeRoot.unmount();
      activeRoot = null;
    });
    await act(async () => {
      resolveWrite();
      await Promise.resolve();
    });
  } finally {
    sharedDom.window.navigator.clipboard.writeText = savedWrite;
  }

  // 2. Rejected clipboard write & rejected mutation stay cleanly uncopied / empty graph
  sharedDom.window.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  try {
    activeRoot = getCreateRoot()(rootEl);
    const blockedCreatedIds = [];
    useCanvasStore.setState({ nodes: [], edges: [], catalogRuntime: null });
    await act(async () => {
      activeRoot.render(React.createElement(ReversePromptActionsBar, {
        sourceNodeId: 'missing-node',
        promptText: 'Denied copy',
        onNodeCreated: (id) => blockedCreatedIds.push(id),
      }));
    });
    await act(async () => {
      rootEl.querySelector('[data-reverse-prompt-copy="true"]').click();
      await Promise.resolve();
    });
    assert.doesNotMatch(rootEl.querySelector('[data-reverse-prompt-copy="true"]').textContent, /已复制|Copied/);
    await act(async () => {
      rootEl.querySelector('[data-reverse-prompt-continue="true"]').click();
    });
    assert.equal(useCanvasStore.getState().nodes.length, 0);
    assert.deepEqual(blockedCreatedIds, []);
  } finally {
    canvasNoticeService.clear();
    sharedDom.window.navigator.clipboard.writeText = savedWrite;
  }
});
