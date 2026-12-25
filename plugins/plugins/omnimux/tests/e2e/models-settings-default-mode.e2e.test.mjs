/**
 * E2E: 设置页分组卡片与「默认模式 / 思考等级」下拉（Issue #2003）
 *
 * 真实渲染设置卡片组件（esbuild 打包 -> jsdom -> React），UI 原子组件使用轻量桩，
 * 验证分组卡片结构、选项构造、无「自动」前缀的纯模式名呈现以及思考等级档位。
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import React, { act } from 'react';
import { Simulate } from 'react-dom/test-utils';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const CARD = new URL('../../src/client/ModelsSettingsCard.jsx', import.meta.url).pathname;

const CATALOG = {
  text: [{ id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' }],
  image: [{ id: 'gpt-image-2.5', label: 'GPT Image 2.5' }],
  video: [
    { id: 'minimax-h3', label: 'MiniMax H3' },
    { id: 'seedance-2-5', label: 'Seedance 2.5' },
    { id: 'seedance-2-0', label: 'Seedance 2.0' },
  ],
  audio: [{ id: 'seed-audio-1.0', label: 'Seed Audio 1.0' }],
  defaults: {
    text: 'gemini-3.8-flash',
    image: 'gpt-image-2.5',
    video: 'minimax-h3',
    audio: 'seed-audio-1.0',
  },
  defaultOperations: {
    video: { modelId: 'minimax-h3', operationId: 'video_multi_ref', rule: 'auto' },
    image: { modelId: 'gpt-image-2.5', operationId: 'text_to_image', rule: 'first_operation' },
  },
  models: [
    {
      id: 'minimax-h3',
      operations: [
        { id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' } },
        { id: 'video_multi_ref', label: '全能参考', listed: true, output: { type: 'video' } },
      ],
    },
    {
      id: 'gpt-image-2.5',
      operations: [
        { id: 'text_to_image', label: '文生图', listed: true, output: { type: 'image' } },
        { id: 'multi_reference', label: '垫图参考', listed: false, output: { type: 'image' } },
      ],
    },
  ],
};

const ZH = {
  'models.title': '创作画布默认模型',
  'models.description': '仅影响新建节点',
  'models.groupText': '文本',
  'models.groupImage': '图片',
  'models.groupVideo': '视频',
  'models.groupAudio': '音频',
  'models.rowModel': '默认模型',
  'models.rowMode': '默认模式',
  'models.rowToolModel': '工具模型',
  'models.toolAuto': '自动（跟随当前对话）',
  'models.loading': '加载模型列表…',
  'models.reset': '恢复默认',
  'models.operationAutoBare': '自动（按目录推荐）',
  'models.unavailable': '已不可用',
  'models.modeUnavailable': '所选模型不可用',
  'models.loadFailed': '模型列表加载失败',
  'models.unavailableFallback': '当前模型已不可用，新建节点将自动使用 {model}，请重选或恢复默认',
  'models.unavailableHint': '当前模型已不可用，请重选或恢复默认',
};
const t = (key, params) => {
  const template = ZH[key] ?? key;
  if (!params) return template;
  let rendered = template;
  for (const [paramKey, paramValue] of Object.entries(params)) {
    rendered = rendered.replaceAll(`{${paramKey}}`, String(paramValue ?? ''));
  }
  return rendered;
};

function createScope(initialValues = {}) {
  const snap = { status: 'ready', value: { ...initialValues }, writable: true, user: { ...initialValues } };
  const listeners = new Set();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set: async (field, value) => {
      snap.value = Object.fromEntries([...Object.entries(snap.value).filter(([k]) => k !== field), [field, value]]);
      snap.user = Object.fromEntries([...Object.entries(snap.user).filter(([k]) => k !== field), [field, value]]);
      notify();
      return true;
    },
    unset: async (field) => {
      snap.value = Object.fromEntries(Object.entries(snap.value).filter(([k]) => k !== field));
      snap.user = Object.fromEntries(Object.entries(snap.user).filter(([k]) => k !== field));
      notify();
      return true;
    },
    mutate: async () => true,
  };
}

async function loadCard() {
  globalThis.React = React;
  const output = await build({
    entryPoints: [CARD],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'dsh-ui-kit'],
    loader: { '.jsx': 'jsx' },
  });
  const mod = { exports: {} };
  const stubRequire = (id) => {
    if (id === 'dsh-ui-kit') {
      return {
        Button: ({ children, loading: _loading, ...rest }) => React.createElement('button', rest, children),
        ConfirmModal: ({ open, children }) => (open ? React.createElement('div', { 'data-testid': 'confirm-modal' }, children) : null),
        InputField: ({ value, ...rest }) => React.createElement('input', { value, ...rest }),
        DropdownSelect: ({ id, value, options, placeholder, disabled, onChange, ...rest }) => React.createElement(
          'select',
          { id, 'data-testid': id, 'data-placeholder': placeholder, disabled, value, onChange: (event) => onChange(event.target.value), ...rest },
          options.map((option) => React.createElement('option', { key: option.value, value: option.value, disabled: option.disabled }, option.label)),
        ),
        Switch: ({ id, checked, disabled, onChange, ...rest }) => React.createElement('button', { type: 'button', role: 'switch', id, 'aria-checked': checked, disabled, onClick: () => onChange && onChange(!checked), ...rest }),
      };
    }
    return require(id);
  };
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(stubRequire, mod, mod.exports);
  return mod.exports.ModelsSettingsCard;
}

async function renderCard(initialValues = {}, catalog = CATALOG, fetchImpl) {
  const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>');
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.fetch = fetchImpl || (async () => ({ ok: true, json: async () => catalog }));
  const { createRoot } = await import('react-dom/client');
  const Card = await loadCard();
  const root = createRoot(document.querySelector('main'));
  await act(async () => {
    root.render(React.createElement(Card, { t, scope: createScope(initialValues) }));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { document: dom.window.document, root };
}

describe('E2E: 设置页分组卡片与默认模式', () => {
  it('renders four grouped cards with concise row labels and no auto prefix in mode select', async () => {
    const { document, root } = await renderCard();

    // 1. 分组标题断言
    const groupTitles = [...document.querySelectorAll('.omnimux-models-card__group-title')].map((el) => el.textContent.trim());
    assert.deepEqual(groupTitles.slice(0, 4), ['文本', '图片', '视频', '音频']);

    // 2. 死控件 defaultTextReasoning 已移除，文本组提供 toolModel 选择器
    assert.equal(document.querySelector('[data-testid="omnimux-defaultTextReasoning"]'), null, 'dead defaultTextReasoning select must not render');
    const toolSelect = document.querySelector('[data-testid="omnimux-toolModel"]');
    assert.ok(toolSelect, 'text group must render toolModel select');
    assert.equal(toolSelect.value, 'auto');

    // 3. 视频默认模式行：仅显示纯模式名，无“自动”前缀
    const videoMode = document.querySelector('[data-testid="omnimux-defaultVideoOperation"]');
    assert.ok(videoMode, 'video group must render defaultVideoOperation select');
    const videoOptions = [...videoMode.querySelectorAll('option')].map((opt) => opt.textContent);
    assert.ok(videoOptions.includes('全能参考'));
    assert.ok(videoOptions.includes('文生视频'));
    assert.equal(videoOptions.some((opt) => opt.includes('自动')), false, 'mode options must not contain auto prefix');
    assert.equal(videoMode.value, 'video_multi_ref', 'unconfigured video mode resolves to recommended multi-ref');

    // 4. 图片默认模式行：不含未上架模式
    const imageMode = document.querySelector('[data-testid="omnimux-defaultImageOperation"]');
    assert.ok(imageMode, 'image group must render defaultImageOperation select');
    const imageOptions = [...imageMode.querySelectorAll('option')].map((opt) => opt.textContent);
    assert.ok(imageOptions.includes('文生图'));
    assert.equal(imageOptions.some((opt) => opt.includes('垫图参考')), false, 'unlisted mode must not appear in picker');

    await act(() => root.unmount());
  });

  it('renders toolModel options from catalog.tools and never revives defaultTextReasoning', async () => {
    const catalog = {
      ...CATALOG,
      tools: [{ id: 'openai-codex:gpt-5.4', label: 'GPT-5.4 (Codex)' }],
      models: [...CATALOG.models, {
        id: 'gemini-3.8-flash',
        executionProfile: {
          reasoningEfforts: { low: 'low', medium: 'medium', high: 'high' },
          defaultReasoningEffort: 'medium',
        },
      }],
    };
    const { document, root } = await renderCard({}, catalog);
    assert.equal(document.querySelector('[data-testid="omnimux-defaultTextReasoning"]'), null);
    const select = document.querySelector('[data-testid="omnimux-toolModel"]');
    assert.ok(select, 'toolModel select must render');
    assert.deepEqual([...select.querySelectorAll('option')].map((option) => option.textContent), ['自动（跟随当前对话）', 'GPT-5.4 (Codex)']);
    assert.equal(select.value, 'auto');
    await act(() => root.unmount());
  });

  it('shows disabled friendly unavailable state, fallback hint, modeUnavailable, and recovers on reset', async () => {
    const catalog = {
      ...CATALOG,
      video: CATALOG.video.filter((row) => row.id !== 'minimax-h3'),
      defaults: { ...CATALOG.defaults, video: 'seedance-2-5' },
      defaultsMeta: {
        video: { modelId: 'seedance-2-5', source: 'gateway-recommended', needsConfirmation: true },
      },
      defaultOperations: {
        ...CATALOG.defaultOperations,
        video: { modelId: 'seedance-2-5', operationId: 'video_multi_ref', rule: 'auto' },
      },
      models: [
        ...CATALOG.models.filter((row) => row.id !== 'minimax-h3'),
        { id: 'minimax-h3', label: 'MiniMax H3', listed: false, operations: [] },
        {
          id: 'seedance-2-5',
          label: 'Seedance 2.5',
          operations: [
            { id: 'video_multi_ref', label: '全能参考', listed: true, output: { type: 'video' } },
            { id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' } },
          ],
        },
      ],
    };
    const { document, root } = await renderCard({ defaultVideoModel: 'minimax-h3' }, catalog);

    const videoModel = document.querySelector('[data-testid="omnimux-defaultVideoModel"]');
    const unavailableOption = [...videoModel.querySelectorAll('option')].find((opt) => opt.value === 'minimax-h3');
    assert.equal(unavailableOption?.textContent, 'MiniMax H3 (已不可用)');
    assert.equal(unavailableOption?.disabled, true);
    assert.equal(videoModel.value, 'minimax-h3');

    const hint = document.querySelector('[data-unavailable-hint="defaultVideoModel"]');
    assert.equal(hint?.textContent, '当前模型已不可用，新建节点将自动使用 Seedance 2.5，请重选或恢复默认');

    const videoMode = document.querySelector('[data-testid="omnimux-defaultVideoOperation"]');
    assert.equal(videoMode.disabled, true);
    assert.equal(videoMode.getAttribute('data-placeholder'), '所选模型不可用');

    const resetBtn = document.querySelector('.omnimux-models-card__reset');
    await act(async () => {
      resetBtn?.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    assert.equal(videoModel.value, 'auto');
    assert.equal(document.querySelector('[data-unavailable-hint="defaultVideoModel"]'), null);
    assert.equal(videoMode.disabled, false);
    assert.equal(videoMode.value, 'video_multi_ref');

    await act(() => root.unmount());
  });

  it('recovers immediately without unmounting when switching directly to another listed model', async () => {
    const catalog = {
      ...CATALOG,
      video: CATALOG.video.filter((row) => row.id !== 'minimax-h3'),
      defaults: { ...CATALOG.defaults, video: 'seedance-2-5' },
      defaultsMeta: {
        video: { modelId: 'seedance-2-5', source: 'gateway-recommended', needsConfirmation: true },
      },
      models: [
        ...CATALOG.models.filter((row) => row.id !== 'minimax-h3'),
        { id: 'minimax-h3', label: 'MiniMax H3', listed: false, operations: [] },
        {
          id: 'seedance-2-0',
          label: 'Seedance 2.0',
          operations: [{ id: 'text_to_video', label: '文生视频', listed: true, output: { type: 'video' } }],
        },
      ],
    };
    const { document, root } = await renderCard({ defaultVideoModel: 'minimax-h3' }, catalog);

    const videoModel = document.querySelector('[data-testid="omnimux-defaultVideoModel"]');
    const videoMode = document.querySelector('[data-testid="omnimux-defaultVideoOperation"]');
    assert.equal(videoMode.disabled, true);

    await act(async () => {
      Simulate.change(videoModel, { target: { value: 'seedance-2-0' } });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    assert.equal(document.querySelector('[data-testid="omnimux-defaultVideoModel"]'), videoModel);
    assert.equal(videoModel.value, 'seedance-2-0');
    assert.equal(document.querySelector('[data-unavailable-hint="defaultVideoModel"]'), null);
    assert.equal(videoMode.disabled, false);
    assert.equal(videoMode.value, 'text_to_video');

    await act(() => root.unmount());
  });

  it('shows loadFailed placeholder instead of unavailable badge when catalog fetch fails', async () => {
    const { document, root } = await renderCard(
      { defaultVideoModel: 'minimax-h3' },
      CATALOG,
      async () => ({ ok: false, status: 503, json: async () => ({}) }),
    );

    const videoModel = document.querySelector('[data-testid="omnimux-defaultVideoModel"]');
    assert.equal(videoModel.disabled, true);
    assert.equal(videoModel.querySelector('option')?.textContent, 'minimax-h3');
    assert.equal(document.querySelector('[data-unavailable-hint="defaultVideoModel"]'), null);

    const videoMode = document.querySelector('[data-testid="omnimux-defaultVideoOperation"]');
    assert.equal(videoMode.disabled, true);
    assert.equal(videoMode.getAttribute('data-placeholder'), '模型列表加载失败');

    await act(() => root.unmount());
  });
});
