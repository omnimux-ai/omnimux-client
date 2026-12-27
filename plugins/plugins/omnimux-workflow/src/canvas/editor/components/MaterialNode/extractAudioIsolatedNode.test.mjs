import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const nodeSrc = readFileSync(join(here, 'index.tsx'), 'utf8');

function sliceActionBlock(src, key) {
  const needle = `key: '${key}'`;
  const keyIdx = src.indexOf(needle);
  assert.ok(keyIdx >= 0, `missing action ${key}`);
  const start = src.lastIndexOf('{', keyIdx);
  assert.ok(start >= 0, `missing object start for ${key}`);
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed action ${key}`);
}

test('MaterialNode 提取音频先建节点契约：调用 planAudioExtractProvisioning 且源视频节点绝不写 running/error', () => {
  assert.match(nodeSrc, /planAudioExtractProvisioning/);
  assert.match(nodeSrc, /planAudioExtractSettlement/);

  const handleExtractAudioIdx = nodeSrc.indexOf('const handleExtractAudio = useCallback');
  assert.ok(handleExtractAudioIdx > 0);
  const handleExtractAudioEnd = nodeSrc.indexOf('const handleDepthVideo = useCallback', handleExtractAudioIdx);
  assert.ok(handleExtractAudioEnd > handleExtractAudioIdx);
  const handleExtractAudioCode = nodeSrc.slice(handleExtractAudioIdx, handleExtractAudioEnd);

  assert.match(handleExtractAudioCode, /planAudioExtractProvisioning\(\{/);
  assert.match(handleExtractAudioCode, /registerDerivedTask\(AUDIO_EXTRACT_ORIGIN,\s*targetNodeId\)/);
  assert.match(handleExtractAudioCode, /releaseDerivedTask\(AUDIO_EXTRACT_ORIGIN,\s*targetNodeId\)/);
  assert.match(handleExtractAudioCode, /applyCanvasInputMutation\(/);
  assert.doesNotMatch(handleExtractAudioCode, /updateNodeData\(\{\s*executionStatus/);
  assert.match(handleExtractAudioCode, /planAudioExtractSettlement\(\{/);
});

test('MaterialNode 工具栏提取音频按钮纯触发契约：不禁用、不切换进行中提示', () => {
  const extractAudioAction = sliceActionBlock(nodeSrc, 'extract-audio');
  assert.match(extractAudioAction, /section:\s*'primary'/);
  assert.match(extractAudioAction, /icon:\s*Music/);
  assert.match(extractAudioAction, /label:\s*t\('pill\.extractAudio'\)/);
  assert.match(extractAudioAction, /title:\s*t\('pill\.extractAudio'\)/);
  assert.doesNotMatch(extractAudioAction, /disabled:/);
  assert.doesNotMatch(extractAudioAction, /isExtractingAudio/);
});

test('MaterialNode 音频节点独立重试闭环契约：在音频节点内部触发 handleRetryAudioExtract', () => {
  assert.match(nodeSrc, /materialType === 'audio' && \(nodeData\.origin === AUDIO_EXTRACT_ORIGIN \|\| nodeData\.audioExtractActive === true\)/);
  assert.match(nodeSrc, /handleRetryAudioExtract\(\)/);

  const retryIdx = nodeSrc.indexOf('const handleRetryAudioExtract = useCallback');
  assert.ok(retryIdx > 0);
  const retryEnd = nodeSrc.indexOf('const handleExtractAudio = useCallback', retryIdx);
  assert.ok(retryEnd > retryIdx);
  const retryCode = nodeSrc.slice(retryIdx, retryEnd);

  assert.match(retryCode, /extractAudioFromVideo/);
  assert.match(retryCode, /sourceVideoPath/);
  assert.match(retryCode, /isDerivedTaskActive\(AUDIO_EXTRACT_ORIGIN,\s*id\)/);
});
