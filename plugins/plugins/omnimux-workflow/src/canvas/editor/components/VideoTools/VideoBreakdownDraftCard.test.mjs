import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { en as videoToolsEn, zh as videoToolsZh } from '../../../i18n/domains/videoTools.ts';
import {
  VIDEO_FRAME_BREAKDOWN_ORIGIN,
  planVideoBreakdownDraft,
} from '../../utils/planVideoBreakdownDownstream.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../..');
const req = createRequire(join(pkgRoot, 'package.json'));
const React = req('react');
const { createRoot } = req('react-dom/client');
const { act } = React;
const { JSDOM } = req('jsdom');
const esbuild = req('esbuild');

const cssSrc = readFileSync(join(pkgRoot, 'src/canvas/theme/videoTools.css'), 'utf8');
const materialNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/editor/components/MaterialNode/index.tsx'), 'utf8');
const tableNodeSrc = readFileSync(join(pkgRoot, 'src/canvas/components/table-node/TableNode.tsx'), 'utf8');

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true, writable: true });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  for (const k of ['HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent']) {
    globalThis[k] = dom.window[k];
  }
  return dom;
}

async function loadCard() {
  const entry = join(here, 'VideoBreakdownDraftCard.tsx');
  const videoToolsDict = join(pkgRoot, 'src/canvas/i18n/domains/videoTools.ts');
  const i18nStub = `
    import { zh } from ${JSON.stringify(videoToolsDict)};
    export const useT = () => (key) => {
      if (!(key in zh)) throw new Error('Missing i18n key: ' + key);
      return zh[key];
    };
  `;
  const compiled = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    plugins: [
      {
        name: 'breakdown-card-stubs',
        setup(build) {
          build.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'lucide', namespace: 'stub' }));
          build.onResolve({ filter: /\/i18n(\/index\.ts)?$/ }, () => ({ path: 'i18n', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'lucide') {
              return {
                contents: [
                  'export const Check = () => null;',
                  'export const Film = () => null;',
                ].join('\n'),
                loader: 'js',
              };
            }
            return { contents: i18nStub, loader: 'js', resolveDir: pkgRoot };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(req, mod, mod.exports);
  return mod.exports.VideoBreakdownDraftCard;
}

describe('VideoBreakdownDraftCard', () => {
  let dom;
  let root;

  afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    if (dom) dom.window.close();
    dom = null;
  });

  it('toggles dimensions, disables start with empty hint when none selected, invokes onStart, and disables controls while busy', async () => {
    dom = installDom();
    const Card = await loadCard();
    let starts = 0;

    function Harness({ busy = false }) {
      const [dims, setDims] = React.useState(['shots', 'motion', 'music']);
      return React.createElement(Card, {
        dimensions: dims,
        busy,
        onToggleDimension: (dim) => setDims((prev) => (prev.includes(dim) ? prev.filter((x) => x !== dim) : [...prev, dim])),
        onStart: () => { starts += 1; },
      });
    }

    root = createRoot(document.getElementById('root'));
    await act(async () => {
      root.render(React.createElement(Harness, { busy: false }));
    });

    const region = document.querySelector('[data-video-breakdown-draft="true"]');
    assert.ok(region);
    assert.equal(region.getAttribute('role'), 'region');
    assert.equal(region.getAttribute('aria-label'), videoToolsZh['breakdownVideo.modal.title']);
    assert.equal(region.textContent.includes('·'), false);

    for (const dim of ['shots', 'motion', 'music']) {
      await act(async () => {
        document.querySelector(`[data-breakdown-dim="${dim}"]`).click();
      });
    }
    assert.ok(document.querySelector('[data-breakdown-empty-hint="true"]'));
    assert.equal(document.querySelector('[data-breakdown-confirm="true"]').disabled, true);
    await act(async () => {
      document.querySelector('[data-breakdown-confirm="true"]').click();
    });
    assert.equal(starts, 0);

    await act(async () => {
      document.querySelector('[data-breakdown-dim="shots"]').click();
    });
    assert.equal(document.querySelector('[data-breakdown-empty-hint="true"]'), null);
    assert.equal(document.querySelector('[data-breakdown-confirm="true"]').disabled, false);
    await act(async () => {
      document.querySelector('[data-breakdown-confirm="true"]').click();
    });
    assert.equal(starts, 1);

    await act(async () => {
      root.render(React.createElement(Harness, { busy: true }));
    });
    for (const btn of document.querySelectorAll('button')) {
      assert.equal(btn.disabled, true);
    }
  });

  it('planVideoBreakdownDraft creates empty idle table node, lineage edge, and parent group patch', () => {
    const srcNodes = [
      { id: 'grp_1', type: 'group', position: { x: 0, y: 0 }, width: 420, height: 320, data: {} },
      { id: 'vid_1', type: 'material', parentId: 'grp_1', position: { x: 20, y: 20 }, width: 350, data: { materialType: 'video' } },
    ];
    const plan = planVideoBreakdownDraft({
      videoNodeId: 'vid_1',
      videoPosition: { x: 20, y: 20 },
      videoNodeWidth: 350,
      parentGroupId: 'grp_1',
      label: '片头 逐帧拉片',
      sourceVideoPath: 'media/in.mp4',
      dimensions: ['shots', 'motion', 'music'],
      currentNodes: srcNodes,
      createNodeId: () => 'tbl_brk_draft_1',
    });

    assert.equal(plan.mode, 'create');
    assert.equal(plan.targetNodeId, 'tbl_brk_draft_1');
    const created = plan.addNodes[0];
    assert.equal(created.type, 'table');
    assert.equal(created.parentId, 'grp_1');
    assert.equal(created.extent, 'parent');
    assert.equal(created.selected, true);
    assert.equal(created.data.origin, VIDEO_FRAME_BREAKDOWN_ORIGIN);
    assert.equal(created.data.status, 'empty');
    assert.equal(created.data.executionStatus, 'idle');
    assert.equal(created.data.sourceVideoNodeId, 'vid_1');
    assert.equal(created.data.sourceVideoPath, 'media/in.mp4');
    assert.deepEqual(created.data.breakdownDimensions, ['shots', 'motion', 'music']);
    assert.equal(plan.addEdges.length, 1);
    assert.equal(plan.addEdges[0].source, 'vid_1');
    assert.equal(plan.addEdges[0].target, 'tbl_brk_draft_1');
    assert.equal(plan.nodePatches.length, 1);
    assert.equal(plan.nodePatches[0].nodeId, 'grp_1');
  });

  it('retires VideoBreakdownModal, wires TableNode draft without premature cache fetch, and keeps CSS/i18n clean', () => {
    assert.equal(existsSync(join(here, 'VideoBreakdownModal.tsx')), false);
    assert.equal(materialNodeSrc.includes('VideoBreakdownModal'), false);
    assert.equal(materialNodeSrc.includes('videoBreakdownOpen'), false);
    assert.equal(materialNodeSrc.includes('spawnBreakdownDraft'), true);
    assert.equal(tableNodeSrc.includes('VideoBreakdownDraftCard'), true);
    assert.match(tableNodeSrc, /if\s*\(isBreakdownDraft\)\s*return;/);

    const start = cssSrc.indexOf('/* 逐帧拉片表格节点卡内维度选择');
    assert.ok(start >= 0, 'missing breakdown draft css section');
    const end = cssSrc.indexOf('@media (prefers-reduced-motion: reduce)', start);
    const block = cssSrc.slice(start, end > start ? end : start + 2000);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false);
    assert.equal(/rgba?\(/.test(block), false);
    assert.equal(block.includes('·'), false);

    for (const [dictName, dict] of [['zh', videoToolsZh], ['en', videoToolsEn]]) {
      for (const [k, v] of Object.entries(dict)) {
        if (k.startsWith('breakdownVideo.')) {
          assert.equal(String(v).includes('·'), false, `${dictName}:${k} must not contain middot`);
        }
      }
    }
  });
});
