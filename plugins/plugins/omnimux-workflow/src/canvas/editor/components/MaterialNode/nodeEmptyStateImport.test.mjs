import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import zh from '../../../i18n/dict.zh.ts';
import en from '../../../i18n/dict.en.ts';

it('保留导入素材的双语操作文案', () => {
  assert.equal(zh['canvas.node.import.hint'], '点击或拖拽上传素材');
  assert.equal(en['canvas.node.import.hint'], 'Click or drop to import');
  assert.equal(zh['canvas.node.import.actionBtn'], '选择文件');
  assert.equal(en['canvas.node.import.actionBtn'], 'Select file');
});

describe('NodeEmptyState.tsx 交互解绑与独立按钮热区契约', () => {
  const src = readFileSync(new URL('./NodeEmptyState.tsx', import.meta.url), 'utf8');

  it('根容器彻底移除 nodrag，解除卡片主体拖拽阻断', () => {
    assert.match(src, /className="wf-node-empty wf-node-empty--import-kind"/);
    assert.equal(
      /className="wf-node-empty wf-node-empty--import-kind[^"]*nodrag/.test(src),
      false,
      '根容器不得携带 nodrag',
    );
  });

  it('根容器移除直接绑定的 onClick / onKeyDown / role / tabIndex，允许冒泡选择与位移', () => {
    // 匹配 import 分支
    const importBranchMatch = src.match(/if \(nodeKind === 'import'\) \{([\s\S]*?)\n\s*return null;|\n\s*if \(materialType === 'text'\)/);
    assert.ok(importBranchMatch, '需提取 nodeKind === import 分支');
    const importCode = importBranchMatch[0];

    // 检查根容器 div 上没有这些属性
    const rootDivMatch = importCode.match(/<div\s+className="wf-node-empty wf-node-empty--import-kind"([^>]*)>/);
    assert.ok(rootDivMatch, '必须包含根容器 div');
    const rootAttrs = rootDivMatch[1];
    assert.equal(/onClick=/.test(rootAttrs), false, '根容器不得挂载 onClick');
    assert.equal(/onKeyDown=/.test(rootAttrs), false, '根容器不得挂载 onKeyDown');
    assert.equal(/role=/.test(rootAttrs), false, '根容器不得挂载 role');
    assert.equal(/tabIndex=/.test(rootAttrs), false, '根容器不得挂载 tabIndex');
  });

  it('卡片内部包含独立操作按钮，携带 nodrag 与 stopPropagation 冒泡拦截', () => {
    assert.match(src, /<button[^>]*className="wf-node-empty__pill-btn nodrag"/);
    assert.match(src, /e\.stopPropagation\(\)/);
    assert.match(src, /onImport\?\.?\(\)/);
  });

  it('严格遵循产品经理锁定字典文案，零多余装饰与 Emoji', () => {
    assert.match(src, /canvas\.node\.import\.hint/);
    assert.match(src, /canvas\.node\.import\.actionBtn/);
    assert.equal(/[✨🔥💎🚀]/.test(src), false, '严禁未授权 Emoji 装饰');
  });
});
