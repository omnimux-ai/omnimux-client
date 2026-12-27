import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const previewPath = join(here, '../../src/canvas/editor/components/MaterialNode/AudioPreview.tsx');
const cardBodyPath = join(here, '../../src/canvas/editor/components/MaterialNode/CardBody/MediaCardBody.tsx');

const previewSrc = readFileSync(previewPath, 'utf8');
const cardBodySrc = readFileSync(cardBodyPath, 'utf8');

test('E2E: 彻底移除音频节点重试旋转图标契约 (Issue #3087)', () => {
  // 1. AudioPreview 组件中波形重试按钮完全移除，DOM 中不再包含 wf-audio__retry
  assert.equal(
    previewSrc.includes('wf-audio__retry'),
    false,
    'AudioPreview 组件源码中不得包含 wf-audio__retry 按钮',
  );

  // 2. MediaCardBody 中普通生成音频节点仍不传 onRetry（由右侧模型面板重新提交），
  // 仅由视频工具栏派生的提取音频卡（origin === AUDIO_EXTRACT_ORIGIN 或 audioExtractActive === true）保留重试入口
  assert.match(
    cardBodySrc,
    /materialType === 'audio'\s*&& nodeData\.origin !== AUDIO_EXTRACT_ORIGIN\s*&& nodeData\.audioExtractActive !== true\s*\?\s*undefined\s*:\s*onRetry/,
    '普通音频节点生成失败态不传递 onRetry，提取音频派生卡保留卡片内重试入口',
  );

  // 3. 核心播放/暂停按钮、保存按钮及替换按钮依然保留
  assert.ok(
    previewSrc.includes("title={t(playing ? 'audio.pause' : 'audio.play')}"),
    '核心播放/暂停按钮保留 title 悬停提示',
  );
  assert.ok(
    previewSrc.includes("title={t('audio.save')}"),
    '保存按钮保留 title 悬停提示',
  );
  assert.ok(
    previewSrc.includes("title={t('node.replace')}"),
    '素材替换按钮保留 title 悬停提示',
  );
});
