import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkContentForTransparencyViolations } from '../../../../scripts/guard-no-transparent-popover.mjs';
import { PROMPT_LIBRARY_CSS } from './prompt-library-styles.js';

const STYLES_REL_PATH = 'plugins/omnimux-viewer/src/media-viewer/prompt-library-styles.js';

function extractRule(source, selector) {
  const start = source.indexOf(selector);
  assert.notEqual(start, -1, `样式中必须存在选择器 ${selector}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`选择器 ${selector} 规则块未闭合`);
}

describe('prompt-library-styles opaque modal surface', () => {
  it('uses opaque layer-2 background on .omx-pl-modal-dialog with zero translucent menu tokens', () => {
    const dialogRule = extractRule(PROMPT_LIBRARY_CSS, '.omx-pl-modal-dialog {');
    assert.match(
      dialogRule,
      /background:\s*var\(--dsw-alias-bg-layer-2,\s*var\(--dsw-alias-bg-base\)\);/,
    );
    assert.doesNotMatch(PROMPT_LIBRARY_CSS, /--dsw-specific-menu/);
    assert.doesNotMatch(PROMPT_LIBRARY_CSS, /--dsw-menu-surface-fill/);
    assert.doesNotMatch(PROMPT_LIBRARY_CSS, /backdrop-filter/);

    const narrowStart = PROMPT_LIBRARY_CSS.indexOf('@media (max-width: 760px)');
    assert.notEqual(narrowStart, -1);
    const narrowBlock = PROMPT_LIBRARY_CSS.slice(narrowStart);
    const narrowDialogRule = extractRule(narrowBlock, '.omx-pl-modal-dialog {');
    assert.doesNotMatch(narrowDialogRule, /transparent|--dsw-specific-menu|--dsw-menu-surface-fill|backdrop-filter/);
  });

  it('passes guard-no-transparent-popover with zero fatal violations on PROMPT_LIBRARY_CSS', () => {
    const violations = checkContentForTransparencyViolations(PROMPT_LIBRARY_CSS, STYLES_REL_PATH);
    const fatalViolations = violations.filter((item) => item.fatal);
    assert.deepEqual(fatalViolations, []);
  });

  it('keeps opaque official DSW background tokens on sibling modal surfaces', () => {
    assert.match(extractRule(PROMPT_LIBRARY_CSS, '.omx-pl-modal-media {'), /background:\s*var\(--dsw-alias-bg-module-platform\);/);
    assert.match(extractRule(PROMPT_LIBRARY_CSS, '.omx-pl-modal-index {'), /background:\s*var\(--dsw-alias-bg-layer-2\);/);
    assert.match(extractRule(PROMPT_LIBRARY_CSS, '.omx-pl-modal-info {'), /background:\s*var\(--dsw-alias-card-fill\);/);
    assert.match(extractRule(PROMPT_LIBRARY_CSS, '.omx-pl-modal-actions {'), /background:\s*var\(--dsw-alias-card-fill\);/);
  });

  it('deterministically triggers POPOVER_NO_TRANSLUCENT_MENU_TOKEN when reverted to --dsw-specific-menu', () => {
    const revertedCss = PROMPT_LIBRARY_CSS.replace(
      'background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-base));',
      'background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-2));',
    );
    assert.notEqual(revertedCss, PROMPT_LIBRARY_CSS);
    const hits = checkContentForTransparencyViolations(revertedCss, STYLES_REL_PATH);
    assert.ok(
      hits.some((item) => item.rule === 'POPOVER_NO_TRANSLUCENT_MENU_TOKEN' && item.fatal),
      `Expected POPOVER_NO_TRANSLUCENT_MENU_TOKEN on reverted modal CSS, got: ${JSON.stringify(hits)}`,
    );
  });
});
