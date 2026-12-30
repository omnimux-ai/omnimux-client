/**
 * 媒体素材卡片点击预览（图片 / 视频 / 音频，复用 FullscreenImagePreview）端到端回归测试 (Issue #1650)
 * 对应规格：specs/viewer-slot-card-preview.spec.md
 * 实测证据：docs/evidence/viewer-slot-card-preview-qa.json
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runSlotCardPreviewBrowserQa } from '../../test-support/slot-card-preview/slot-card-preview-qa.mjs';

function assertPureSlotPreviewShell(label, entry, expectedMediaType) {
  assert.ok(entry, `${label}: 必须打开预览浮层`);
  assert.equal(entry.source, 'composer-slot', `${label}: source 必须为 composer-slot`);
  assert.equal(entry.previewOnly, 'true', `${label}: 必须进入纯预览态`);
  assert.equal(entry.mediaType, expectedMediaType, `${label}: data-media-type 必须为 ${expectedMediaType}`);
  assert.equal(entry.zIndex, 2147482500, `${label}: 浮层 z-index 必须为 2147482500`);
  assert.equal(entry.backdropFilter, 'none', `${label}: 浮层不得使用 backdrop-filter`);
  assert.equal(entry.hasBottomDock, false, `${label}: 纯预览态必须隐藏底部标注与输入框`);
  assert.equal(entry.hasOpenInTabBtn, false, `${label}: 纯预览态必须隐藏「在图像生成面板打开」按钮`);
  assert.equal(entry.hasCanvas, false, `${label}: 纯预览态不得挂载标注画布`);
  assert.equal(entry.overflowX, false, `${label}: 不得产生横向溢出`);
  assert.equal(entry.railCount, 3, `${label}: 混排缩略图栏应包含图片、视频、音频 3 项`);
  assert.equal(entry.railHasImageThumb, true, `${label}: 缩略图栏应渲染图片缩略图`);
  assert.equal(entry.railHasVideoThumb, true, `${label}: 缩略图栏应渲染视频缩略图`);
  assert.equal(entry.railHasAudioThumb, true, `${label}: 缩略图栏应渲染音频图标缩略图`);
}

test('E2E: 真实 Chromium 下图片/视频/音频卡槽点击预览、混排切换、叠卡展开、嵌套保护与移除隔离 (#1650)', { timeout: 120000 }, async () => {
  const report = await runSlotCardPreviewBrowserQa();
  const s = report.scenarios;

  // 1. 图片预览（深色）
  assertPureSlotPreviewShell('imageDark', s.imageDark, 'image');
  assert.equal(s.imageDark.hasZoomBtn, true, 'imageDark: 图片纯预览应保留缩放菜单');
  assert.equal(s.imageDark.image?.complete, true, 'imageDark: 图片必须加载完成');
  assert.ok((s.imageDark.image?.naturalWidth || 0) > 0, 'imageDark: 图片固有宽度必须大于 0');
  assert.ok((s.imageDark.image?.rectWidth || 0) > 100, 'imageDark: 图片渲染宽度不得塌缩');
  assert.ok((s.imageDark.image?.rectHeight || 0) > 100, 'imageDark: 图片渲染高度不得塌缩');

  // 2. 视频预览（深色）
  assertPureSlotPreviewShell('videoDark', s.videoDark, 'video');
  assert.equal(s.videoDark.hasZoomBtn, false, 'videoDark: 视频纯预览应隐藏缩放菜单');
  assert.equal(s.videoDark.video?.controls, true, 'videoDark: 视频纯预览必须展示原生 controls');
  assert.ok((s.videoDark.video?.readyState || 0) >= 2, 'videoDark: 视频帧必须加载就绪');
  assert.ok((s.videoDark.video?.videoWidth || 0) > 0, 'videoDark: 视频分辨率宽度必须大于 0');

  // 3. 音频预览（深色 & 浅色）
  for (const [label, entry] of [['audioDark', s.audioDark], ['audioLight', s.audioLight]]) {
    assertPureSlotPreviewShell(label, entry, 'audio');
    assert.equal(entry.hasZoomBtn, false, `${label}: 音频预览应隐藏缩放菜单`);
    assert.equal(entry.audio?.controls, true, `${label}: 音频预览必须展示原生 controls`);
    assert.ok((entry.audio?.readyState || 0) >= 1, `${label}: 音频元数据必须加载就绪`);
    assert.ok((entry.audio?.duration || 0) > 0, `${label}: 音频时长必须大于 0`);
    assert.equal(entry.audio?.metaText, '00:02', `${label}: 音频时长展示应格式化为 00:02`);
    assert.equal(entry.audio?.iconBorderRadius, '50%', `${label}: 音频图标容器必须为 50% 正圆`);
    if (entry.audio?.supportsCornerShape) {
      assert.ok(
        entry.audio.iconCornerShape === 'round' || entry.audio.iconCornerShape === 'superellipse(1)',
        `${label}: 宿主启用 superellipse 时音频图标必须保持正圆，实际 ${entry.audio.iconCornerShape}`,
      );
    }
  }

  // 4. 窄屏 390px 预览
  assertPureSlotPreviewShell('narrowImage', s.narrowImage, 'image');
  assert.ok((s.narrowImage.image?.rectWidth || 0) > 200, 'narrowImage: 窄屏图片渲染宽度应完整可见');

  // 5. 关闭恢复焦点
  assert.equal(s.focusRestoredToCard, true, 'Escape 关闭预览后应恢复原卡槽焦点');

  // 6. 满 3 张叠卡收起态首次点击只展开不预览
  assert.equal(s.piledCollapsedClick.expanded, true, '叠卡收起态首次点击应展开叠卡');
  assert.equal(s.piledCollapsedClick.overlayOpen, false, '叠卡收起态首次点击不得直接打开隐藏卡片预览');

  // 7. 嵌套 fullscreen-preview 安全隔离
  assert.equal(s.nestedState.overlayCount, 2, '嵌套预览打开时应存在内外两层浮层');
  assert.ok(s.nestedState.innerZIndex > s.nestedState.outerZIndex, '内层预览层级必须高于外层');
  assert.equal(s.nestedState.innerSource, 'composer-slot', '内层预览 source 必须为 composer-slot');
  assert.equal(s.nestedState.innerPreviewOnly, 'true', '内层预览必须为纯预览态');
  assert.equal(s.nestedState.outerTitle, '外层编辑原图.png', '打开内层预览不得覆盖外层标题');
  assert.equal(s.afterNestedEscape.overlayCount, 1, '按一次 Escape 应只关闭内层预览');
  assert.equal(s.afterNestedEscape.nestedOpen, false, 'Escape 后内层预览必须关闭');
  assert.equal(s.afterNestedEscape.outerOpen, true, 'Escape 后外层预览必须保持打开');
  assert.equal(s.afterNestedEscape.outerTitle, '外层编辑原图.png', 'Escape 后外层原图必须保留');
  assert.equal(s.afterNestedEscape.outerDraft, '保留我的修改草稿', 'Escape 后外层草稿必须保留');

  // 8. 移除按钮点击与键盘回车隔离
  assert.equal(s.removeIsolation.beforeRemoveCount, 3, '初始应有 3 张素材卡');
  assert.equal(s.removeIsolation.afterRemoveClick.count, 2, '点击移除按钮应删除对应卡片');
  assert.equal(s.removeIsolation.afterRemoveClick.overlayOpen, false, '点击移除按钮不得打开预览');
  assert.equal(s.removeIsolation.afterRemoveEnter.count, 1, '键盘聚焦移除按钮按回车应删除对应卡片');
  assert.equal(s.removeIsolation.afterRemoveEnter.overlayOpen, false, '键盘聚焦移除按钮按回车不得打开预览');
});
