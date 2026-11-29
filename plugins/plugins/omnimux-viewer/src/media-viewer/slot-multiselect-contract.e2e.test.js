/**
 * 素材卡槽多选导入与模型契约绑定真实浏览器 E2E 测试 (Issue #476)
 * 对应规格：specs/feat-slot-multiselect-contract.spec.md
 * 实测证据：docs/evidence/feat-slot-multiselect-contract/
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runSlotMultiselectBrowserQa } from '../../test-support/slot-multiselect-476/slot-multiselect-qa.mjs';

test('E2E: 素材卡槽多选导入、视频预览及叠卡交互对接真实模型契约 (#476)', { timeout: 120000 }, async () => {
  const report = await runSlotMultiselectBrowserQa();
  assert.equal(report.status, 'PASS_SCOPED');
  assert.equal(report.checks.musePickerCheck.multiple, true);
  assert.equal(report.checks.musePickerCheck.acceptHasHeic, true);
  assert.equal(report.checks.musePickerCheck.confirmText, '添加 4 项');
  assert.equal(report.checks.musePickerCheck.hasMidDot, false);
  assert.equal(report.checks.musePickerCheck.alignedLeft, true);
  assert.equal(report.checks.musePickerCheck.alignedRight, true);

  assert.equal(report.checks.pileCheck.isPiled, true);
  assert.equal(report.checks.pileCheck.countBadge, '4');
  assert.equal(report.checks.pileCheck.cardCount, 4);
  assert.equal(report.checks.pileCheck.hasStatusNotice, false);

  assert.equal(report.checks.expandCheck.isOpen, true);
  assert.equal(report.checks.expandCheck.rowFitsComposer, true);
  assert.equal(report.checks.afterRemoveCount, 3);
  assert.equal(report.checks.afterCdpUploadCount, 5);

  assert.equal(report.checks.videoPickerCheck.multiple, true);
  assert.equal(report.checks.videoPickerCheck.accept, 'video/mp4,.mp4,video/quicktime,.mov');
  assert.equal(report.checks.videoPickerCheck.confirmText, '添加 3 项');
  assert.equal(report.checks.videoPickerCheck.withinViewport, true);
  assert.equal(report.checks.videoPickerCheck.hasMidDot, false);
  assert.equal(report.checks.videoPickerCheck.decodedVideoCount >= 3, true);

  assert.equal(report.checks.videoPileCheck.isPiled, true);
  assert.equal(report.checks.videoPileCheck.countBadge, '3');
  assert.equal(report.checks.videoPileCheck.cardVideos, 3);
  assert.equal(report.screenshots.length, 4);
});
