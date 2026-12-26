import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import postcss from 'postcss';

const promptEditorCss = readFileSync(new URL('./promptTokenEditor.css', import.meta.url), 'utf8');
const componentsCss = readFileSync(new URL('../../../theme/components.css', import.meta.url), 'utf8');
const injectStylesSrc = readFileSync(new URL('../../../injectStyles.ts', import.meta.url), 'utf8');
const xyflowCss = readFileSync(
  new URL('../../../../../node_modules/@xyflow/react/dist/style.css', import.meta.url),
  'utf8',
);

function parseRules(css) {
  return postcss.parse(css).nodes.filter((node) => node.type === 'rule');
}

function getDeclarations(rules, selector) {
  const result = {};
  for (const rule of rules) {
    if (rule.selectors.includes(selector)) {
      for (const decl of rule.nodes) {
        if (decl.type === 'decl') result[decl.prop] = decl.value;
      }
    }
  }
  return result;
}

test('upstream xyflow precondition: draggable node sets cursor: grab', () => {
  const xyflowRules = parseRules(xyflowCss);
  const draggableDecls = getDeclarations(xyflowRules, '.react-flow__node.draggable');
  assert.equal(draggableDecls.cursor, 'grab');
});

test('promptTokenEditor.css isolates editor cursor, selection, disabled state, and chrome from node drag cursor', () => {
  const rules = parseRules(promptEditorCss);

  assert.equal(getDeclarations(rules, '.wf-prompt-editor-container').cursor, 'default');

  const editor = getDeclarations(rules, '.wf-prompt-token-editor');
  assert.equal(editor.cursor, 'text');
  assert.equal(editor['user-select'], 'text');
  assert.equal(editor['-webkit-user-select'], 'text');

  assert.equal(getDeclarations(rules, '.wf-prompt-token-editor[aria-disabled="true"]').cursor, 'not-allowed');
  assert.equal(getDeclarations(rules, '.wf-prompt-token-editor[contenteditable="false"]').cursor, 'not-allowed');

  const token = getDeclarations(rules, '.wf-prompt-token');
  assert.equal(token.cursor, 'default');
  assert.equal(token['user-select'], 'none');

  assert.equal(
    getDeclarations(rules, '.wf-prompt-token-editor[aria-disabled="true"] .wf-prompt-token').cursor,
    'not-allowed',
  );
  assert.equal(
    getDeclarations(rules, '.wf-prompt-token-editor[contenteditable="false"] .wf-prompt-token').cursor,
    'not-allowed',
  );

  assert.equal(getDeclarations(rules, '.wf-prompt-token-meta-bar').cursor, 'default');
});

test('components.css explicitly sets cursor and selection on ConfigPanel shell and sibling node inputs', () => {
  const rules = parseRules(componentsCss);

  assert.equal(getDeclarations(rules, '.wf-panel-shell').cursor, 'default');
  assert.equal(getDeclarations(rules, '.wf-floating-top-pill').cursor, 'default');

  const promptInput = getDeclarations(rules, '.wf-config-panel__prompt-input');
  assert.equal(promptInput.cursor, 'text');
  assert.equal(promptInput['user-select'], 'text');

  const nodeHeaderInput = getDeclarations(rules, '.wf-node-header__input');
  assert.equal(nodeHeaderInput.cursor, 'text');
  assert.equal(nodeHeaderInput['user-select'], 'text');

  const groupHeaderInput = getDeclarations(rules, '.wf-group-header-pill__input');
  assert.equal(groupHeaderInput.cursor, 'text');
  assert.equal(groupHeaderInput['user-select'], 'text');
});

test('injectStyles.ts loads promptTokenEditor.css after xyflow base and components.css', () => {
  const arrayStart = injectStylesSrc.indexOf('const STYLESHEETS');
  assert.ok(arrayStart >= 0, 'injectStyles.ts must declare STYLESHEETS array');
  const slice = injectStylesSrc.slice(arrayStart);
  const xyflowIdx = slice.indexOf('css: xyflowCss');
  const componentsIdx = slice.indexOf('css: componentsCss');
  const promptEditorIdx = slice.indexOf('css: promptTokenEditorCss');
  assert.ok(xyflowIdx >= 0 && componentsIdx > xyflowIdx && promptEditorIdx > componentsIdx);
});
