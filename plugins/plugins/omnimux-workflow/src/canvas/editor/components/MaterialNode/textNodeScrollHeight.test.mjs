import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import postcss from 'postcss';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '../../../../../');
const workflowRequire = createRequire(join(pkgRoot, 'package.json'));
const React = workflowRequire('react');
const { createRoot } = workflowRequire('react-dom/client');
const { JSDOM } = workflowRequire('jsdom');

const componentsCssPath = join(pkgRoot, 'src/canvas/theme/components.css');
const gscPath = join(pkgRoot, 'src/canvas/editor/components/GenerationStateContainer.tsx');
const componentsCss = readFileSync(componentsCssPath, 'utf8');

function getRuleDeclarations(root, selector, { excludeSupports = false } = {}) {
  const result = {};
  root.walkRules((rule) => {
    if (excludeSupports) {
      let cur = rule.parent;
      while (cur) {
        if (cur.type === 'atrule' && cur.name === 'supports') return;
        cur = cur.parent;
      }
    }
    if (rule.selectors.includes(selector)) {
      rule.walkDecls((decl) => {
        result[decl.prop] = decl.value;
      });
    }
  });
  return result;
}

function getSupportsScrollbarDecls(root, selector) {
  const result = {};
  root.walkAtRules('supports', (atRule) => {
    if (!/not\s+selector\(::-webkit-scrollbar\)/.test(atRule.params)) return;
    atRule.walkRules((rule) => {
      if (rule.selectors.includes(selector)) {
        rule.walkDecls((decl) => {
          result[decl.prop] = decl.value;
        });
      }
    });
  });
  return result;
}

async function loadGenerationStateContainer() {
  const entry = `
    export { default as GenerationStateContainer } from ${JSON.stringify(gscPath)};
  `;
  const result = await build({
    stdin: {
      contents: entry,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    external: ['react', 'react-dom', 'lucide-react'],
    plugins: [
      {
        name: 'stub-gsc-deps',
        setup(b) {
          b.onResolve({ filter: /^\.\.\/\.\.\/i18n$/ }, () => ({ path: 'i18n-stub', namespace: 'stub' }));
          b.onResolve({ filter: /^\.\/OrganicShimmer$/ }, () => ({ path: 'shimmer-stub', namespace: 'stub' }));
          b.onResolve({ filter: /^\.\/MaterialNode\/IntermediateFramePreview$/ }, () => ({ path: 'frame-stub', namespace: 'stub' }));
          b.onResolve({ filter: /^\.\.\/hooks\/usePrefersReducedMotion$/ }, () => ({ path: 'motion-stub', namespace: 'stub' }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
            if (args.path === 'i18n-stub') {
              return { contents: 'export const useT = () => (key) => key;' };
            }
            if (args.path === 'shimmer-stub') {
              return { contents: 'export const OrganicShimmerOverlay = ({ children }) => children ?? null;' };
            }
            if (args.path === 'frame-stub') {
              return { contents: 'export default () => null;' };
            }
            return { contents: 'export const usePrefersReducedMotion = () => false;' };
          });
        },
      },
    ],
  });
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', result.outputFiles[0].text);
  fn(workflowRequire, mod, mod.exports);
  return mod.exports.GenerationStateContainer;
}

test('components.css restores full height chain and visible themed scrollbars for text node editor', () => {
  const root = postcss.parse(componentsCss);

  const gscContent = getRuleDeclarations(root, '.wf-gsc__content');
  assert.equal(gscContent.width, '100%');
  assert.equal(gscContent.height, '100%');
  assert.equal(gscContent['min-height'], '0');
  assert.equal(gscContent['box-sizing'], 'border-box');

  const textShell = getRuleDeclarations(root, '.wf-material-node__text-shell');
  assert.equal(textShell.display, 'flex');
  assert.equal(textShell['flex-direction'], 'column');
  assert.equal(textShell['box-sizing'], 'border-box');
  assert.equal(textShell.flex, '1');
  assert.equal(textShell['min-height'], '0');
  assert.equal(textShell.height, '100%');
  assert.equal(textShell.padding, '12px');

  const shellGsc = getRuleDeclarations(root, '.wf-material-node__text-shell > .wf-gsc');
  assert.equal(shellGsc.width, '100%');
  assert.equal(shellGsc.height, '100%');
  assert.equal(shellGsc.flex, '1');
  assert.equal(shellGsc['min-height'], '0');

  const editor = getRuleDeclarations(root, '.wf-material-node__text-editor', { excludeSupports: true });
  assert.equal(editor.display, 'block');
  assert.equal(editor['box-sizing'], 'border-box');
  assert.equal(editor.width, '100%');
  assert.equal(editor.height, '100%');
  assert.equal(editor['min-height'], '0');
  assert.equal(editor['overflow-y'], 'auto');
  assert.equal(editor['overflow-x'], 'hidden');
  assert.equal(editor['overscroll-behavior'], 'contain');
  assert.equal(editor['scrollbar-width'], undefined, 'scrollbar-width must stay inside @supports not selector(::-webkit-scrollbar)');
  assert.equal(editor['scrollbar-color'], undefined, 'scrollbar-color must stay inside @supports not selector(::-webkit-scrollbar)');

  const paddingParts = String(editor.padding || '').trim().split(/\s+/);
  const rightPaddingPx = paddingParts.length === 4 ? Number.parseFloat(paddingParts[1]) : 0;
  assert.ok(rightPaddingPx >= 6, `expected right padding >= 6px for scrollbar clearance, got ${editor.padding}`);

  assert.match(String(editor['--dsh-scrollbar-thumb'] || ''), /--dsw-alias-scrollbar-bg-l2/);
  assert.match(String(editor['--dsh-scrollbar-thumb-hover'] || ''), /--dsw-alias-scrollbar-hover-l2/);

  const fallbackScrollbar = getSupportsScrollbarDecls(root, '.wf-material-node__text-editor');
  assert.equal(fallbackScrollbar['scrollbar-width'], 'thin');
  assert.match(String(fallbackScrollbar['scrollbar-color'] || ''), /--dsw-alias-scrollbar-bg-l2/);

  const editing = getRuleDeclarations(root, '.wf-material-node__text-editor.nodrag');
  assert.equal(editing.cursor, 'text');
  assert.equal(editing['user-select'], 'text');
});

test('GenerationStateContainer completed branch wraps children in .wf-gsc__content', async () => {
  const GenerationStateContainer = await loadGenerationStateContainer();
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const { act } = React;
  const root = createRoot(dom.window.document.getElementById('root'));

  try {
    await act(async () => {
      root.render(
        React.createElement(
          GenerationStateContainer,
          { status: 'completed', loadingAspectRatio: 'auto' },
          React.createElement('textarea', { className: 'wf-material-node__text-editor', defaultValue: 'hello' }),
        ),
      );
    });

    const gsc = dom.window.document.querySelector('.wf-gsc');
    assert.ok(gsc, 'expected .wf-gsc root element');
    const wrapper = gsc.firstElementChild;
    assert.ok(wrapper, 'expected completed wrapper element');
    assert.equal(wrapper.classList.contains('wf-gsc__content'), true, 'completed wrapper must include .wf-gsc__content');
    assert.ok(
      wrapper.querySelector('textarea.wf-material-node__text-editor'),
      'textarea must be wrapped directly inside .wf-gsc__content',
    );

    await act(async () => {
      root.render(
        React.createElement(
          GenerationStateContainer,
          { status: 'completed', loadingAspectRatio: 'auto', className: 'custom-gsc' },
          React.createElement('textarea', { className: 'wf-material-node__text-editor', defaultValue: 'world' }),
        ),
      );
    });

    const customWrapper = dom.window.document.querySelector('.wf-gsc')?.firstElementChild;
    assert.equal(customWrapper?.classList.contains('wf-gsc__content'), true);
    assert.equal(customWrapper?.classList.contains('custom-gsc'), true);
  } finally {
    await act(async () => {
      root.unmount();
    });
    await new Promise((r) => setTimeout(r, 0));
    dom.window.close();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct;
  }
});
