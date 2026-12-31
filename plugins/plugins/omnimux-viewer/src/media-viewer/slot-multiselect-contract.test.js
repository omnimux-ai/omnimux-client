import assert from 'node:assert/strict';
import { before, after, describe, it } from 'node:test';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  acceptForSlot,
  formatSlotFormatSummary,
  inferMimeType,
  isAllowedReferenceUrl,
  resolveDesktopFilePath,
  slotPlan,
} from './media-slot.js';
import { buildModelCatalog } from '../../../omnimux/src/catalog/list.js';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '../../../..');
const require = createRequire(import.meta.url);
let scratch;
let production;

const REAL_CATALOG = buildModelCatalog();
const REAL_IMAGE_MODELS = REAL_CATALOG.image.filter((m) => ['gpt-image-2.5', 'muse-image', 'nano-banana-2-lite'].includes(m.id));
const REAL_VIDEO_MODELS = REAL_CATALOG.video.filter((m) => ['seedance-2-5', 'wan-3.0', 'minimax-h3-video', 'seedance-2-0'].includes(m.id));

before(async () => {
  mkdirSync(join(rootDir, '.tmp'), { recursive: true });
  scratch = mkdtempSync(join(rootDir, '.tmp', 'slot-multiselect-contract-'));
  const output = join(scratch, 'production.mjs');
  await build({
    stdin: {
      contents: `
        export { MediaViewerComposer } from './MediaViewerComposer.jsx';
        export { materializeAssetFile } from './MediaViewerTab.jsx';
        export { ensureReferenceTab, resetReferenceAssetCache } from './reference-asset-cache.js';
        export { createMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
      `,
      resolveDir: here,
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: output,
    plugins: [
      {
        name: 'same-react',
        setup(builder) {
          builder.onResolve({ filter: /^react(?:\/jsx-runtime)?$/ }, (args) => ({ path: require.resolve(args.path), external: true }));
          builder.onResolve({ filter: /^react-dom(?:\/|$)/ }, (args) => ({ path: require.resolve(args.path), external: true }));
          builder.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'ui-stub' }));
          builder.onLoad({ filter: /.*/, namespace: 'ui-stub' }, () => ({ contents: 'export const ConfirmModal = () => null; export const GenWaveCard = () => null; export const Button = () => null; export const CopyButton = () => null; export const Tabs = () => null; export const EmptyState = () => null; export const IconButton = () => null; export const IconCloseOutline16 = () => null; export const IconDownloadOutline16 = () => null; export const IconRightUpOutline14 = () => null; export const IconChevronLeftOutline14 = () => null; export const SearchField = () => null; export const DropdownSelect = () => null;', loader: 'js' }));
        },
      },
    ],
  });
  production = await import(pathToFileURL(output).href);
});

after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

function withDomCatalog({ initialMode = 'image', defaultImageModel = 'muse-image', defaultVideoModel = 'seedance-2-5', assets = [], catalogData = null, videoTotalMaxDurationSec = null, hostPathFor = null }, run) {
  return (async () => {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://synthetic.example.test' });
    const prior = new Map();
    const globals = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      HTMLElement: dom.window.HTMLElement,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      prior.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    if (hostPathFor) {
      dom.window.__DSH_HOST_PATHS__ = { pathFor: hostPathFor };
    }

    const baseCatalog = catalogData || {
      image: REAL_IMAGE_MODELS,
      video: videoTotalMaxDurationSec
        ? REAL_VIDEO_MODELS.map((m) => (m.id === 'wan-3.0' ? {
            ...m,
            operations: m.operations.map((op) => (op.id === 'video_multi_ref' ? {
              ...op,
              inputs: op.inputs.map((inp) => (inp.slot === 'reference_videos' ? { ...inp, totalMaxDurationSec: videoTotalMaxDurationSec } : inp)),
            } : op)),
          } : m))
        : REAL_VIDEO_MODELS,
      defaults: { image: defaultImageModel, video: defaultVideoModel },
    };

    const storeKey = Symbol.for('omnimux.mediaViewer.store');
    const previousStore = globalThis[storeKey];
    globalThis[storeKey] = production.createMediaViewerStore();
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target === '/omnimux/model-catalog') {
        return new Response(JSON.stringify(baseCatalog), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (target === '/omnimux/assets/state') {
        return new Response(JSON.stringify({ assets }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`Unexpected fetch in unit test: ${target}`);
    };

    const React = require('react');
    const { act } = require('react-dom/test-utils');
    const { createRoot } = require('react-dom/client');
    const submissions = [];
    production.resetReferenceAssetCache();
    let mounted;
    try {
      mounted = createRoot(document.getElementById('root'));
      await act(async () => {
        mounted.render(React.createElement(production.MediaViewerComposer, {
          initialMode,
          onDirectSubmit: (payload) => submissions.push(payload),
        }));
      });

      const openSlotPicker = async (slotIndex = 0) => {
        const btns = [...document.querySelectorAll('.omx-slot-btn')];
        assert.ok(btns[slotIndex], `Expected slot button at index ${slotIndex}`);
        await act(async () => btns[slotIndex].click());
        assert.ok(document.querySelector('[aria-label="选择参考素材"]'), 'Reference picker must open');
      };

      const uploadLocalFiles = async (files, { stubDurationSec = 4 } = {}) => {
        const createDesc = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
        const revokeDesc = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
        const createElementOrig = document.createElement.bind(document);
        let seq = 0;
        const createdUrls = [];
        const revokedUrls = [];
        Object.defineProperty(URL, 'createObjectURL', {
          configurable: true,
          value: () => {
            seq += 1;
            const url = `blob:unit-476-${seq}`;
            createdUrls.push(url);
            return url;
          },
        });
        Object.defineProperty(URL, 'revokeObjectURL', {
          configurable: true,
          value: (url) => revokedUrls.push(url),
        });
        document.createElement = (tag, options) => {
          const el = createElementOrig(tag, options);
          if (tag === 'video' || tag === 'audio') {
            Object.defineProperty(el, 'duration', { configurable: true, value: stubDurationSec });
            let srcVal = '';
            Object.defineProperty(el, 'src', {
              configurable: true,
              get: () => srcVal,
              set: (v) => {
                srcVal = v;
                queueMicrotask(() => el.onloadedmetadata?.());
              },
            });
          }
          return el;
        };
        try {
          const input = document.querySelector('.omx-ref-picker-popover input[type="file"]');
          assert.ok(input, 'Picker hidden file input must exist');
          Object.defineProperty(input, 'files', { configurable: true, value: files });
          await act(async () => {
            input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 10));
          });
          return { createdUrls, revokedUrls };
        } finally {
          document.createElement = createElementOrig;
          Object.defineProperty(URL, 'createObjectURL', createDesc);
          Object.defineProperty(URL, 'revokeObjectURL', revokeDesc);
        }
      };

      const selectModelOption = async (label) => {
        const modelBtns = [...document.querySelectorAll('.omx-capsule-trigger')];
        assert.ok(modelBtns[0], 'Model trigger must exist');
        await act(async () => modelBtns[0].click());
        const item = [...document.querySelectorAll('.omx-model-card-tile, .omx-menu-row')]
          .find((el) => el.textContent?.includes(label));
        assert.ok(item, `Model option containing ${label} must exist`);
        await act(async () => item.click());
      };

      await run({ dom, act, openSlotPicker, uploadLocalFiles, selectModelOption, submissions });
    } finally {
      if (mounted) await act(async () => mounted.unmount());
      production.resetReferenceAssetCache();
      globalThis.fetch = previousFetch;
      if (previousStore === undefined) delete globalThis[storeKey];
      else globalThis[storeKey] = previousStore;
      for (const [key, desc] of prior) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete globalThis[key];
      }
      dom.window.close();
    }
  })();
}

describe('契约工具纯函数与扩展名覆盖 (#476)', () => {
  it('inferMimeType 支持网关契约全部图片/视频/音频扩展名', () => {
    assert.equal(inferMimeType({ name: 'photo.heic' }), 'image/heic');
    assert.equal(inferMimeType({ name: 'photo.heif' }), 'image/heif');
    assert.equal(inferMimeType({ name: 'photo.avif' }), 'image/avif');
    assert.equal(inferMimeType({ name: 'scan.tiff' }), 'image/tiff');
    assert.equal(inferMimeType({ name: 'clip.mpeg' }), 'video/mpeg');
    assert.equal(inferMimeType({ name: 'track.flac' }), 'audio/flac');
  });

  it('acceptForSlot 与 formatSlotFormatSummary 消费真实目录模型契约且无中点', () => {
    const gpt = REAL_IMAGE_MODELS.find((m) => m.id === 'gpt-image-2.5');
    const gptSlot = slotPlan(gpt, 'image')[0];
    assert.equal(gptSlot.max, 1);
    assert.equal(acceptForSlot(gptSlot).includes('image/png'), true);
    assert.equal(acceptForSlot(gptSlot).includes('image/heic'), false);
    const gptSummary = formatSlotFormatSummary(gptSlot);
    assert.equal(gptSummary.formatsText, 'JPG/PNG/WebP');
    assert.equal(gptSummary.sizeText, '≤5MB');
    assert.equal(`${gptSummary.formatsText}${gptSummary.sizeText}`.includes('·'), false);

    const muse = REAL_IMAGE_MODELS.find((m) => m.id === 'muse-image');
    const museSlot = slotPlan(muse, 'image')[0];
    assert.equal(museSlot.max, 10);
    assert.equal(acceptForSlot(museSlot).includes('.heic'), true);
    assert.equal(acceptForSlot(museSlot).includes('image/avif'), true);

    const seedance = REAL_VIDEO_MODELS.find((m) => m.id === 'seedance-2-5');
    const videoSlots = slotPlan(seedance, 'video', 'video_multi_ref');
    const refVideo = videoSlots.find((s) => s.type === 'video');
    assert.equal(refVideo.max, 10);
    assert.equal(refVideo.maxSizeMb, 200);
    assert.equal(acceptForSlot(refVideo).includes('.mov'), true);
    assert.equal(acceptForSlot(refVideo).includes('video/mp4'), true);
  });
});

describe('图像模式契约对齐与多选导入 (#476)', () => {
  it('GPT Image 2.5 (max 1) 空槽即单选，不显示多选控件，入 1 图后隐藏添加槽', async () => {
    await withDomCatalog({
      initialMode: 'image',
      defaultImageModel: 'gpt-image-2.5',
      assets: [
        { id: 'a1', name: '人像A', type: 'character', files: [{ id: 'f1', kind: 'image', original_name: 'a1.png', size: 1024 }] },
        { id: 'a2', name: '人像B', type: 'character', files: [{ id: 'f2', kind: 'image', original_name: 'a2.png', size: 1024 }] },
      ],
    }, async ({ openSlotPicker, act }) => {
      await openSlotPicker(0);
      const fileInput = document.querySelector('.omx-ref-picker-popover input[type="file"]');
      assert.equal(fileInput.multiple, false, 'GPT Image 2.5 上限为 1 时系统文件选择框必须单选');
      assert.equal(document.querySelectorAll('.omx-ref-picker-check-btn').length, 0, '单选模型不渲染多选勾选圆点');
      assert.equal(document.querySelector('.omx-ref-picker-mode-btn'), null, '单选模型不渲染多选切换按钮');
      const footerText = document.querySelector('.omx-ref-picker-footer')?.textContent || '';
      assert.ok(footerText.includes('JPG/PNG/WebP'), '应渲染契约格式');
      assert.ok(footerText.includes('≤5MB'), '应渲染契约体积上限');
      assert.ok(footerText.includes('0/1'), '应渲染剩余容量');
      assert.equal(footerText.includes('·'), false, '禁止中点分隔符');

      await act(async () => {
        document.querySelector('.omx-ref-picker-asset-card[aria-label="人像A"]')?.click();
      });
      assert.equal(document.querySelector('.omx-ref-picker-popover'), null, '单选点击后立即关浮层');
      assert.equal(document.querySelectorAll('.omx-slot-card').length, 1);
      assert.equal(document.querySelector('.omx-slot-btn'), null, '达上限 1 后隐藏 + 按钮');
    });
  });

  it('Muse Image (max 10) 支持本地多文件一次入槽成叠卡并释放在白名单外或超限文件的 blob URL', async () => {
    await withDomCatalog({
      initialMode: 'image',
      defaultImageModel: 'muse-image',
    }, async ({ dom, openSlotPicker, uploadLocalFiles }) => {
      await openSlotPicker(0);
      const fileInput = document.querySelector('.omx-ref-picker-popover input[type="file"]');
      assert.equal(fileInput.multiple, true, 'Muse Image 上限 10 必须支持 OS 多选');
      assert.ok(fileInput.accept.includes('.heic'), 'accept 必须包含模型声明的 HEIC');

      const files = [
        new dom.window.File(['a'], 'p1.png', { type: 'image/png' }),
        new dom.window.File(['b'], 'p2.jpg', { type: 'image/jpeg' }),
        new dom.window.File(['c'], 'p3.heic', { type: '' }),
        new dom.window.File(['d'], 'p4.webp', { type: 'image/webp' }),
        new dom.window.File(['bad'], 'bad.svg', { type: 'image/svg+xml' }),
      ];
      const { createdUrls, revokedUrls } = await uploadLocalFiles(files);
      assert.equal(createdUrls.length, 5);
      assert.equal(revokedUrls.length, 1, '仅不合规范的 bad.svg 释放 blob URL');
      assert.equal(revokedUrls[0], createdUrls[4]);

      assert.equal(document.querySelector('.omx-ref-picker-popover'), null, '部分成功入槽后关闭浮层');
      assert.equal(document.querySelectorAll('.omx-slot-card').length, 4, '4 张合规图片全部入槽');
      assert.ok(document.querySelector('.omx-slot-group.is-piled'), '满 3 张必须自动收拢成叠卡');
      assert.equal(document.querySelector('.omx-slot-count')?.textContent, '4', '叠卡右下角显示数量 4');
      assert.match(document.querySelector('[role="status"]')?.textContent || '', /已添加 4 项.*1 项未添加/);
    });
  });

  it('Muse Image 资产库支持右上角勾选序号多选并批量添加到叠卡，同时无多余成功 Toast', async () => {
    const assets = [1, 2, 3, 4].map((i) => ({
      id: `img-${i}`,
      name: `参考图${i}`,
      type: 'character',
      files: [{ id: `f-${i}`, kind: 'image', original_name: `ref${i}.png`, size: 2048 }],
    }));
    await withDomCatalog({
      initialMode: 'image',
      defaultImageModel: 'muse-image',
      assets,
    }, async ({ openSlotPicker, act }) => {
      await openSlotPicker(0);
      for (const idx of [1, 2, 3]) {
        const card = document.querySelector(`.omx-ref-picker-asset-card[aria-label="参考图${idx}"]`);
        const checkBtn = card?.querySelector('.omx-ref-picker-check-btn');
        assert.ok(checkBtn, `参考图${idx} 必须渲染勾选圆点`);
        await act(async () => checkBtn.click());
      }
      const checkedNumbers = [...document.querySelectorAll('.omx-ref-picker-check-btn.is-checked')].map((el) => el.textContent);
      assert.deepEqual(checkedNumbers, ['1', '2', '3']);
      const confirmBtn = document.querySelector('.omx-ref-picker-confirm-btn');
      assert.equal(confirmBtn?.textContent, '添加 3 项');

      await act(async () => confirmBtn.click());
      assert.equal(document.querySelector('.omx-ref-picker-popover'), null);
      assert.equal(document.querySelectorAll('.omx-slot-card').length, 3);
      assert.equal(document.querySelector('.omx-slot-count')?.textContent, '3');
      assert.equal(document.querySelector('[role="status"]'), null, '全数成功入槽禁止弹冗余成功提示');
    });
  });

  it('存在 image_edit(max 1) 与 multi_reference(max 4) 的模型在第 1 张入槽后仍保留多图上限', async () => {
    const hybridModel = {
      id: 'hybrid-image-model',
      label: 'Hybrid Image',
      family: 'qa',
      parameters: {},
      channelGroups: [{ id: 'g', label: '默认', default: true }],
      operations: [
        { id: 'text_to_image', output: { type: 'image' }, inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', min: 1, max: 1 }] },
        { id: 'image_edit', output: { type: 'image' }, inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', max: 1, allowedMimes: ['image/png', 'image/jpeg'] }] },
        { id: 'multi_reference', output: { type: 'image' }, inputs: [{ slot: 'reference_images', type: 'image', role: 'reference', max: 4, allowedMimes: ['image/png', 'image/jpeg'] }] },
      ],
    };
    const assets = [1, 2, 3].map((i) => ({
      id: `h-${i}`,
      name: `混排图${i}`,
      type: 'character',
      files: [{ id: `hf-${i}`, kind: 'image', original_name: `h${i}.jpg`, size: 1024 }],
    }));
    await withDomCatalog({
      initialMode: 'image',
      defaultImageModel: 'hybrid-image-model',
      catalogData: { image: [hybridModel], video: [REAL_VIDEO_MODELS[0]], defaults: { image: 'hybrid-image-model', video: REAL_VIDEO_MODELS[0].id } },
      assets,
    }, async ({ openSlotPicker, act }) => {
      await openSlotPicker(0);
      await act(async () => {
        document.querySelector('.omx-ref-picker-asset-card[aria-label="混排图1"]')?.click();
      });
      assert.equal(document.querySelectorAll('.omx-slot-card').length, 1);
      assert.ok(document.querySelector('.omx-slot-btn'), '已入 1 图时仍必须显示 + 按钮以继续添加第 2-4 张');
      await openSlotPicker(0);
      const input = document.querySelector('.omx-ref-picker-popover input[type="file"]');
      assert.equal(input.multiple, true, '已入 1 图、上限 4 时系统选择框仍允许一次再选多张');
    });
  });
});

describe('视频模式模型契约、视频缩略图与桌面多选导入 (#476)', () => {
  it('Seedance 2.5 视频全能参考支持视频多选、格式/大小限制与无封面视频预览；编辑模式保持单视频', async () => {
    const assets = [
      { id: 'v1', name: '镜头1 MP4', type: 'scene', files: [{ id: 'vf1', kind: 'video', original_name: 'v1.mp4', size: 10 * 1024 * 1024, durationSec: 4 }] },
      { id: 'v2', name: '镜头2 MOV', type: 'scene', files: [{ id: 'vf2', kind: 'video', original_name: 'v2.mov', size: 20 * 1024 * 1024, durationSec: 5 }] },
      { id: 'v3', name: '镜头3 MP4', type: 'scene', files: [{ id: 'vf3', kind: 'video', original_name: 'v3.mp4', size: 30 * 1024 * 1024, durationSec: 4 }] },
      { id: 'v-webm', name: '不兼容 WEBM', type: 'scene', files: [{ id: 'vfw', kind: 'video', original_name: 'bad.webm', size: 1024 * 1024, durationSec: 3 }] },
      { id: 'v-big', name: '超限大视频', type: 'scene', files: [{ id: 'vfb', kind: 'video', original_name: 'huge.mp4', size: 220 * 1024 * 1024, durationSec: 6 }] },
    ];

    await withDomCatalog({
      initialMode: 'video',
      defaultVideoModel: 'seedance-2-5',
      assets,
    }, async ({ openSlotPicker, act }) => {
      // Slot 0 = reference_images, Slot 1 = reference_videos
      await openSlotPicker(1);
      const input = document.querySelector('.omx-ref-picker-popover input[type="file"]');
      assert.equal(input.multiple, true, 'Seedance 2.5 reference_videos 上限 10 必须支持多选');
      assert.ok(input.accept.includes('.mov') && input.accept.includes('video/quicktime') && input.accept.includes('video/mp4'));
      assert.equal(input.accept.includes('video/webm'), false);

      // 无封面视频卡片渲染 <video> 而非 <img>
      const card1 = document.querySelector('.omx-ref-picker-asset-card[aria-label="镜头1 MP4"]');
      assert.ok(card1?.querySelector('video'), '无独立封面的视频资产必须在网格内渲染 <video>');
      assert.equal(card1?.querySelector('img'), null);
      assert.equal(card1?.querySelector('.omx-ref-picker-media-badge'), null, '参考缩略图不得再叠加封面角标贴纸');

      // 拦截不兼容格式与超体积
      const webmCheck = document.querySelector('.omx-ref-picker-asset-card[aria-label="不兼容 WEBM"] .omx-ref-picker-check-btn');
      await act(async () => webmCheck?.click());
      assert.equal(document.querySelector('[role="status"]')?.textContent, '当前文件格式不符合要求');
      const bigCheck = document.querySelector('.omx-ref-picker-asset-card[aria-label="超限大视频"] .omx-ref-picker-check-btn');
      await act(async () => bigCheck?.click());
      assert.equal(document.querySelector('[role="status"]')?.textContent, '文件不能超过 200MB');

      // 勾选 3 个合法视频批量入槽成叠卡
      for (const name of ['镜头1 MP4', '镜头2 MOV', '镜头3 MP4']) {
        const btn = document.querySelector(`.omx-ref-picker-asset-card[aria-label="${name}"] .omx-ref-picker-check-btn`);
        await act(async () => btn?.click());
      }
      await act(async () => document.querySelector('.omx-ref-picker-confirm-btn')?.click());
      assert.equal(document.querySelector('.omx-ref-picker-popover'), null);
      const videoSlotGroup = document.querySelectorAll('.omx-slot-group')[1];
      assert.ok(videoSlotGroup?.classList.contains('is-piled'), '3 个视频入槽后必须收拢成视频叠卡');
      assert.equal(videoSlotGroup?.querySelector('.omx-slot-count')?.textContent, '3');

      // 切到视频编辑（source_videos max 1）应单选且不显示多选按钮
      const editTab = [...document.querySelectorAll('.omx-slot-mode')].find((el) => el.textContent?.includes('编辑'));
      assert.ok(editTab, 'Seedance 2.5 应呈现「编辑」模式页签');
      await act(async () => editTab.click());
      await openSlotPicker(0);
      const editInput = document.querySelector('.omx-ref-picker-popover input[type="file"]');
      assert.equal(editInput.multiple, false, 'video_edit source_videos 上限为 1 必须为单选');
      assert.equal(document.querySelectorAll('.omx-ref-picker-check-btn').length, 0);
    });
  });

  it('桌面端桥接本地多选视频映射为 local-file 流式地址成叠卡并可提交；纯浏览器无路径桥接维持拦截', async () => {
    // 1) 桌面宿主存在 __DSH_HOST_PATHS__.pathFor
    await withDomCatalog({
      initialMode: 'video',
      defaultVideoModel: 'wan-3.0',
      hostPathFor: (f) => `/synthetic/user/movies/${f.name}`,
    }, async ({ dom, openSlotPicker, uploadLocalFiles, act, submissions }) => {
      await openSlotPicker(1);
      const videoFiles = [
        new dom.window.File(['v1'], 'clip1.mp4', { type: 'video/mp4' }),
        new dom.window.File(['v2'], 'clip2.mov', { type: '' }),
        new dom.window.File(['v3'], 'clip3.mp4', { type: 'video/mp4' }),
      ];
      const { createdUrls } = await uploadLocalFiles(videoFiles, { stubDurationSec: 3 });
      // readDuration 读取时长临时创建并销毁，但 slot item 本身使用 local-file 相对路径
      assert.equal(createdUrls.length, 3);
      const videoGroup = document.querySelectorAll('.omx-slot-group')[1];
      assert.ok(videoGroup?.classList.contains('is-piled'), '桌面本地选入 3 个视频应成叠卡');
      const cardSrcs = [...videoGroup.querySelectorAll('.omx-slot-card video')].map((el) => el.getAttribute('src'));
      assert.equal(cardSrcs.length, 3);
      assert.ok(cardSrcs.every((src) => src.startsWith('/omnimux-workflow/api/local-file?path=')));

      const textarea = document.querySelector('.omx-mv-prompt-textarea');
      await act(async () => {
        textarea.textContent = '生成动作衔接镜头';
        textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await act(async () => document.querySelector('.omx-send-cta-btn')?.click());
      assert.equal(submissions.length, 1, '桌面端本地视频通过 local-file URL 提交不被本地音视频拦断');
      assert.equal(submissions[0].assets.filter((a) => a.type === 'video').length, 3);
    });

    // 2) 纯 Web 无桌面路径桥接时，本地视频继续被安全拦截并释放 blob URL
    await withDomCatalog({
      initialMode: 'video',
      defaultVideoModel: 'wan-3.0',
      videoTotalMaxDurationSec: 10,
    }, async ({ dom, openSlotPicker, uploadLocalFiles }) => {
      await openSlotPicker(1);
      const f = new dom.window.File(['v'], 'web-only.mp4', { type: 'video/mp4' });
      const { revokedUrls } = await uploadLocalFiles([f], { stubDurationSec: 3 });
      assert.equal(document.querySelector('[role="status"]')?.textContent, '请先上传本地音视频到资产库后再用于生成');
      assert.ok(revokedUrls.some((u) => u.startsWith('blob:unit-476-')));
      assert.equal(document.querySelectorAll('.omx-slot-card').length, 0);
    });
  });

  it('Wan 3.0 视频体积(100MB)与累计总时长上限在批量/连续校验中实时生效', async () => {
    const assets = [
      { id: 'w1', name: '短片1', type: 'scene', files: [{ id: 'wf1', kind: 'video', original_name: 'w1.mp4', size: 20 * 1024 * 1024, durationSec: 6 }] },
      { id: 'w2', name: '短片2', type: 'scene', files: [{ id: 'wf2', kind: 'video', original_name: 'w2.mp4', size: 20 * 1024 * 1024, durationSec: 6 }] },
      { id: 'w-over', name: '超百兆片', type: 'scene', files: [{ id: 'wfo', kind: 'video', original_name: 'w_over.mp4', size: 105 * 1024 * 1024, durationSec: 3 }] },
    ];
    await withDomCatalog({
      initialMode: 'video',
      defaultVideoModel: 'wan-3.0',
      videoTotalMaxDurationSec: 10,
      assets,
    }, async ({ openSlotPicker, act }) => {
      await openSlotPicker(1);
      await act(async () => document.querySelector('.omx-ref-picker-asset-card[aria-label="超百兆片"] .omx-ref-picker-check-btn')?.click());
      assert.equal(document.querySelector('[role="status"]')?.textContent, '文件不能超过 100MB');

      await act(async () => document.querySelector('.omx-ref-picker-asset-card[aria-label="短片1"] .omx-ref-picker-check-btn')?.click());
      await act(async () => document.querySelector('.omx-ref-picker-asset-card[aria-label="短片2"] .omx-ref-picker-check-btn')?.click());
      assert.equal(document.querySelector('[role="status"]')?.textContent, '视频总时长不能超过 10 秒');
      assert.equal(document.querySelector('.omx-ref-picker-confirm-btn')?.textContent, '添加 1 项');
    });
  });

  it('提交物化链路与边界防护：支持 HEIC/HEIF/AVIF/TIFF 与桌面超 5MB 大图流式直通，拒绝 UNC/NUL 路径并拦截同帧重复多选与异步过期上传', async (t) => {
    // 1. isAllowedReferenceUrl 放行新版光栅格式并拦截危险格式与超 5MB base64
    for (const mime of ['image/heic', 'image/heif', 'image/avif', 'image/tiff']) {
      assert.equal(isAllowedReferenceUrl(`data:${mime};base64,AAAA`), true, `${mime} data URL 应被白名单放行`);
    }
    assert.equal(isAllowedReferenceUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), false);
    const oversized = 'data:image/heic;base64,' + 'A'.repeat(Math.ceil((5 * 1024 * 1024 * 4) / 3) + 16);
    assert.equal(isAllowedReferenceUrl(oversized), false);

    // 2. resolveDesktopFilePath 严格拦截 //UNC, \\UNC, NUL 与相对路径
    assert.equal(resolveDesktopFilePath({ path: '/synthetic/safe/photo.heic' }), '/synthetic/safe/photo.heic');
    assert.equal(resolveDesktopFilePath({ path: 'C:\\synthetic\\clip.mp4' }), 'C:\\synthetic\\clip.mp4');
    assert.equal(resolveDesktopFilePath({ path: '//evil-host/share/a.mp4' }), '');
    assert.equal(resolveDesktopFilePath({ path: '\\\\evil-host\\share\\a.mp4' }), '');
    assert.equal(resolveDesktopFilePath({ path: '/synthetic/\0evil.mp4' }), '');
    assert.equal(resolveDesktopFilePath({ path: 'relative/file.mp4' }), '');

    // 3. materializeAssetFile 支持空 MIME 的 .heic/.avif 本地文件，直通 local-file 大图，并将资产库 >5MB 且含 localPath 的图升级流式传输
    const prevFileReader = globalThis.FileReader;
    const prevFetch = globalThis.fetch;
    globalThis.FileReader = class {
      readAsDataURL(blob) {
        const mime = blob?.type || 'application/octet-stream';
        this.result = `data:${mime};base64,AAAA`;
        this.onload?.();
      }
    };
    t.after(() => {
      if (prevFileReader === undefined) delete globalThis.FileReader;
      else globalThis.FileReader = prevFileReader;
      globalThis.fetch = prevFetch;
    });

    const heicMat = await production.materializeAssetFile({
      type: 'image',
      name: 'live-shot.heic',
      url: 'blob:synthetic-heic',
      file: { size: 1024, type: '' },
    });
    assert.equal(heicMat.url, 'data:image/heic;base64,AAAA');

    const streamPassthrough = await production.materializeAssetFile({
      type: 'image',
      name: 'large-8mb.png',
      url: '/omnimux-workflow/api/local-file?path=%2Fsynthetic%2Flarge-8mb.png',
    });
    assert.equal(streamPassthrough.url, '/omnimux-workflow/api/local-file?path=%2Fsynthetic%2Flarge-8mb.png');

    globalThis.fetch = async () => ({
      ok: true,
      blob: async () => ({ size: 8 * 1024 * 1024, type: 'image/png' }),
    });
    const upgradedLib = await production.materializeAssetFile({
      type: 'image',
      name: 'lib-big.png',
      url: '/omnimux/assets/library/preview?id=a1&file=f1',
      localPath: '/synthetic/library/big-8mb.png',
    });
    assert.equal(upgradedLib.url, '/omnimux-workflow/api/local-file?path=%2Fsynthetic%2Flibrary%2Fbig-8mb.png');

    // Pure-web >5MB local image without desktop localPath still throws clear size error
    await assert.rejects(
      () => production.materializeAssetFile({
        type: 'image',
        url: 'blob:synthetic-big',
        file: { size: 8 * 1024 * 1024 },
      }),
      /本地图片超过 5MB/,
    );

    // 4. 桌面端 >5MB 大图选入与快速连点多选不越限，且关闭浮层拦截过期异步上传
    const assets = [1, 2, 3].map((i) => ({
      id: `m-${i}`,
      name: `连点图${i}`,
      type: 'character',
      files: [{ id: `mf-${i}`, kind: 'image', original_name: `m${i}.png`, size: 1024 }],
    }));
    const cappedCatalog = {
      image: [
        {
          ...REAL_IMAGE_MODELS.find((m) => m.id === 'muse-image'),
          operations: REAL_IMAGE_MODELS.find((m) => m.id === 'muse-image').operations.map((op) => ({
            ...op,
            inputs: op.inputs.map((inp) => (inp.type === 'image' && inp.role === 'reference' ? { ...inp, max: 2 } : inp)),
          })),
        },
      ],
      video: [REAL_VIDEO_MODELS[0]],
      defaults: { image: 'muse-image', video: REAL_VIDEO_MODELS[0].id },
    };

    await withDomCatalog({
      initialMode: 'image',
      defaultImageModel: 'muse-image',
      catalogData: cappedCatalog,
      assets,
      hostPathFor: (f) => `/synthetic/desktop/${f.name}`,
    }, async ({ dom, openSlotPicker, uploadLocalFiles, act, submissions }) => {
      // 4a) 同帧快速点击同一卡片 2 次不应重复入槽，超上限 2 应被拦截
      await openSlotPicker(0);
      const b1 = document.querySelector('.omx-ref-picker-asset-card[aria-label="连点图1"] .omx-ref-picker-check-btn');
      const b2 = document.querySelector('.omx-ref-picker-asset-card[aria-label="连点图2"] .omx-ref-picker-check-btn');
      const b3 = document.querySelector('.omx-ref-picker-asset-card[aria-label="连点图3"] .omx-ref-picker-check-btn');
      await act(async () => {
        b1.click();
        b2.click();
        b3.click();
      });
      assert.equal(document.querySelectorAll('.omx-ref-picker-check-btn.is-checked').length, 2, '同帧连点严格受 remaining=2 限制且不重复');
      assert.equal(document.querySelector('.omx-ref-picker-confirm-btn')?.textContent, '添加 2 项');

      // 4b) 桌面 >5MB 本地 PNG 直接生成 /omnimux-workflow/api/local-file 并完整提交
      const bigDesktopFile = new dom.window.File(['x'], 'hero-8mb.png', { type: 'image/png' });
      Object.defineProperty(bigDesktopFile, 'size', { configurable: true, value: 8 * 1024 * 1024 });
      await uploadLocalFiles([bigDesktopFile]);
      assert.equal(document.querySelector('.omx-slot-card img')?.getAttribute('src'), '/omnimux-workflow/api/local-file?path=%2Fsynthetic%2Fdesktop%2Fhero-8mb.png');

      const textarea = document.querySelector('.omx-mv-prompt-textarea');
      await act(async () => {
        textarea.textContent = '生成海报';
        textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await act(async () => document.querySelector('.omx-send-cta-btn')?.click());
      assert.equal(submissions.length, 1);
      assert.equal(submissions[0].assets[0].url, '/omnimux-workflow/api/local-file?path=%2Fsynthetic%2Fdesktop%2Fhero-8mb.png');
    });

    // 5. 异步时长探测尚未返回时关闭浮层，过期回调不得写入新槽并须清理 blob URL
    await withDomCatalog({
      initialMode: 'video',
      defaultVideoModel: 'wan-3.0',
    }, async ({ dom, openSlotPicker, act }) => {
      await openSlotPicker(1);
      const createDesc = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
      const revokeDesc = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
      const createElOrig = document.createElement.bind(document);
      let triggerMetadata = null;
      const createdUrls = [];
      const revokedUrls = [];
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        value: () => {
          const u = `blob:stale-race-${createdUrls.length + 1}`;
          createdUrls.push(u);
          return u;
        },
      });
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        value: (u) => revokedUrls.push(u),
      });
      document.createElement = (tag, opts) => {
        const el = createElOrig(tag, opts);
        if (tag === 'video') {
          Object.defineProperty(el, 'duration', { configurable: true, value: 4 });
          Object.defineProperty(el, 'src', {
            configurable: true,
            set: () => {
              triggerMetadata = () => el.onloadedmetadata?.();
            },
          });
        }
        return el;
      };
      try {
        const input = document.querySelector('.omx-ref-picker-popover input[type="file"]');
        const slowVideo = new dom.window.File(['v'], 'slow.mp4', { type: 'video/mp4' });
        Object.defineProperty(input, 'files', { configurable: true, value: [slowVideo] });
        await act(async () => {
          input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        });
        assert.equal(typeof triggerMetadata, 'function');
        // 关闭选择浮层后再触发 duration loadedmetadata
        await act(async () => {
          document.querySelector('.omx-ref-picker-close-btn')?.click();
        });
        await act(async () => {
          triggerMetadata();
          await new Promise((r) => setTimeout(r, 10));
        });
        assert.equal(document.querySelectorAll('.omx-slot-card').length, 0, '过期异步上传不得写入已关闭的卡槽');
        assert.equal(revokedUrls.length, createdUrls.length, '过期上传创建的临时 blob URL 必须全数销毁');
      } finally {
        document.createElement = createElOrig;
        Object.defineProperty(URL, 'createObjectURL', createDesc);
        Object.defineProperty(URL, 'revokeObjectURL', revokeDesc);
      }
    });
  });
});
