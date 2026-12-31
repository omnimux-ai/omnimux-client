/**
 * Cross-stylesheet regression guard for Comfy paused panel (#1563).
 * Prevents host PRODUCT_STAGE_CHROME `[class*="frame"]` grid-template-columns !important
 * rules from collapsing any `*frame*` grid rule inside omnimux-workflow theme CSS.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_ROOT = join(here, '..');
const REPO_ROOT = join(WORKFLOW_ROOT, '../../..');
const THEME_DIR = join(WORKFLOW_ROOT, 'src/canvas/theme');

function parseCssRules(css) {
  const clean = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = re.exec(clean))) {
    const header = match[1].trim();
    const body = match[2];
    if (!header || header.startsWith('@')) continue;
    for (const part of header.split(',')) {
      const selector = part.trim();
      if (selector) rules.push({ selector, body });
    }
  }
  return rules;
}

function extractTemplate(source, anchor) {
  const start = source.indexOf(anchor);
  assert.ok(start >= 0, `missing style anchor: ${anchor}`);
  const bodyStart = start + anchor.length;
  const end = source.indexOf('\n`', bodyStart);
  assert.ok(end > bodyStart, `unterminated style template: ${anchor}`);
  return source.slice(bodyStart, end);
}

test('no omnimux-workflow theme stylesheet uses display:grid on a *frame* selector colliding with host chrome', () => {
  const convBoxSrc = readFileSync(join(REPO_ROOT, 'plugins/plugins/omnimux/src/client/conversation-box.js'), 'utf8');
  const chromeCss = extractTemplate(convBoxSrc, 'export const PRODUCT_STAGE_CHROME = `');
  const hostRules = parseCssRules(chromeCss);
  const hostFrameGridCols = hostRules.filter(
    ({ selector, body }) => selector.includes('[class*="frame"]') && /grid-template-columns\s*:/i.test(body),
  );
  assert.ok(
    hostFrameGridCols.length > 0,
    'PRODUCT_STAGE_CHROME must still contain [class*="frame"] rules overriding grid-template-columns',
  );
  const hostForcedDisplayGrid = hostRules.filter(
    ({ selector, body }) => selector.includes('[class*="frame"]') && /display\s*:\s*(?:inline-)?grid\b/i.test(body),
  );
  assert.deepEqual(
    hostForcedDisplayGrid,
    [],
    'PRODUCT_STAGE_CHROME [class*="frame"] rules must not force display:grid',
  );

  const cssFiles = readdirSync(THEME_DIR).filter((name) => name.endsWith('.css')).sort();
  assert.ok(cssFiles.includes('comfyPage.css'), 'comfyPage.css must exist in theme directory');

  const collisions = [];
  for (const file of cssFiles) {
    const css = readFileSync(join(THEME_DIR, file), 'utf8');
    for (const { selector, body } of parseCssRules(css)) {
      if (/frame/i.test(selector) && /display\s*:\s*(?:inline-)?grid\b/i.test(body)) {
        collisions.push(`${file}: ${selector}`);
      }
    }
  }
  assert.deepEqual(
    collisions,
    [],
    `theme CSS selectors containing "frame" must not use display:grid (collisions: ${collisions.join(', ')})`,
  );
});

test('.wf-comfy-page-panel__frame-paused uses flex centering immune to host grid-template-columns overrides', () => {
  const comfyCss = readFileSync(join(THEME_DIR, 'comfyPage.css'), 'utf8');
  const rules = parseCssRules(comfyCss).filter((r) => r.selector === '.wf-comfy-page-panel__frame-paused');
  assert.equal(rules.length, 1, 'comfyPage.css must define .wf-comfy-page-panel__frame-paused exactly once');
  const { body } = rules[0];
  assert.match(body, /display\s*:\s*flex\s*;/);
  assert.match(body, /align-items\s*:\s*center\s*;/);
  assert.match(body, /justify-content\s*:\s*center\s*;/);
  assert.match(body, /text-align\s*:\s*center\s*;/);
  assert.doesNotMatch(body, /display\s*:\s*(?:inline-)?grid\b/i);
});
