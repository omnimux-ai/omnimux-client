import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
assert.equal(typeof build, 'function');
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { DEFAULT_FALLBACK_CATALOG } from './test-fixtures/legacy-catalog.js';

// React DOM interaction regression grounded in #3071 ego-browser verification.
// This offline test does not claim real-browser or paid-generation evidence.
test('image channel switch retains ratio and narrows standard resolution/batch without widening', async () => {
  const require = createRequire(import.meta.url);
  const reactPath = dirname(require.resolve('react/package.json'));
  const reactDomPath = dirname(require.resolve('react-dom/package.json'));
  const dir = mkdtempSync(join(tmpdir(), 'gpt-image-ui-3071-'));
  const output = join(dir, 'entry.mjs');
  assert.equal(typeof reactPath, 'string');
  await build({ stdin: { contents: `export { useMediaGenerationConfig, MediaConfigControls } from './MediaConfigControls.jsx';`, resolveDir: dirname(fileURLToPath(import.meta.url)) }, bundle: true, format: 'esm', platform: 'node', outfile: output, plugins: [{ name: 'shared-react', setup(build) { build.onResolve({ filter: /^react$/ }, () => ({ path: require.resolve('react'), external: true })); } }] });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const prior = new Map();
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    prior.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ image: DEFAULT_FALLBACK_CATALOG.image }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  let root;
  try {
    const React = require('react');
    const { act } = require('react-dom/test-utils');
    const { createRoot } = require('react-dom/client');
    const { useMediaGenerationConfig, MediaConfigControls } = await import(pathToFileURL(output).href);
    function Probe() { const config = useMediaGenerationConfig(); return React.createElement(React.Fragment, null, React.createElement(MediaConfigControls, { config, showModeSwitch: false }), React.createElement('output', { id: 'state' }, JSON.stringify({ channel: config.channel?.id, params: config.params }))); }
    root = createRoot(document.getElementById('root'));
    await act(async () => root.render(React.createElement(Probe)));
    const click = async (selector) => { const node = document.querySelector(selector); assert.ok(node, selector); await act(async () => node.click()); };
    const option = async (scope, label) => { const node = [...document.querySelectorAll(`${scope} button`)].find((button) => button.textContent.trim() === label); assert.ok(node, label); await act(async () => node.click()); };
    const state = () => JSON.parse(document.getElementById('state').textContent);
    const channel = async (id) => { await click('#modelCascadeTriggerBtn'); const buttons = [...document.querySelectorAll('.omx-version-row')]; const node = buttons.find(button => button.querySelector('.omx-version-name')?.textContent === id); assert.ok(node, id); await act(async () => node.click()); };
    assert.equal(state().channel, 'standard');
    const trigger = document.querySelector('#modelCascadeTriggerBtn');
    assert.equal(trigger.textContent.trim(), 'GPT Image 2.5', '模型胶囊只显示模型名称');
    assert.equal(trigger.querySelector('.omx-channel-name-display'), null, '模型胶囊不得渲染渠道分组名');
    assert.equal(trigger.getAttribute('title'), 'GPT Image 2.5');
    assert.equal(trigger.getAttribute('aria-label'), '模型：GPT Image 2.5');
    const { parseCatalogToCascade, imageParameterOptions } = await import('./MediaViewerComposerData.js');
    const imageModels = parseCatalogToCascade(DEFAULT_FALLBACK_CATALOG.image).flatMap(brand => brand.models);
    // The fallback now pins gpt-image-2.5's default line to 1K while seedream-5-0-pro keeps the full domain.
    const defaultResolutionOptions = Object.fromEntries(imageModels.map(model => [
      model.id,
      imageParameterOptions(model, model.channels[0]).resolution.options.map(option => option.value),
    ]));
    assert.deepEqual(defaultResolutionOptions, {
      'gpt-image-2.5': ['1K'],
      'seedream-5-0-pro': ['1K', '2K', '4K'],
    });
    for (const model of imageModels) {
      const options = imageParameterOptions(model, model.channels[0]);
      assert.equal(options.resolution.defaultValue, '1K');
      assert.doesNotMatch(options.resolution.defaultValue, /x/);
    }
    await channel('经济版');
    await click('#paramSummaryTriggerBtn');
    await option('.omx-ratio-grid', '3:2');
    await option('.omx-subcol-clarity', '4K');
    await option('.omx-subcol-quality', '高清');
    await option('.omx-subcol-sound', '4');
    assert.deepEqual(state().params, { aspectRatio: '3:2', resolution: '4K', quality: 'hd', batch: '4', operation: '文生图' });
    await click('#paramSummaryTriggerBtn');
    await channel('标准版');
    await click('#paramSummaryTriggerBtn');
    assert.deepEqual(state().params, { aspectRatio: '3:2', resolution: '1K', batch: '4', operation: '文生图' });
    const stdClarityBtn = document.querySelector('.omx-subcol-clarity button');
    assert.ok(stdClarityBtn, '标准版仅 1K 单选项时仍应渲染只读清晰度胶囊');
    assert.equal(stdClarityBtn.textContent.trim(), '1K');
    assert.equal(stdClarityBtn.disabled, true);
    assert.equal(stdClarityBtn.classList.contains('is-readonly'), true);
    assert.equal(document.querySelector('.omx-subcol-quality'), null, '标准版禁用 quality 时应隐藏质量选择器');
    assert.deepEqual([...document.querySelectorAll('.omx-subcol-sound button')].map(b => b.textContent.trim()), ['1', '2', '4']);
    assert.equal(document.querySelectorAll('.omx-ratio-grid button').length, 9);
    await option('.omx-ratio-grid', '自适应');
    assert.equal(state().params.aspectRatio, 'auto');
    await click('#paramSummaryTriggerBtn');
    // 经济版 is the remaining unconstrained image line; switching back to it must widen clarity/quality/batch again.
    await channel('经济版');
    await click('#paramSummaryTriggerBtn');
    assert.deepEqual([...document.querySelectorAll('.omx-subcol-clarity button')].map(b => b.textContent.trim()), ['1K', '2K', '4K']);
    assert.deepEqual([...document.querySelectorAll('.omx-subcol-quality button')].map(b => b.textContent.trim()), ['标准', '高清']);
    assert.deepEqual([...document.querySelectorAll('.omx-subcol-sound button')].map(b => b.textContent.trim()), ['1', '2', '4']);
  } finally {
    if (root) { const { act } = require('react-dom/test-utils'); await act(async () => root.unmount()); }
    globalThis.fetch = previousFetch;
    for (const [name, descriptor] of prior) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; }
    dom.window.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
