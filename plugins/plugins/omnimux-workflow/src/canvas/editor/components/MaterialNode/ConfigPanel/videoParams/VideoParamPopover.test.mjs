/**
 * Source-contract tests for the T04 TriggerBar / Portal Popover / CSS style system.
 * （2026-09-07 配置面板 UI 收敛：32px / 8px 几何铁律版；
 *   2026-09-07 全模态收敛 / T03：外壳断言迁往 cfg/ 通用实现源码）
 *
 * 参照仓库 configPanelExpand.test.mjs 与同目录 *.test.mjs 的源码断言风格
 * （readFileSync + node:test），对：
 * 1. VideoTriggerBar.tsx —— 视频门面槽位组装契约（mode/ratio/duration/sound/chevron、
 *    14px 图标、wf-video-trigger-bar 双锁类名、title/aria 摘要）；
 * 2. cfg/CfgSummaryBar.tsx —— 通用摘要条结构契约（32/8、折叠协议、ResizeObserver、
 *    button 语义、aria-haspopup/expanded）；
 * 3. cfg/CfgPopoverShell.tsx —— React Portal 浮层外壳结构契约（定位/监听/关闭/隔离）；
 * 4. VideoParamPopover.tsx —— 视频区块信息架构契约（分区条件渲染、onParamChange 透传）；
 * 5. components.css 新增样式块 —— 类名覆盖、overflow-y:auto、32px/8px 几何、
 *    brand-primary 选中描边、focus-visible 焦点环、Choice Tile / Compact Toggle 新控件；
 *    禁止裸色字面量与私有 token 岛。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const triggerSrc = readFileSync(join(here, 'VideoTriggerBar.tsx'), 'utf8');
const popoverSrc = readFileSync(join(here, 'VideoParamPopover.tsx'), 'utf8');
const cfgBarSrc = readFileSync(join(here, '../cfg/CfgSummaryBar.tsx'), 'utf8');
const cfgShellSrc = readFileSync(join(here, '../cfg/CfgPopoverShell.tsx'), 'utf8');
const cssSrc = readFileSync(join(here, '../../../../../theme/components.css'), 'utf8');

// 提取本次新增的视频参数样式块（从注释分区标题到文件末尾）
const BLOCK_MARKER = '视频参数配置面板 (Video Param Popover / TriggerBar)';
const blockStart = cssSrc.indexOf(BLOCK_MARKER);
assert.ok(blockStart !== -1, 'components.css 应包含新增样式块分区标题');
const videoCssBlock = cssSrc.slice(blockStart);

// 从样式块中切出指定根规则（精确到第一个闭合大括号）
function extractRuleBlock(selector) {
  const start = videoCssBlock.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `应包含 ${selector} 规则`);
  const end = videoCssBlock.indexOf('}', start);
  assert.notEqual(end, -1, `应能定位 ${selector} 规则结束`);
  return videoCssBlock.slice(start, end + 1);
}

test('VideoTriggerBar 根触发条类名与打开/禁用态（双锁 wf-video-trigger-bar）', () => {
  assert.match(triggerSrc, /wf-video-trigger-bar/);
  assert.match(triggerSrc, /wf-video-trigger-bar--open/);
  assert.match(triggerSrc, /CfgSummaryBar/);
  // 根 <button type="button"> 与 dialog 语义由通用 CfgSummaryBar 承担
  assert.match(cfgBarSrc, /<button\s+type="button"/);
  assert.match(cfgBarSrc, /disabled=\{disabled\}/);
  assert.match(cfgBarSrc, /aria-disabled=\{disabled\}/);
  assert.match(cfgBarSrc, /aria-haspopup="dialog"/);
  assert.match(cfgBarSrc, /aria-expanded=\{isOpen\}/);
});

test('VideoTriggerBar 消费 formatVideoSummary / collapseSummary 与 14px 图标，无中点分隔节点', () => {
  assert.match(triggerSrc, /formatVideoSummary/);
  // 折叠协议纯函数接入（ResizeObserver 测量 → collapseSummary）由 CfgSummaryBar 承担
  assert.match(cfgBarSrc, /collapseSummary/);
  assert.match(cfgBarSrc, /ResizeObserver/);
  // 图标统一 14px（废除 11/12 混用）
  assert.match(triggerSrc, /AspectRatioIcon\s+ratio=\{params\.aspectRatio\}\s+size=\{14\}/);
  assert.match(triggerSrc, /ChevronDown\s+size=\{14\}/);
  assert.match(triggerSrc, /Clock\s+size=\{14\}/);
  // T04：声音开关只在 Popover 内部，绝不进入 TriggerBar 胶囊
  assert.doesNotMatch(triggerSrc, /Volume2/);
  assert.doesNotMatch(triggerSrc, /soundText/);
  assert.match(popoverSrc, /SoundSwitchSegment/);
  // 摘要超长省略与 title 提示
  assert.match(triggerSrc, /title=\{summary\.fullText\}/);
  assert.match(triggerSrc, /wf-video-trigger-bar__chevron/);
  // 段间分隔由 CSS 竖线承担：无 __dot 类名、源码无「·」字符节点
  assert.doesNotMatch(triggerSrc, /wf-video-trigger-bar__dot/);
  assert.doesNotMatch(triggerSrc, /·/);
  // 语义化分隔槽位类名（视频双锁 + 通用槽位）
  assert.match(triggerSrc, /wf-video-trigger-bar__slot/);
  assert.match(cfgBarSrc, /wf-cfg-summary-bar__slot/);
});

test('CfgPopoverShell 采用 createPortal 挂载到 document.body 且非浏览器环境不渲染', () => {
  assert.match(popoverSrc, /CfgPopoverShell/);
  assert.match(cfgShellSrc, /createPortal/);
  assert.match(cfgShellSrc, /document\.body/);
  assert.match(cfgShellSrc, /typeof document === 'undefined'/);
  assert.match(cfgShellSrc, /!isOpen \|\| typeof document === 'undefined'/);
});

test('CfgPopoverShell 消费 calculatePopoverPosition 并写入 fixed 定位', () => {
  assert.match(cfgShellSrc, /calculatePopoverPosition/);
  assert.match(cfgShellSrc, /getBoundingClientRect\(\)/);
  assert.match(cfgShellSrc, /window\.innerWidth/);
  assert.match(cfgShellSrc, /window\.innerHeight/);
  assert.match(cfgShellSrc, /position:\s*'fixed'/);
  assert.match(cfgShellSrc, /left:/);
  assert.match(cfgShellSrc, /maxHeight:/);
  assert.match(cfgShellSrc, /width:/);
});

test('CfgPopoverShell 注册并注销 resize / 捕获 scroll 监听', () => {
  assert.match(cfgShellSrc, /addEventListener\('resize'/);
  assert.match(cfgShellSrc, /removeEventListener\('resize'/);
  assert.match(cfgShellSrc, /addEventListener\('scroll'/);
  assert.match(cfgShellSrc, /removeEventListener\('scroll'/);
  assert.match(cfgShellSrc, /capture:\s*true/);
  assert.match(cfgShellSrc, /passive:\s*true/);
});

test('CfgPopoverShell Escape 与外部点击经由统一 useCanvasDismissLayer 逐层关闭', () => {
  assert.match(cfgShellSrc, /useCanvasDismissLayer\(/);
  assert.match(cfgShellSrc, /onClose\(\)/);
  // 目标在面板或触发器内时不关闭
  assert.match(cfgShellSrc, /panelRef\.current\?\.contains/);
  assert.match(cfgShellSrc, /triggerRef\.current\?\.contains/);
  // 浮层内 CustomSelect 下拉不关闭 Popover
  assert.match(cfgShellSrc, /wf-custom-select-dropdown/);
});

test('CfgPopoverShell 事件隔离：nowheel nodrag 与 stopPropagation', () => {
  assert.match(cfgShellSrc, /nowheel nodrag/);
  assert.match(cfgShellSrc, /onWheel=\{\(e\) => e\.stopPropagation\(\)\}/);
  assert.match(cfgShellSrc, /onPointerDown=\{\(e\) => e\.stopPropagation\(\)\}/);
  // role=dialog 语义
  assert.match(cfgShellSrc, /role="dialog"/);
});

test('VideoParamPopover 滚动容器与分区条件渲染（清晰度+有声同质量行）', () => {
  assert.match(popoverSrc, /wf-video-param-popover__scrollable/);
  assert.match(popoverSrc, /wf-video-param-popover__section/);
  assert.match(popoverSrc, /wf-video-param-popover__section-title/);
  // 分区标题（微文案：「有声视频」→「有声」）
  assert.match(popoverSrc, /生成方式/);
  assert.match(popoverSrc, /比例/);
  assert.match(popoverSrc, /清晰度/);
  assert.match(popoverSrc, /时长/);
  assert.match(popoverSrc, /有声/);
  assert.doesNotMatch(popoverSrc, /有声视频/);
  // 清晰度与有声同一质量行（field-row 语义，禁止通栏 section）
  assert.match(popoverSrc, /wf-video-param-popover__quality-row/);
  assert.match(popoverSrc, /wf-video-param-popover__quality-field/);
  // 条件渲染：清晰度 / 时长仅在存在选项时渲染
  assert.match(popoverSrc, /resolutionOptions\.length > 0/);
  assert.match(popoverSrc, /durationOptions\.length > 0/);
  // 有声仅在支持音效时渲染
  assert.match(popoverSrc, /params\.hasSoundSupport/);
  // 各子控件消费 onParamChange 透传（W2：写 operation，不写 generationMode）
  assert.match(popoverSrc, /onParamChange\('operation'/);
  assert.doesNotMatch(popoverSrc, /onParamChange\('generationMode'/);
  assert.match(popoverSrc, /onParamChange\('aspectRatio'/);
  assert.match(popoverSrc, /onParamChange\('resolution'/);
  assert.match(popoverSrc, /onParamChange\('duration'/);
  assert.match(popoverSrc, /onParamChange\('sound'/);
  // 消费既有子控件（W2：OperationSegment）
  assert.match(popoverSrc, /OperationSegment/);
  assert.match(popoverSrc, /AspectCardGrid/);
  assert.match(popoverSrc, /ResolutionSegment/);
  assert.match(popoverSrc, /DurationGrid/);
  assert.match(popoverSrc, /SoundSwitchSegment/);
  // mode section 受 showModeUi 门控
  assert.match(popoverSrc, /showModeUi/);
  assert.doesNotMatch(popoverSrc, /supportedRoles=\{modelItem/);
});

test('components.css 覆盖全部视频参数类名规则', () => {
  for (const cls of [
    '.wf-video-trigger-bar',
    '.wf-video-trigger-bar__slot',
    '.wf-video-trigger-bar__chevron',
    '.wf-video-trigger-bar--open',
    '.wf-video-param-popover',
    '.wf-video-param-popover__scrollable',
    '.wf-video-param-popover__section',
    '.wf-video-param-popover__section-title',
    '.wf-video-param-popover__quality-row',
    '.wf-video-param-popover__error',
    '.wf-video-param-popover__document',
    '.wf-video-seg',
    '.wf-video-seg__item',
    '.wf-video-seg__item--active',
    '.wf-video-choice-tile',
    '.wf-video-choice-tile--active',
    '.wf-video-compact-toggle',
    '.wf-video-aspect-grid',
    '.wf-video-aspect-card',
    '.wf-video-aspect-card--active',
    '.wf-video-duration-grid',
    '.wf-video-duration-pill',
    '.wf-video-duration-pill--active',
  ]) {
    assert.ok(videoCssBlock.includes(cls), `components.css 应包含规则 ${cls}`);
  }
});

test('components.css 新样式块含 overflow-y:auto 与关键设计规格（32px 高度 / 胶囊圆角 999px）', () => {
  assert.match(videoCssBlock, /overflow-y:\s*auto/);
  assert.match(videoCssBlock, /scrollbar-width:\s*thin/);
  // 触发条规格：32px 高 / 圆角 999px（胶囊圆角规格） / padding 0 8px 0 10px / max-width 100%
  // 这些声明由「底栏触发器共享规格」选择器组提供，触发条是其成员之一（后面还跟有其它成员），
  // 故锚点用带逗号的成员行，不假设它是选择器组的最后一行。
  assert.match(videoCssBlock, /\.wf-video-trigger-bar,[\s\S]*?\{[\s\S]*?height:\s*32px/);
  assert.match(videoCssBlock, /\.wf-video-trigger-bar,[\s\S]*?\{[\s\S]*?border-radius:\s*999px/);
  assert.match(videoCssBlock, /\.wf-video-trigger-bar,[\s\S]*?\{[\s\S]*?padding:\s*0\s+8px\s+0\s+10px/);
  assert.match(videoCssBlock, /\.wf-video-trigger-bar,[\s\S]*?\{[\s\S]*?max-width:\s*100%/);
  // 废除旧几何：共享组内禁止 28px / 260px
  const triggerRule = extractRuleBlock('.wf-model-cascade-capsule');
  assert.notEqual(triggerRule, '', '共享组规则必须可解析');
  assert.doesNotMatch(triggerRule, /28px|260px/);
  // 触发条 open 态 brand 描边 + focus-visible 焦点环 + 按压 scale
  // open 选择器带 :not(:disabled) 以取得与 hover 同特异性：点开后指针仍停在触发器上时，
  // 品牌描边不能被 hover 描边覆盖（底栏触发器共享规格）。
  // 这三条同样由共享组的对应规则提供，锚点用带逗号的成员行。
  assert.match(videoCssBlock, /\.wf-video-trigger-bar\.wf-video-trigger-bar--open:not\(:disabled\),[\s\S]*?\{[\s\S]*?brand-primary/);
  assert.match(videoCssBlock, /\.wf-video-trigger-bar:focus-visible,[\s\S]*?\{[\s\S]*?state-business-tertiary/);
  assert.match(videoCssBlock, /\.wf-video-trigger-bar:active,[\s\S]*?\{[\s\S]*?scale\(0\.96\)/);
  // 段间 CSS 竖线分隔（废除 __dot 与「·」字符）
  assert.doesNotMatch(videoCssBlock, /\.wf-video-trigger-bar__dot/);
  assert.match(videoCssBlock, /\.wf-video-trigger-bar__slot \+ \.wf-video-trigger-bar__slot::before/);
  // chevron 过渡与 open 态旋转
  assert.match(videoCssBlock, /\.wf-video-trigger-bar__chevron \{[\s\S]*?transition:\s*transform 150ms/);
  assert.match(videoCssBlock, /\.wf-video-trigger-bar--open \.wf-video-trigger-bar__chevron \{[\s\S]*?rotate\(180deg\)/);
  // 浮层规格：圆角 16px / padding 16px / zIndex 9999 / 宽夹紧 min(396, 100vw-24)
  assert.match(videoCssBlock, /\.wf-video-param-popover \{[\s\S]*?border-radius:\s*16px/);
  assert.match(videoCssBlock, /\.wf-video-param-popover \{[\s\S]*?padding:\s*16px/);
  assert.match(videoCssBlock, /\.wf-video-param-popover \{[\s\S]*?z-index:\s*9999/);
  assert.match(videoCssBlock, /\.wf-video-param-popover \{[\s\S]*?max-width:\s*calc\(100vw - 24px\)/);
  // 入场位移随 placement 同向（top 从下方 4px 长出；keyframes 单处定义于 cfg 名）
  assert.match(videoCssBlock, /wf-cfg-popover-in-top[\s\S]*?translateY\(4px\)/);
  // 分段容器 32px 高、item nowrap、激活 brand 描边
  assert.match(videoCssBlock, /\.wf-video-seg \{[\s\S]*?height:\s*32px/);
  assert.match(videoCssBlock, /\.wf-video-seg__item \{[\s\S]*?white-space:\s*nowrap/);
  assert.match(videoCssBlock, /\.wf-video-seg__item--active \{[\s\S]*?brand-primary/);
  // Choice Tile：高 36px / nowrap + keep-all / 激活 brand 描边
  assert.match(videoCssBlock, /\.wf-video-choice-tile \{[\s\S]*?height:\s*36px/);
  assert.match(videoCssBlock, /\.wf-video-choice-tile \{[\s\S]*?white-space:\s*nowrap/);
  assert.match(videoCssBlock, /\.wf-video-choice-tile \{[\s\S]*?word-break:\s*keep-all/);
  assert.doesNotMatch(extractRuleBlock('.wf-video-choice-tile'), /break-all/);
  assert.match(videoCssBlock, /\.wf-video-choice-tile--active \{[\s\S]*?brand-primary/);
  // Compact Toggle：160px 定宽（禁止通栏）
  assert.match(videoCssBlock, /\.wf-video-compact-toggle \{[\s\S]*?width:\s*160px/);
  // 画幅网格：5 列多行网格（repeat(5, minmax(0, 1fr))），卡片 60px、激活强调色描边、标签 12px
  const aspectGrid = extractRuleBlock('.wf-video-aspect-grid');
  assert.match(aspectGrid, /display:\s*grid/);
  assert.match(aspectGrid, /grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
  const aspectCard = extractRuleBlock('.wf-video-aspect-card');
  assert.match(aspectCard, /min-width:\s*0/);
  assert.match(videoCssBlock, /\.wf-video-aspect-card \{[\s\S]*?height:\s*60px/);
  assert.match(videoCssBlock, /\.wf-video-aspect-card--active \{[\s\S]*?brand-primary/);
  assert.match(videoCssBlock, /\.wf-video-aspect-card__label \{[\s\S]*?font-size:\s*12px/);
  // 时长胶囊 32px / 8px（废除 28px / 999px）、激活 brand 描边
  assert.match(videoCssBlock, /\.wf-video-duration-pill \{[\s\S]*?height:\s*32px/);
  assert.match(videoCssBlock, /\.wf-video-duration-pill \{[\s\S]*?border-radius:\s*8px/);
  assert.match(videoCssBlock, /\.wf-video-duration-pill--active \{[\s\S]*?brand-primary/);
  const pillRule = extractRuleBlock('.wf-video-duration-pill');
  assert.doesNotMatch(pillRule, /28px|999px/);
  // 时长网格 minmax(56px, 1fr)
  assert.match(videoCssBlock, /\.wf-video-duration-grid \{[\s\S]*?minmax\(56px,\s*1fr\)/);
  // 禁用态铁律
  assert.match(videoCssBlock, /opacity:\s*0\.35/);
  assert.match(videoCssBlock, /cursor:\s*not-allowed/);
  // 焦点环出现在可点击控件族
  assert.match(videoCssBlock, /:focus-visible/);
});

test('components.css popover 根直接消费 DSH 原生浮层 token', () => {
  const rootBlock = extractRuleBlock('.wf-video-param-popover');
  assert.match(rootBlock, /background:\s*var\(--dsw-alias-bg-layer-1, var\(--dsw-alias-bg-base, Canvas\)\);/);
  assert.match(rootBlock, /border:\s*1px solid var\(--dsw-alias-border-l2\)/);
  assert.doesNotMatch(rootBlock, /backdrop-filter|--dsw-alias-bg-(?:elevated|overlay)/);
});

test('components.css 视频参数块无私有 token 岛和裸色字面量', () => {
  const bareColorRe = /#[0-9a-fA-F]{3,8}\b|rgba?\(/;
  const hits = videoCssBlock
    .split('\n')
    .map((line, i) => ({ line, i }))
    .filter(({ line }) => bareColorRe.test(line))
    .map(({ line, i }) => `line ${i + 1}: ${line.trim()}`);
  assert.deepEqual(hits, [], `视频参数样式禁止裸色字面量，发现：\n${hits.join('\n')}`);
  assert.doesNotMatch(videoCssBlock, /--wf-vp-/);
  assert.match(videoCssBlock, /var\(--dsw-alias-/);
});

test('高级参数与范围时长控件使用正式类名', () => {
  for (const selector of [
    '.wf-video-param-popover__range-row',
    '.wf-video-param-popover__field-row',
    '.wf-video-param-popover__input',
    '.wf-video-param-popover__select',
  ]) {
    assert.ok(videoCssBlock.includes(selector), `应包含规则 ${selector}`);
  }
});

test('高级参数区块彻底不渲染（用户决策下架无效开关）', () => {
  assert.doesNotMatch(
    popoverSrc,
    /data-testid="wf-video-advanced-parameters"/,
    'VideoParamPopover 不得渲染高级参数区块',
  );
  assert.doesNotMatch(
    popoverSrc,
    /<h4[^>]*>高级参数<\/h4>/,
    'VideoParamPopover 不得展示高级参数标题',
  );
});

test('VideoParamPopover 复用共享 DurationControl 且不渲染参考自动对齐按钮', () => {
  assert.doesNotMatch(popoverSrc, /data-testid="wf-video-duration-align-btn"/);
  assert.doesNotMatch(popoverSrc, /wf-video-param-popover__duration-align-btn/);
  assert.doesNotMatch(popoverSrc, /referenceDurationAlignment/);
  assert.match(popoverSrc, /<CustomSlider[\s\S]*showLimits/);
  assert.match(popoverSrc, /data-testid="wf-video-cost-estimate"/);
  assert.match(popoverSrc, /wf-video-param-popover__cost-row/);
  assert.equal(videoCssBlock.includes('.wf-video-param-popover__duration-align-btn'), false);
  assert.ok(videoCssBlock.includes('.wf-video-param-popover__cost-row'));
});
