/**
 * End-to-end JSDOM React integration + CSS token contract test for Issue #707:
 * Mounts real MaterialNode + NodeHeader + StatusBadge + ConfigPanel + GenerateButton
 * via esbuild + JSDOM and verifies:
 *  1. Unselected card with unsupported group × operation shows `.wf-material-node--compat-error`,
 *     `data-compat-error="operation_incompatible"`, and `[data-testid="wf-compat-error-badge"]`.
 *  2. Selected ConfigPanel displays `[data-testid="wf-group-op-compat-banner"]` with
 *     "当前线路支持的生成方式", clickable operation chips (`[data-testid="wf-compat-op-chip"]`),
 *     "[data-testid="wf-compat-switch-line"]" (wired to the line picker trigger), and blocks
 *     GenerateButton (`aria-disabled="true"`), ignoring generate clicks.
 *  3. Clicking a supported operation chip updates `params.operation` through real
 *     `planCanvasInputMutation`, clearing the red card state and compat banner and
 *     re-enabling GenerateButton (`aria-disabled="false"`) so clicking generates.
 *  4. Zero-supported-operations fallback renders "当前线路暂无可用生成方式，请切换线路"
 *     with zero op chips, disabled generate, and working "切换线路" button.
 *  5. Added Issue 707 CSS slice uses semantic/neutral tokens only (no bare hex/rgba,
 *     no `--wb-accent`, and no `transition: all`).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const workflowRequire = createRequire(join(pkgRoot, 'package.json'));
const React = workflowRequire('react');
const { createRoot } = workflowRequire('react-dom/client');
const { act } = React;
const { JSDOM } = workflowRequire('jsdom');
const esbuild = workflowRequire('esbuild');

const componentsCssPath = join(pkgRoot, 'src/canvas/theme/components.css');
const componentsCss = readFileSync(componentsCssPath, 'utf8');

function makeCatalog() {
  const t2vOp = {
    id: 'text_to_video',
    listed: true,
    output: { type: 'video' },
    inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
    parameters: {},
  };
  const i2vOp = {
    id: 'first_frame',
    listed: true,
    output: { type: 'video' },
    inputs: [
      { slot: 'first_frame', type: 'image', role: 'first_frame', source: 'upstream_edge', min: 0, max: 1 },
      { slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 },
    ],
    parameters: {},
  };
  const multiRefOp = {
    id: 'video_multi_ref',
    listed: true,
    output: { type: 'video' },
    inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
    parameters: {},
  };
  const model = {
    id: 'kling-test-video',
    label: 'Kling Test Video',
    listed: true,
    visible: true,
    selectable: true,
    operations: [t2vOp, i2vOp, multiRefOp],
    channelGroups: [
      {
        id: 'line-t2v-and-ref',
        label: '文生/参考专线',
        enabled: true,
        default: true,
        constraints: { operations: ['text_to_video', 'video_multi_ref'] },
      },
      {
        id: 'line-empty',
        label: '维护空线路',
        enabled: true,
        constraints: { operations: [] },
      },
    ],
    parameters: {},
  };
  return {
    source: 'omnimux',
    fingerprint: 'e2e-707-catalog',
    text: [],
    image: [],
    video: [model],
    audio: [],
    models: [model],
  };
}

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const name of [
    'HTMLElement',
    'SVGElement',
    'HTMLButtonElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'PointerEvent',
    'KeyboardEvent',
    'FocusEvent',
    'CustomEvent',
  ]) {
    if (window[name]) {
      globalThis[name] = window[name];
    }
  }
  return dom;
}

async function compileMaterialNodeBundle() {
  const planGatewayPath = join(pkgRoot, 'src/shared/graph/canvasInputMutationGateway.ts');
  const materialNodePath = join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx');
  const stubs = {
    'lucide-react': `
      import React from 'react';
      const icon = (name) => ({ size, ...rest }) => React.createElement('span', { 'data-icon': name, ...rest });
      ${[
        'AlertCircle', 'AlertTriangle', 'ArrowLeftRight', 'ArrowUp', 'ArrowUpRight', 'AudioLines',
        'ArrowDown', 'BookMarked', 'Captions', 'Check', 'CheckCircle2', 'ChevronDown', 'ChevronLeft', 'Clapperboard', 'Clock', 'Copy',
        'Crosshair', 'Download', 'Ellipsis', 'ExternalLink', 'Eye', 'FileEdit', 'FileJson',
        'FileSpreadsheet', 'FileText', 'Film', 'Focus', 'FolderOpen', 'Gauge', 'GripVertical', 'Hash', 'Image', 'ImagePlus',
        'Info', 'Languages', 'Layers', 'ListPlus', 'Loader2', 'LoaderCircle', 'Maximize2',
        'MessageSquarePlus', 'Minimize2', 'Music', 'Pause', 'PenLine', 'Play',
        'Mic', 'Plus', 'Redo2', 'RefreshCw', 'RotateCcw', 'Scan', 'ScanFace', 'Scissors', 'Crop', 'Eraser', 'Search', 'SlidersHorizontal', 'Sparkles', 'Table', 'Trash2', 'Undo2',
        'Unlink', 'Upload', 'UploadCloud', 'Video', 'Volume2', 'VolumeX',
        'Wand2', 'X',
      ].map((n) => `export const ${n} = icon(${JSON.stringify(n)});`).join('\n')}
    `,
    '@xyflow/react': `
      const React = require('react');
      export const Handle = () => null;
      export const NodeResizer = () => null;
      export const Position = { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' };
      export const getOutgoers = (node, nodes = [], edges = []) => {
        const out = new Set(edges.filter((e) => e.source === node?.id).map((e) => e.target));
        return nodes.filter((n) => out.has(n.id));
      };
      export const useViewport = () => ({ x: 0, y: 0, zoom: 1 });
      export const useStore = (sel) => sel({ transform: [0, 0, 1] });
      export const useReactFlow = () => ({
        setNodes: (updater) => globalThis.__wfE2eState.setNodes(updater),
        getNodes: () => globalThis.__wfE2eState.nodes,
        setEdges: () => {},
        fitView: () => {},
      });
    `,
    'useUpstreamMedia': `
      export const useUpstreamMedia = () => globalThis.__wfE2eState?.upstreams ?? [];
      export const toUpstreamSnapshots = (items) => items;
    `,
    'useModelParameterSchema': `
      export const getCachedCatalog = () => globalThis.__wfE2eState?.catalog ?? null;
      export const useModelParameterSchema = (kind, id, catalog) => {
        const list = catalog?.[kind] ?? [];
        const modelItem = list.find((m) => m.id === id) ?? catalog?.models?.find((m) => m.id === id);
        return {
          schema: {},
          modelItem,
          aspectRatioOptions: [],
          defaultAspectRatio: '16:9',
          isAspectRatioValid: () => true,
          defaultDuration: 5,
          isDurationValid: () => true,
        };
      };
    `,
    'canvasStore': `
      import { planCanvasInputMutation } from ${JSON.stringify(planGatewayPath)};
      const getState = () => globalThis.__wfE2eState.storeApi();
      export const useIsMultiSelected = () => false;
      export const useCanvasStore = Object.assign(
        (selector) => selector(getState()),
        {
          getState,
          subscribe: (fn) => globalThis.__wfE2eState.subscribe(fn),
        },
      );
      export { planCanvasInputMutation };
    `,
    'executionStore': `
      const state = () => ({ nodeStatuses: {}, startNodeExecution: async () => ({ ok: true }) });
      export const useExecutionStore = Object.assign((s) => s(state()), { getState: state });
    `,
    'textStageStore': `
      const state = () => ({ openForNode: () => {}, activeNodeId: null });
      export const useTextStageStore = Object.assign((s) => s(state()), { getState: state });
    `,
    'generationPreferencesStore': `export const rememberGenerationModel = async () => {};`,
    'apiClient': `
      export const convertVideoToDepth = async () => ({});
      export const extractAudioFromVideo = async () => ({});
      export const extractVideoFromUrl = async () => ({});
    `,
    'submitNode': `
      export const submitNodeImmediate = async (args) => {
        globalThis.__wfE2eState?.onGenerateCalls?.push(args);
        args?.onSettled?.();
        return { ok: true };
      };
    `,
    'useResourcePicker': `
      export const useResourcePicker = () => ({
        open: false,
        sessionId: 1,
        initialTab: 'local',
        slotTarget: undefined,
        mode: 'import',
        close: () => {},
        fillImportNode: async () => {},
        relinkLocalFile: async () => {},
        openForSlot: () => {},
        openForImport: () => {},
      });
    `,
    'useAddToConversation': `export const useAddToConversation = () => ({ canAdd: false, add: () => {} });`,
    'useSaveRemoteAudio': `export const useSaveRemoteAudio = () => ({ saving: false, save: async () => {} });`,
    'useDocumentHydration': `export const useDocumentHydration = () => {};`,
    'ui': `
      const React = require('react');
      export const CustomSelect = ({ options = [], value }) => React.createElement('div', { 'data-select-value': value }, options.length);
      export const CustomSlider = () => null;
      export const toast = { info: () => {}, success: () => {}, warning: () => {}, error: (m) => globalThis.__wfE2eState?.toastErrors?.push(m) };
    `,
    'MediaPreview': `
      export const resolveMediaPreviewUrl = () => '';
      export default function MediaPreview() { return null; }
    `,
    'MediaCardBody': `
      const React = require('react');
      export function MediaCardBody() { return React.createElement('div', { className: 'wf-card-body-stub' }); }
    `,
    'ResourcePickerModal': `export default function ResourcePickerModal() { return null; }`,
    'FloatingTopPill': `export default function FloatingTopPill() { return null; }`,
    'ImageTools': `
      export const useImageNodeTools = () => ({ mode: 'idle', pinnedIds: [], pillActions: [], savePins: () => {}, closeMode: () => {}, inlineHostSlots: {} });
      export const ImageToolsOverlayHost = () => null;
      export const ImageNodeInlineToolHost = () => null;
      export const ImageInlineSlotsProvider = ({ children }) => children;
      export const ImageInlineToolSession = () => null;
    `,
    'MaterialNodeHandles': `export function MaterialNodeHandles() { return null; }`,
    'GenerationStateContainer': `
      const React = require('react');
      export default function GenerationStateContainer({ children }) { return React.createElement('div', null, children); }
    `,
    'ModelCascadeMenu': `
      const React = require('react');
      export function ModelCascadeMenu({ selectedModelId }) {
        return React.createElement('button', {
          type: 'button',
          'aria-haspopup': 'menu',
          'aria-expanded': 'false',
          'data-testid': 'wf-model-cascade-trigger',
          onClick: () => { globalThis.__wfE2eState.linePickerOpenCount += 1; },
        }, selectedModelId ?? 'model');
      }
    `,
    'VideoParamPopover': `export function VideoParamPopover() { return null; }`,
    'ImageParamPopover': `export function ImageParamPopover() { return null; }`,
    'VoicePickerDialog': `export function VoicePickerDialog() { return null; }`,
    'PromptPresetPopover': `export default function PromptPresetPopover() { return null; }`,
    'SlotHoverPreview': `export default function SlotHoverPreview() { return null; }`,
    'PromptTokenEditor': `
      const React = require('react');
      const PromptTokenEditor = React.forwardRef(function PromptTokenEditor({ value = '', onChange, placeholder }, _ref) {
        return React.createElement('textarea', {
          'data-testid': 'wf-prompt-editor',
          value,
          placeholder,
          onChange: (e) => onChange?.(e.target.value),
        });
      });
      export default PromptTokenEditor;
    `,
  };

  const compiled = await esbuild.build({
    absWorkingDir: pkgRoot,
    entryPoints: [materialNodePath],
    bundle: true,
    write: false,
    jsx: 'automatic',
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    plugins: [
      {
        name: 'wf-707-e2e-stubs',
        setup(build) {
          build.onResolve({ filter: /.*/ }, (args) => {
            if (args.path === 'lucide-react' || args.path === '@xyflow/react') {
              return { path: args.path, namespace: 'stub-707' };
            }
            const clean = args.path.replace(/\.(tsx|ts|jsx|js)$/, '');
            const tail = clean.split('/').pop();
            if (clean.endsWith('/ui') || tail === 'ui') {
              if (!clean.includes('materialNode') && !clean.includes('operationUi') && !clean.includes('modelExecutionUi')) {
                return { path: 'ui', namespace: 'stub-707' };
              }
            }
            if (tail && tail in stubs) {
              // Avoid matching unrelated files that share a substring
              if (tail === 'apiClient' && !clean.includes('bridge/apiClient')) return undefined;
              if (tail === 'useUpstreamMedia' || tail === 'useModelParameterSchema' || tail === 'canvasStore'
                || tail === 'executionStore' || tail === 'textStageStore' || tail === 'generationPreferencesStore'
                || tail === 'submitNode' || tail === 'useResourcePicker' || tail === 'useAddToConversation'
                || tail === 'useSaveRemoteAudio' || tail === 'useDocumentHydration' || tail === 'MediaPreview'
                || tail === 'MediaCardBody' || tail === 'ResourcePickerModal' || tail === 'FloatingTopPill' || tail === 'ImageTools'
                || tail === 'MaterialNodeHandles' || tail === 'GenerationStateContainer' || tail === 'ModelCascadeMenu'
                || tail === 'VideoParamPopover' || tail === 'ImageParamPopover' || tail === 'VoicePickerDialog'
                || tail === 'PromptPresetPopover' || tail === 'SlotHoverPreview' || tail === 'PromptTokenEditor') {
                return { path: tail, namespace: 'stub-707' };
              }
            }
            return undefined;
          });
          build.onLoad({ filter: /.*/, namespace: 'stub-707' }, (args) => ({
            contents: stubs[args.path],
            loader: 'tsx',
            resolveDir: pkgRoot,
          }));
        },
      },
    ],
  });

  const mod = { exports: {} };
  const customRequire = (specifier) => {
    if (specifier === 'react' || specifier === 'react-dom' || specifier === 'react-dom/client' || specifier === 'react/jsx-runtime') {
      return workflowRequire(specifier);
    }
    return workflowRequire(specifier);
  };
  new Function('require', 'module', 'exports', '__dirname', '__filename', compiled.outputFiles[0].text)(
    customRequire,
    mod,
    mod.exports,
    dirname(materialNodePath),
    materialNodePath,
  );
  return { MaterialNode: mod.exports.default, compiledCode: compiled.outputFiles[0].text };
}

let compiledPromise;
function getBundle() {
  if (!compiledPromise) compiledPromise = compileMaterialNodeBundle();
  return compiledPromise;
}

describe('E2E #707: group × operation compatibility card & panel flow', () => {
  let root;
  let dom;

  afterEach(() => {
    if (root) {
      act(() => root.unmount());
      root = null;
    }
    if (dom) {
      dom.window.close();
      dom = null;
    }
    delete globalThis.__wfE2eState;
  });

  it('turns card red when unselected, disables generate & lists supported ops when selected, and clears on chip click', async () => {
    const { MaterialNode } = await getBundle();
    const { planCanvasInputMutation } = await import(join(pkgRoot, 'src/shared/graph/canvasInputMutationGateway.ts'));
    dom = installDom();
    const catalog = makeCatalog();

    const listeners = new Set();
    const initialNode = {
      id: 'video-1',
      type: 'material',
      position: { x: 0, y: 0 },
      data: {
        nodeKind: 'generate',
        materialType: 'video',
        selectedTool: 'video-generation',
        label: '视频节点',
        prompt: 'A golden retriever running on the beach',
        params: {
          model: 'kling-test-video',
          operation: 'first_frame',
          routing: { strategy: 'auto', allowedGroups: ['line-t2v-and-ref'] },
        },
        __catalog: catalog,
      },
    };
    let graph = { nodes: [initialNode], edges: [] };
    const onGenerateCalls = [];
    let forceRender = () => {};

    globalThis.__wfE2eState = {
      catalog,
      upstreams: [],
      onGenerateCalls,
      toastErrors: [],
      linePickerOpenCount: 0,
      get nodes() { return graph.nodes; },
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      setNodes: (updater) => {
        graph = { ...graph, nodes: updater(graph.nodes) };
        forceRender();
      },
      storeApi: () => ({
        nodes: graph.nodes,
        edges: graph.edges,
        past: [],
        future: [],
        selectedElement: { type: 'node', id: 'video-1' },
        setSelectedElement: () => {},
        refPickSession: null,
        applyCanvasInputMutation: (mutation) => {
          const result = planCanvasInputMutation(graph, mutation, { catalog });
          if (result.status === 'allowed') {
            graph = { nodes: result.nodes, edges: result.edges };
            forceRender();
          }
          return result;
        },
      }),
    };

    function Harness({ selected, promptText }) {
      const [, setTick] = React.useState(0);
      forceRender = () => setTick((n) => n + 1);
      const node = graph.nodes[0];
      const data = promptText === undefined ? { ...node.data, __catalog: catalog } : { ...node.data, prompt: promptText, __catalog: catalog };
      return React.createElement(MaterialNode, {
        id: node.id,
        type: 'material',
        data,
        selected,
        dragging: false,
        isConnectable: true,
        zIndex: 1,
        positionAbsoluteX: 0,
        positionAbsoluteY: 0,
      });
    }

    const mount = dom.window.document.getElementById('root');
    root = createRoot(mount);

    // 1. Unselected card -> red error border + red badge + no panel
    act(() => root.render(React.createElement(Harness, { selected: false })));
    const cardRoot = mount.querySelector('.wf-material-node');
    assert.ok(cardRoot, 'MaterialNode root must render');
    assert.equal(cardRoot.classList.contains('wf-material-node--compat-error'), true, 'unselected unsupported node must get compat-error class');
    assert.equal(cardRoot.getAttribute('data-compat-error'), 'operation_incompatible');
    assert.ok(mount.querySelector('[data-testid="wf-compat-error-badge"]'), 'must render red compat error badge');
    assert.equal(mount.querySelector('[data-testid="wf-group-op-compat-banner"]'), null, 'banner only renders when selected panel is visible');

    // 2. Selected card -> shows top floating pill compat notice (NOT inside ConfigPanel) + disabled GenerateButton blocking submit
    act(() => root.render(React.createElement(Harness, { selected: true })));
    assert.equal(mount.querySelector('[data-testid="wf-group-op-compat-banner"]'), null, 'compat banner must NOT render inline inside ConfigPanel');
    const banner = dom.window.document.querySelector('[data-testid="wf-group-op-compat-banner"]');
    assert.ok(banner, 'compat pill must appear in top canvas notice host');
    assert.match(banner.textContent ?? '', /当前线路（文生\/参考专线）不支持/);

    // Updating the prompt must refresh the pill in-place without unmounting/remounting it
    act(() => root.render(React.createElement(Harness, { selected: true, promptText: 'A golden retriever running on the beach!' })));
    assert.equal(
      dom.window.document.querySelector('[data-testid="wf-group-op-compat-banner"]'),
      banner,
      'compat pill DOM node must stay mounted across prompt updates',
    );

    const chips = [...dom.window.document.querySelectorAll('[data-testid="wf-compat-op-chip"]')];
    assert.deepEqual(
      chips.map((el) => el.getAttribute('data-operation-id')),
      ['text_to_video', 'video_multi_ref'],
    );
    assert.equal(chips[0].textContent, '文生视频');
    assert.equal(chips[1].textContent, '全能参考');

    const switchBtn = dom.window.document.querySelector('[data-testid="wf-compat-switch-line"]');
    assert.ok(switchBtn, 'switch line button must exist');
    assert.equal(switchBtn.textContent, '切换线路');
    act(() => {
      switchBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(globalThis.__wfE2eState.linePickerOpenCount, 1, 'clicking 切换线路 must trigger the line picker button');

    const sendBtn = mount.querySelector('.wf-generate-btn__send');
    assert.ok(sendBtn, 'GenerateButton must exist');
    assert.equal(sendBtn.getAttribute('aria-disabled'), 'true');
    act(() => {
      sendBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(onGenerateCalls.length, 0, 'disabled GenerateButton click must NOT submit');

    // 3. Click supported op chip ("text_to_video") -> switches operation, clears red card & banner, enables GenerateButton
    const t2vChip = dom.window.document.querySelector('[data-testid="wf-compat-op-chip"][data-operation-id="text_to_video"]');
    assert.ok(t2vChip);
    act(() => {
      t2vChip.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    act(() => root.render(React.createElement(Harness, { selected: true })));

    assert.equal(graph.nodes[0].data.params.operation, 'text_to_video');
    assert.equal(mount.querySelector('.wf-material-node--compat-error'), null, 'compat error class must clear after switching op');
    assert.equal(mount.querySelector('[data-testid="wf-compat-error-badge"]'), null, 'compat error badge must clear');
    assert.equal(dom.window.document.querySelector('[data-testid="wf-group-op-compat-banner"]'), null, 'compat pill must dismiss');
    const recoveredSend = mount.querySelector('.wf-generate-btn__send');
    assert.equal(
      recoveredSend.getAttribute('aria-disabled'),
      'false',
      `recovered GenerateButton must be enabled, got title=${recoveredSend.getAttribute('title')}`,
    );
    act(() => {
      recoveredSend.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    });
    assert.equal(onGenerateCalls.length, 1, 'recovered GenerateButton click must invoke submitNodeImmediate');

    // 4. Zero-supported-operations fallback renders explicit message and zero chips
    graph = {
      nodes: [{
        ...graph.nodes[0],
        data: {
          ...graph.nodes[0].data,
          params: {
            model: 'kling-test-video',
            operation: 'text_to_video',
            routing: { strategy: 'auto', allowedGroups: ['line-empty'] },
          },
        },
      }],
      edges: [],
    };
    act(() => root.render(React.createElement(Harness, { selected: true })));
    const emptyBanner = dom.window.document.querySelector('[data-testid="wf-group-op-compat-banner"]');
    assert.ok(emptyBanner, 'zero-supported-ops line must show compat pill');
    assert.match(emptyBanner.textContent ?? '', /当前线路暂无可用生成方式，请切换线路/);
    assert.equal(dom.window.document.querySelectorAll('[data-testid="wf-compat-op-chip"]').length, 0);
    assert.ok(dom.window.document.querySelector('[data-testid="wf-compat-switch-line"]'));
    assert.equal(mount.querySelector('.wf-generate-btn__send')?.getAttribute('aria-disabled'), 'true');
  });

  it('Issue 707 CSS slice strictly consumes semantic/neutral tokens without bare hex/rgba or transition: all', () => {
    const noticeStartMarker = '/* ==================== 页面顶部统一浮动胶囊通知栈（Apple HIG / Material 3 / DESIGN.md v3.0） ==================== */';
    const noticeStart = componentsCss.indexOf(noticeStartMarker);
    assert.notEqual(noticeStart, -1, 'components.css must include unified top floating pill CSS section');
    const noticeEnd = componentsCss.indexOf('/* =', noticeStart + noticeStartMarker.length);
    const noticeSlice = componentsCss.slice(noticeStart, noticeEnd === -1 ? undefined : noticeEnd);
    assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(noticeSlice), false, 'notice slice must not contain bare hex/rgb/rgba colors');
    assert.equal(noticeSlice.includes('--wb-accent'), false, 'notice slice must not use --wb-accent');
    assert.equal(noticeSlice.includes('--dsw-alias-brand-primary'), false, 'notice slice must not use --dsw-alias-brand-primary');
    assert.equal(/transition\s*:\s*all\b/i.test(noticeSlice), false, 'notice slice must not use transition: all');
    assert.match(noticeSlice, /\.wf-canvas-notice/);
    assert.match(noticeSlice, /\.wf-canvas-notice__action:focus-visible/);
    assert.match(noticeSlice, /prefers-reduced-motion:\s*reduce/);

    const compatStartMarker = '/* ==================== 节点线路 × 生成方式不兼容警示态 (Issue 707) ==================== */';
    const compatStart = componentsCss.indexOf(compatStartMarker);
    assert.notEqual(compatStart, -1, 'components.css must include Issue 707 node card compat-error CSS section');
    const compatEnd = componentsCss.indexOf('/* =', compatStart + compatStartMarker.length);
    const compatSlice = componentsCss.slice(compatStart, compatEnd === -1 ? undefined : compatEnd);
    assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(compatSlice), false, 'compat slice must not contain bare hex/rgb/rgba colors');
    assert.equal(compatSlice.includes('--wb-accent'), false, 'compat slice must not use --wb-accent');
    assert.equal(compatSlice.includes('--dsw-alias-brand-primary'), false, 'compat slice must not use --dsw-alias-brand-primary');
    assert.equal(/transition\s*:\s*all\b/i.test(compatSlice), false, 'compat slice must not use transition: all');
    assert.match(compatSlice, /\.wf-material-node--compat-error\s+\.wf-material-node__card/);
  });
});
