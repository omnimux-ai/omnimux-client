/**
 * 统一工具栏派生任务卡片端到端契约测试（Issue #1248）。
 *
 * 覆盖：
 * 1. MaterialNode 全部 7 个工具栏派生按钮均为纯触发器（无 disabled、无运行中文案/tooltip、无本地运行锁）。
 * 2. MediaCardBody 对 audio_extract 失败卡片保留重试按钮，对普通音频节点维持隐藏。
 * 3. TableNode 挂载统一失联自愈并向 GenerationStateContainer 透传实时进度文案。
 * 4. nodeMediaOperations 语音识别与派生表格均走新建占位 + 活跃登记 + 工作区切换守卫 + 不弹冗余成功 toast。
 * 5. MaterialNode 文本节点为 STT_NODE_ORIGIN 失败卡片接入就地重试 retrySpeechToTextNode，为提取视频失败卡片接入 handleRetryVideoExtraction。
 * 6. 中英字典提供全部 5 类新增 running 与 interrupted 文案键。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DERIVED_TASK_ORIGINS } from '../src/canvas/editor/utils/derivedTaskActivity.ts';
import { getVideoToolDef } from '../src/shared/videoTools/registry.ts';
import zhDict from '../src/canvas/i18n/dict.zh.ts';
import enDict from '../src/canvas/i18n/dict.en.ts';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');
const read = (rel) => readFileSync(join(pluginRoot, rel), 'utf8');

const materialNodeSrc = read('src/canvas/editor/components/MaterialNode/index.tsx');
const audioToolsHookSrc = read('src/canvas/editor/components/AudioTools/useAudioNodeTools.tsx');
const videoToolsHookSrc = read('src/canvas/editor/hooks/useVideoNodeTools.tsx');
const operationsSrc = read('src/canvas/editor/components/MaterialNode/nodeMediaOperations.ts');
const mediaCardBodySrc = read('src/canvas/editor/components/MaterialNode/CardBody/MediaCardBody.tsx');
const tableNodeSrc = read('src/canvas/components/table-node/TableNode.tsx');

test('E2E: 全部 7 个工具栏胶囊按钮均为纯触发器，无禁用态和运行中状态文案', () => {
  const inlineKeys = [
    { key: 'extract-video', src: materialNodeSrc },
    { key: 'audio-transcribe', src: audioToolsHookSrc },
  ];
  const videoRegistryKeys = [
    'deconstruct-video',
    'storyboard-video',
    'extract-audio',
    'depth-video',
    'capture-frame',
  ];

  for (const { key, src } of inlineKeys) {
    const marker = `key: '${key}',`;
    const idx = src.indexOf(marker);
    assert.ok(idx >= 0, `缺少工具栏胶囊定义: ${key}`);
    const block = src.slice(idx, idx + 420);
    const endIdx = block.indexOf('},');
    const entry = endIdx > 0 ? block.slice(0, endIdx) : block;
    assert.doesNotMatch(entry, /\bdisabled\s*:/, `胶囊 ${key} 不得因任务运行禁用`);
    assert.doesNotMatch(entry, /isExtracting|isConverting|extractingMedia|running/i, `胶囊 ${key} 不得展示运行态文案`);
  }

  for (const key of videoRegistryKeys) {
    assert.ok(getVideoToolDef(key), `VIDEO_TOOL_REGISTRY 缺少视频工具定义: ${key}`);
  }
  assert.match(materialNodeSrc, /useVideoNodeTools\(/, 'MaterialNode 必须通过 useVideoNodeTools 构建视频工具栏');
  assert.doesNotMatch(videoToolsHookSrc, /\bdisabled\s*:/, '视频工具栏胶囊不得因任务运行禁用');
  assert.doesNotMatch(videoToolsHookSrc, /isExtracting|isConverting|extractingMedia|running/i, '视频工具栏胶囊不得展示运行态文案');

  assert.doesNotMatch(materialNodeSrc, /const \[isExtractingAudio,\s*setIsExtractingAudio\]/);
  assert.doesNotMatch(materialNodeSrc, /const \[isExtractingMedia,\s*setIsExtractingMedia\]/);
  assert.doesNotMatch(materialNodeSrc, /const \[isConvertingDepth,\s*setIsConvertingDepth\]/);
  assert.doesNotMatch(materialNodeSrc, /extractingMediaRef/);
});

test('E2E: MediaCardBody 仅对普通音频隐藏重试按钮，audio_extract 失败卡必须显示重试', () => {
  assert.match(mediaCardBodySrc, /materialType === 'audio'/);
  assert.match(mediaCardBodySrc, /nodeData\.origin !== AUDIO_EXTRACT_ORIGIN/);
  assert.match(mediaCardBodySrc, /nodeData\.audioExtractActive !== true/);
  assert.match(mediaCardBodySrc, /:\s*onRetry/);
});

test('E2E: TableNode 挂载统一失联自愈并透传实时进度字段', () => {
  assert.match(tableNodeSrc, /shouldSelfHealDerivedTaskNode/);
  assert.match(tableNodeSrc, /readNodeExecutionProgress/);
  assert.match(tableNodeSrc, /deconstructVideo\.toast\.interrupted/);
  assert.match(tableNodeSrc, /storyboardVideo\.toast\.interrupted/);
  assert.match(tableNodeSrc, /progress=\{liveProgress\.progress\}/);
  assert.match(tableNodeSrc, /progressMessage=\{liveProgress\.progressMessage\}/);
});

test('E2E: MaterialNode 统一挂载 7 类来源中的 5 类 MaterialNode 失联自愈及失败重试分发', () => {
  const selfHealIdx = materialNodeSrc.indexOf('shouldSelfHealDerivedTaskNode(');
  assert.ok(selfHealIdx >= 0, 'MaterialNode 必须使用 shouldSelfHealDerivedTaskNode');
  const selfHealBlock = materialNodeSrc.slice(selfHealIdx, selfHealIdx + 900);
  const materialOrigins = [
    'VIDEO_EXTRACTION_ORIGIN',
    'STT_NODE_ORIGIN',
    'AUDIO_EXTRACT_ORIGIN',
    'VIDEO_DEPTH_ORIGIN',
    'VIDEO_FRAME_CAPTURE_ORIGIN',
  ];
  for (const originConst of materialOrigins) {
    assert.match(selfHealBlock, new RegExp(`\\b${originConst}\\b`), `MaterialNode 自愈分支缺少来源常量 ${originConst}`);
  }
  assert.match(materialNodeSrc, /handleRetryVideoExtraction/);
  assert.match(materialNodeSrc, /VIDEO_EXTRACTION_ORIGIN/);
  assert.match(materialNodeSrc, /retrySpeechToTextNode/);
  assert.match(materialNodeSrc, /STT_NODE_ORIGIN/);
});

test('E2E: 语音识别与派生表格操作具备活跃登记、工作区切换守卫且不弹成功 Toast', () => {
  const sttStart = operationsSrc.indexOf('export async function executeSpeechToText');
  const sttEnd = operationsSrc.indexOf('export function retrySpeechToTextNode');
  assert.ok(sttStart >= 0 && sttEnd > sttStart);
  const sttBlock = operationsSrc.slice(sttStart, sttEnd);
  assert.match(sttBlock, /planSpeechToTextProvisioning\(/);
  assert.match(sttBlock, /planSpeechToTextSettlement\(/);
  assert.match(sttBlock, /registerDerivedTask\(STT_NODE_ORIGIN,\s*targetNodeId\)/);
  assert.match(sttBlock, /releaseDerivedTask\(STT_NODE_ORIGIN,\s*targetNodeId\)/);
  assert.match(sttBlock, /isWorkspaceStillActive\(/);
  assert.doesNotMatch(sttBlock, /toast\.success\(/);

  const deriveStart = operationsSrc.indexOf('export async function deriveVideoTable');
  const deriveEnd = operationsSrc.indexOf('export function retryDerivedTableNode');
  assert.ok(deriveStart >= 0 && deriveEnd > deriveStart);
  const deriveBlock = operationsSrc.slice(deriveStart, deriveEnd);
  assert.match(deriveBlock, /registerDerivedTask\(config\.origin,\s*targetNodeId\)/);
  assert.match(deriveBlock, /releaseDerivedTask\(config\.origin,\s*targetNodeId\)/);
  assert.match(deriveBlock, /isWorkspaceStillActive\(/);
  assert.doesNotMatch(deriveBlock, /toast\.success\(/);
});

test('E2E: 中英双语字典包含全部新增 running 与 interrupted 文案键', () => {
  const requiredKeys = [
    'extractAudio.running',
    'extractAudio.toast.interrupted',
    'deconstructVideo.running',
    'deconstructVideo.toast.interrupted',
    'storyboardVideo.running',
    'storyboardVideo.toast.interrupted',
    'stt.running',
    'stt.toast.interrupted',
    'extractVideo.running',
    'extractVideo.toast.interrupted',
  ];
  for (const key of requiredKeys) {
    assert.ok(key in zhDict, `zh dict missing ${key}`);
    assert.ok(key in enDict, `en dict missing ${key}`);
  }
});

test('E2E: MaterialNode / TableNode 卸载清理工作区 ref，全部异步结算均经 fail-closed 目标有效性守卫', () => {
  assert.match(materialNodeSrc, /resolvedWorkspaceIdRef\.current = null;/);
  assert.match(materialNodeSrc, /isDerivedTargetStillActive\(/);
  assert.match(materialNodeSrc, /settled\.status === 'allowed' && settlement\.targetNodeId !== targetNodeId/);
  assert.match(materialNodeSrc, /settled\.status === 'allowed' && settlement\.targetNodeId !== id/);
  assert.doesNotMatch(materialNodeSrc, /if \(resolvedWorkspaceIdRef\.current !== workspaceId\) return;/);
  assert.match(tableNodeSrc, /workspaceIdRef\.current = null;/);
  assert.match(tableNodeSrc, /retryDerivedTableNode\(id, t, workspaceId, \(\) => workspaceIdRef\.current\)/);
  assert.match(operationsSrc, /isDerivedTargetStillActive\(/);
});
