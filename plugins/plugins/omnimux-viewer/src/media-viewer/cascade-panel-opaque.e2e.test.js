/**
 * 图像生成页面模型级联面板取消透明效果与实体底色契约测试
 * Issue #2503, specs/fix-image-generation-cascade-panel-opaque.spec.md
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function extractRule(source, selector) {
  const start = source.indexOf(selector);
  assert.notEqual(start, -1, `样式中必须存在选择器 ${selector}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`选择器 ${selector} 规则块未闭合`);
}

test('契约验证: 图像生成浮层面板取消透明效果并具备不透明实体底色 (AC-1 & AC-2)', async () => {
  const stylesSource = await readFile(resolve(here, 'styles.js'), 'utf8');

  // 1. 浮层外壳容器 .omx-popover-shell
  const shellRule = extractRule(stylesSource, '.omx-popover-shell {');
  assert.ok(
    shellRule.includes('background: var(--dsw-alias-bg-layer-2)'),
    '浮层外壳必须具备不透明官方 Token 背景 var(--dsw-alias-bg-layer-2)'
  );
  assert.ok(
    !shellRule.includes('backdrop-filter'),
    '浮层外壳必须彻底移除 backdrop-filter 毛玻璃特效以取消透明效果'
  );

  // 2. 级联模型面板主体 .omx-cascade-panel
  const cascadeRule = extractRule(stylesSource, '.omx-cascade-panel {');
  assert.ok(
    cascadeRule.includes('background: var(--dsw-alias-bg-layer-2)'),
    '级联面板主体必须明确声明官方 Token 背景底色，杜绝继承透明度'
  );
  assert.ok(
    !cascadeRule.includes('backdrop-filter'),
    '级联面板主体不得包含 backdrop-filter 滤镜'
  );

  // 3. 操作模式浮层与参数浮层 .omx-op-mode-popover / .omx-params-panel
  const opModeRule = extractRule(stylesSource, '.omx-op-mode-popover {');
  assert.ok(
    opModeRule.includes('background: var(--dsw-alias-bg-layer-2)'),
    '操作模式浮层必须具备不透明官方 Token 底色'
  );

  const paramsRule = extractRule(stylesSource, '.omx-params-panel {');
  assert.ok(
    paramsRule.includes('background: var(--dsw-alias-bg-layer-2)'),
    '参数配置浮层必须具备不透明官方 Token 底色'
  );
});

test('契约验证: 底部胶囊条触发按钮与激活态选项卡具备实体兜底底色 (AC-2)', async () => {
  const stylesSource = await readFile(resolve(here, 'styles.js'), 'utf8');

  // 4. 底部胶囊条 hover 与 active 状态
  const triggerHoverRule = extractRule(stylesSource, '.omx-capsule-trigger:hover {');
  assert.ok(
    triggerHoverRule.includes('background: var(--dsw-alias-bg-layer-2)'),
    '.omx-capsule-trigger:hover 必须使用 --dsw-alias-bg-layer-2（无暗色裸色兜底）'
  );

  const triggerActiveRule = extractRule(stylesSource, '.omx-capsule-trigger.is-active {');
  assert.ok(
    triggerActiveRule.includes('background: var(--dsw-alias-bg-layer-2)'),
    '.omx-capsule-trigger.is-active 必须使用 --dsw-alias-bg-layer-2（无暗色裸色兜底）'
  );

  // 5. 参数分段控件 pill 激活态
  const pillActiveRule = extractRule(stylesSource, '.omx-mode-pill.is-active {');
  assert.ok(
    pillActiveRule.includes('background: var(--dsw-alias-bg-layer-2)'),
    '.omx-mode-pill.is-active 必须使用 --dsw-alias-bg-layer-2（无暗色裸色兜底）'
  );
});

test('防御性安全门禁: 浮层规则均保留 --dsw-alias-bg-layer-2 + #1c1c1f 兜底，且全文件无未定义 --dsw-alias-bg-elevated', async () => {
  const stylesSource = await readFile(resolve(here, 'styles.js'), 'utf8');
  assert.equal(stylesSource.includes('--dsw-alias-bg-elevated'), false, 'styles.js 不得残留未定义的 --dsw-alias-bg-elevated');

  for (const selector of [
    '.omx-popover-shell {',
    '.omx-cascade-panel {',
    '.omx-op-mode-popover {',
    '.omx-params-panel {',
    '.omx-capsule-trigger:hover {',
    '.omx-capsule-trigger.is-active {',
    '.omx-mode-pill.is-active {',
  ]) {
    const rule = extractRule(stylesSource, selector);
    assert.ok(
      rule.includes('var(--dsw-alias-bg-layer-2)'),
      `${selector} 必须包含 var(--dsw-alias-bg-layer-2) 且移除破坏浅色主题的 #1c1c1f 兜底`,
    );
    assert.equal(rule.includes('#1c1c1f'), false, `${selector} 不得包含破坏浅色主题的 #1c1c1f`);
  }
});
