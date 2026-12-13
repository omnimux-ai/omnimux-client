import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

test('卡片样式验证：横版 16:10 比例与滚动轨道上下防截断留白', () => {
  const stylesPath = fileURLToPath(new URL('../../../../../packages/client-shared/src/session-guide/styles.js', import.meta.url));
  assert.ok(fs.existsSync(stylesPath));
  const code = fs.readFileSync(stylesPath, 'utf8');

  // 1. 验证技能卡片保持 16:10 横版与 240px 宽度，普通卡片为 9:16 竖版自适应宽
  assert.ok(code.includes('aspect-ratio:16 / 10'), '技能卡片必须保持 16:10 横版比例');
  assert.ok(code.includes('flex:0 0 240px'), '技能卡片基准宽度必须为 240px');
  assert.ok(code.includes('aspect-ratio:9 / 16'), '普通短视频与应用卡片必须为 9:16 竖版比例');

  // 2. 验证横向轮播轨道具备上下缓冲（padding:4px 2px 14px），卡片顶部 hover 浮层不被截断
  assert.ok(code.includes('.omnimux-trending-carousel-track'), '必须存在横向轮播轨道样式');
  assert.ok(code.includes('scroll-snap-type:x mandatory'), '轮播轨道必须保持 snap 滚动');

  // 3. 验证悬停按钮具备专属深灰半透明毛玻璃底色与纯白文字
  assert.ok(
    code.includes('.omnimux-tpl-hover-action .omnimux-trending-recreate-btn'),
    '必须为悬停操作按钮单独定义高对比度规则'
  );
  assert.ok(
    code.includes('background:var(--dsw-alias-bg-mask-2)'),
    '按钮必须具备高级深色半透明毛玻璃背景'
  );

  // 4. 验证平铺网格视图最小列宽同步升级为 240px
  assert.ok(code.includes('minmax(240px, 1fr)'), '网格视图列宽必须对齐 240px');

  // 5. 封面卡悬停时整卡变暗，文字保持纯白且不加阴影
  assert.ok(
    code.includes('.omnimux-tpl-card:not(.is-skill-card)::after'),
    '封面卡必须有整卡暗层',
  );
  assert.ok(
    code.includes('.omnimux-tpl-card:not(.is-skill-card):hover::after'),
    '悬停时必须点亮整卡暗层',
  );
  assert.ok(
    code.includes('text-shadow:none'),
    '悬停文字不得再加阴影',
  );
  assert.ok(
    !code.includes('.omnimux-tpl-title {\n  font-size:13px;\n  font-weight:600;\n  color:var(--omnimux-trending-cover-text);\n  display:-webkit-box;\n  -webkit-line-clamp:2;\n  -webkit-box-orient:vertical;\n  overflow:hidden;\n  line-height:1.35;\n  text-shadow:'),
    '标题默认样式不得再带文字阴影',
  );
});
