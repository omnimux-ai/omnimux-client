/**
 * Regression tests for PR #1473 polish items:
 * 1. Anchor connector stems match the 16px card-to-node gap without a 1px overhang.
 * 2. Both VideoBreakdownModal and VideoElementReplaceModal keep the same DOM node
 *    instance and active focus element when viewport resizing crosses the 640px breakpoint.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const WORKFLOW_ROOT = join(here, '..');
const pluginRequire = createRequire(join(WORKFLOW_ROOT, 'package.json'));
const { JSDOM } = pluginRequire('jsdom');
const esbuild = pluginRequire('esbuild');

const readRel = (rel) => readFileSync(join(WORKFLOW_ROOT, rel), 'utf8');

function installDom(width = 1280, height = 800) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true, writable: true });
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true, writable: true });
  globalThis.window = window;
  globalThis.document = window.document;
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true, writable: true });
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.HTMLInputElement = window.HTMLInputElement;
  globalThis.HTMLTextAreaElement = window.HTMLTextAreaElement;
  globalThis.Element = window.Element;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;
  globalThis.PointerEvent = window.PointerEvent ?? window.MouseEvent;
  globalThis.KeyboardEvent = window.KeyboardEvent;
  globalThis.FocusEvent = window.FocusEvent;
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
  window.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.requestAnimationFrame = window.requestAnimationFrame;
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return window;
}

test('anchor card connector stems align exactly to the 16px gap without 1px overhang', () => {
  const cssSrc = readRel('src/canvas/theme/videoTools.css');
  const rightRule = cssSrc.match(/\.wf-video-anchor-card__connector--right\s*\{([^}]*)\}/);
  const leftRule = cssSrc.match(/\.wf-video-anchor-card__connector--left\s*\{([^}]*)\}/);
  assert.ok(rightRule, 'right connector rule must exist');
  assert.ok(leftRule, 'left connector rule must exist');
  assert.match(rightRule[1], /(?:^|[;\s])left:\s*-16px;/, 'right connector must offset by exact -16px gap');
  assert.match(leftRule[1], /(?:^|[;\s])right:\s*-16px;/, 'left connector must offset by exact -16px gap');
  assert.doesNotMatch(rightRule[1], /-17px/, 'no -17px overhang on right connector');
  assert.doesNotMatch(leftRule[1], /-17px/, 'no -17px overhang on left connector');
});
