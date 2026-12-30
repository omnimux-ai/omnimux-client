/**
 * 媒体素材卡槽移除按钮外角锚定、正圆曲率与对比度端到端回归测试 (Issue #1626)
 * 对应规格：specs/viewer-slot-remove-anchor.spec.md
 * 实测证据：docs/evidence/viewer-slot-remove-anchor-qa.json
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runSlotRemoveBrowserQa } from '../../test-support/slot-remove-1626/slot-remove-qa.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function extractRule(source, selector) {
  const start = source.indexOf(selector);
  assert.notEqual(start, -1, `样式中必须存在选择器 ${selector}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    const ch = source.charAt(i);
    if (ch === '{') depth += 1;
    if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`选择器 ${selector} 规则块未闭合`);
}

function assertCircularCornerAnchor(label, entry) {
  assert.equal(entry.cardStyle.overflow, 'visible', `${label}: .omx-slot-card 必须使用 overflow: visible`);
  assert.equal(entry.cardStyle.zIndex, 20, `${label}: 悬停卡片必须提层到 z-index: 20`);
  assert.ok(Boolean(entry.mediaStyle), `${label}: 必须包含 .omx-slot-card-media 内层裁剪容器`);
  assert.equal(entry.mediaStyle.overflow, 'hidden', `${label}: 内层媒体容器必须裁剪 overflow: hidden`);
  assert.equal(entry.mediaStyle.borderRadius, '7px', `${label}: 内层媒体容器圆角应为 7px`);

  assert.ok(Math.abs(entry.btnRect.width - 16) <= 0.5, `${label}: 移除按钮宽度应为 16px，实际 ${entry.btnRect.width}`);
  assert.ok(Math.abs(entry.btnRect.height - 16) <= 0.5, `${label}: 移除按钮高度应为 16px，实际 ${entry.btnRect.height}`);
  assert.equal(entry.btnStyle.borderRadius, '50%', `${label}: 移除按钮必须使用 50% 圆角`);
  if (entry.btnStyle.supportsCornerShape) {
    assert.ok(
      entry.btnStyle.cornerShape === 'round' || entry.btnStyle.cornerShape === 'superellipse(1)',
      `${label}: 宿主启用 superellipse 时移除按钮必须为正圆，实际 ${entry.btnStyle.cornerShape}`,
    );
  }
  assert.equal(entry.btnStyle.backdropFilter, 'none', `${label}: 移除按钮不得使用 backdrop-filter`);
  assert.equal(entry.btnStyle.opacity, '1', `${label}: 悬停卡片时移除按钮应可见`);
  assert.equal(entry.btnStyle.pointerEvents, 'auto', `${label}: 悬停卡片时移除按钮应可点击`);
  assert.equal(entry.checks.straddlesTopRight, true, `${label}: 移除按钮必须跨出卡片右上外角`);
  assert.ok(
    entry.checks.horizontalOverlapPx <= 12,
    `${label}: 移除按钮横向侵入卡片宽度不得超过 12px，实际 ${entry.checks.horizontalOverlapPx}`,
  );
  assert.equal(entry.checks.notClippedByRow, true, `${label}: 移除按钮不得被 .omx-slot-row 裁切`);
  assert.equal(entry.checks.noOverlapNextCard, true, `${label}: 移除按钮不得与相邻卡片重叠`);
  assert.notEqual(entry.btnStyle.color, entry.btnStyle.backgroundColor, `${label}: 图标色与按钮底色必须区分`);
}

test('CSS 契约: 移除按钮使用外角正圆、语义 Token 且无重复边框或裸色 (#1626)', async () => {
  const stylesSource = await readFile(resolve(here, 'styles.js'), 'utf8');
  const cardRule = extractRule(stylesSource, '.omx-slot-card {');
  assert.ok(cardRule.includes('overflow: visible'), '.omx-slot-card 必须改为 overflow: visible');

  const mediaRule = extractRule(stylesSource, '.omx-slot-card-media {');
  assert.ok(mediaRule.includes('overflow: hidden'), '.omx-slot-card-media 必须裁剪媒体溢出');
  assert.ok(mediaRule.includes('border-radius: 7px'), '.omx-slot-card-media 必须保留 7px 圆角');

  const removeRule = extractRule(stylesSource, '.omx-slot-remove {');
  assert.ok(removeRule.includes('top: -6px'), '移除按钮必须锚定 top: -6px');
  assert.ok(removeRule.includes('right: -6px'), '移除按钮必须锚定 right: -6px');
  assert.ok(removeRule.includes('width: 16px') && removeRule.includes('height: 16px'), '移除按钮尺寸必须为 16px');
  assert.ok(removeRule.includes('border-radius: 50%'), '移除按钮必须使用 border-radius: 50%');
  assert.ok(removeRule.includes('corner-shape: round'), '移除按钮必须显式声明 corner-shape: round');
  assert.ok(removeRule.includes('--dsw-alias-button-contrast-fill'), '移除按钮底色必须消费对比填充 Token');
  assert.ok(removeRule.includes('--dsw-alias-label-primary-inverted'), '移除按钮图标必须消费反色 Token');
  assert.ok(!removeRule.includes('backdrop-filter'), '移除按钮不得包含 backdrop-filter');
  assert.equal((removeRule.match(/(?:^|[;\s])border\s*:/g) || []).length, 1, '移除按钮不得包含重复 border 声明');

  const hoverRule = extractRule(stylesSource, '.omx-slot-group .omx-slot-card .omx-slot-remove:hover {');
  assert.ok(!hoverRule.includes('#ef4444'), '悬停危险态不得保留裸色 #ef4444');
  assert.ok(hoverRule.includes('--dsw-alias-state-error-primary'), '悬停危险态必须使用错误语义 Token');
  assert.ok(hoverRule.includes('--dsw-alias-label-on-color'), '悬停危险态文字必须使用 on-color Token');

  const slotRowRule = extractRule(stylesSource, '.omx-mv-prompt-row .omx-slot-row {');
  assert.ok(slotRowRule.includes('padding: 8px 8px 8px 6px'), '卡槽条必须预留上右 8px 外角防裁切内边距');
  assert.ok(slotRowRule.includes('margin: -8px -2px -8px -6px'), '卡槽条必须配平负外边距保持原位且不推挤输入框');

  assert.ok(stylesSource.includes('.omx-slot-remove:focus-visible'), '必须定义焦点环样式');
  assert.ok(stylesSource.includes('@media (hover: none), (pointer: coarse)'), '必须支持触屏展开态可见');
});

test('E2E: 真实 Chromium 下深浅双主题、叠卡、角标卡与窄屏几何与交互回归 (#1626)', { timeout: 120000 }, async () => {
  const report = await runSlotRemoveBrowserQa();

  assertCircularCornerAnchor('darkStrip', report.scenarios.darkStrip);
  assert.equal(report.scenarios.darkStrip.btnStyle.backgroundColor, 'rgb(249, 250, 251)');
  assert.equal(report.scenarios.darkStrip.btnStyle.color, 'rgb(53, 54, 56)');
  assert.ok(report.scenarios.darkStrip.cardStyle.zIndex > report.scenarios.darkStrip.addZIndex);

  assert.equal(report.scenarios.darkRemoveHover.backgroundColor, 'rgb(242, 90, 90)');
  assert.equal(report.scenarios.darkRemoveHover.color, 'rgb(255, 255, 255)');
  assert.equal(report.scenarios.darkRemoveHover.transform, 'matrix(1.06, 0, 0, 1.06, 0, 0)');
  assert.equal(report.scenarios.reducedMotionHoverTransform, 'matrix(1, 0, 0, 1, 0, 0)');

  assertCircularCornerAnchor('darkBadgeHover', report.scenarios.darkBadgeHover);
  assertCircularCornerAnchor('darkPiled', report.scenarios.darkPiled);
  assert.equal(report.scenarios.stripAfterClick.count, 1, '真实点击移除按钮必须只剩 1 张卡片');
  assert.equal(report.scenarios.stripAfterClick.remainingMatchesCard1, true, '真实点击首卡移除按钮必须删掉首卡并保留第二张卡片');
  assert.ok(report.scenarios.stripAfterClick.firstSrcDigestLen > 0, '保留卡片图片 src 必须非空');

  assertCircularCornerAnchor('lightStrip', report.scenarios.lightStrip);
  assert.equal(report.scenarios.lightStrip.btnStyle.backgroundColor, 'rgb(97, 102, 107)');
  assert.equal(report.scenarios.lightStrip.btnStyle.color, 'rgb(255, 255, 255)');
  assert.equal(report.scenarios.lightRemoveHover.backgroundColor, 'rgb(236, 19, 19)');
  assert.equal(report.scenarios.lightRemoveHover.color, 'rgb(255, 255, 255)');
  assert.equal(report.scenarios.lightRemoveHover.transform, 'matrix(1.06, 0, 0, 1.06, 0, 0)');

  assertCircularCornerAnchor('narrowMax1', report.scenarios.narrowMax1);
});
