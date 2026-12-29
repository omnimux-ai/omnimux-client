import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import zh from '../../../i18n/dict.zh.ts';
import en from '../../../i18n/dict.en.ts';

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

test('MaterialNode 文本节点社媒链接检测与工具栏可见性契约', () => {
  assert.match(nodeSrc, /canExtractVideoFromTextNode/);
  assert.match(nodeSrc, /extractSocialVideoUrl/);
  assert.match(nodeSrc, /allowEmpty:\s*isEmptyImageNode\s*\|\|\s*canExtractVideo/);
});

test('MaterialNode 提取素材胶囊契约：按钮纯触发、不切换进行中文字且不禁用', () => {
  const extractAction = sliceActionBlock(nodeSrc, 'extract-video');
  assert.match(extractAction, /section:\s*'primary'/);
  assert.match(extractAction, /icon:\s*Layers/);
  assert.match(extractAction, /label:\s*t\('pill\.extractVideo'\)/);
  assert.doesNotMatch(extractAction, /extractingMedia/);
  assert.doesNotMatch(extractAction, /disabled:/);
  assert.match(extractAction, /title:\s*t\('pill\.extractVideo'\)/);
  assert.match(extractAction, /handleExtractVideo/);
  assert.equal(zh['pill.extractVideo'], '提取素材');
  assert.equal(en['pill.extractVideo'], 'Extract Media');
  assert.equal(zh['extractVideo.running'], '正在提取素材…');
  assert.equal(en['extractVideo.running'], 'Extracting media…');
});

test('MaterialNode 提取素材先建下游占位卡并隔离执行，源文本节点零污染', () => {
  const start = nodeSrc.indexOf('const handleExtractVideo = useCallback');
  const end = nodeSrc.indexOf('const handleDeconstructVideo = useCallback', start);
  assert.ok(start >= 0 && end > start, 'handleExtractVideo block present');
  const fnSrc = nodeSrc.slice(start, end);
  assert.match(fnSrc, /planVideoExtractionProvisioning\(\{/);
  assert.match(fnSrc, /planVideoExtractionSettlement\(\{/);
  assert.match(fnSrc, /registerDerivedTask\(VIDEO_EXTRACTION_ORIGIN,\s*targetNodeId\)/);
  assert.match(fnSrc, /releaseDerivedTask\(VIDEO_EXTRACTION_ORIGIN,\s*targetNodeId\)/);
  assert.doesNotMatch(fnSrc, /updateNodeData\(/);
  assert.match(fnSrc, /!isTargetActive\(workspaceId,\s*targetNodeId\)/);
  assert.match(fnSrc, /images:\s*extracted\.images/);
  assert.match(fnSrc, /audio:\s*extracted\.audio/);
});

test('MaterialNode 提取素材卡片内就地重试入口契约', () => {
  assert.match(nodeSrc, /const handleRetryVideoExtraction = useCallback/);
  assert.match(nodeSrc, /existingNodeId:\s*id/);
  assert.match(nodeSrc, /nodeData\.origin === VIDEO_EXTRACTION_ORIGIN/);
  assert.match(nodeSrc, /void handleRetryVideoExtraction\(\)/);
});

test('MaterialNode 空态快捷编辑与直接粘贴 URL 契约', () => {
  assert.match(nodeSrc, /onStartEdit=\{\(\)\s*=>\s*setTextEditing\(true\)\}/);
  assert.match(nodeSrc, /onPaste=\{/);
  assert.match(nodeSrc, /e\.clipboardData\?\.getData\('text'\)/);
});
