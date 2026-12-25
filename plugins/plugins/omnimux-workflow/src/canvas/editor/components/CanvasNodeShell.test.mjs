/**
 * CanvasNodeShell & 基础抽象组件与 VideoCompositionNode 重构验证测试
 * （T4 四分支状态机 / T5 CSS 清洗 契约门禁）
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const shellSrc = readFileSync(join(here, 'CanvasNodeShell.tsx'), 'utf8');
const pillSrc = readFileSync(join(here, 'FloatingTopPill.tsx'), 'utf8');
const headerSrc = readFileSync(join(here, 'MaterialNode/NodeHeader.tsx'), 'utf8');
const launcherStateSrc = readFileSync(join(here, 'NodeEmptyState/NodeLauncherState.tsx'), 'utf8');
const videoNodeSrc = readFileSync(join(here, '../../nodes/definitions/videoComposition.tsx'), 'utf8');
const clipActionsSrc = readFileSync(join(here, '../../bridge/canvasClipActions.ts'), 'utf8');
const clipPlannerSrc = readFileSync(join(here, '../../../shared/clip/videoCompositionDownstream.ts'), 'utf8');
const resultSrc = readFileSync(join(here, '../../nodes/definitions/videoCompositionResult.tsx'), 'utf8');
const statusModuleSrc = readFileSync(join(here, '../../../shared/clip/videoCompositionStatus.ts'), 'utf8');
const cssSrc = readFileSync(join(here, '../../theme/components.css'), 'utf8');

test('CanvasNodeShell 契约：统一包裹类名、反缩放、四角标与连接桩插槽', () => {
  assert.match(shellSrc, /wf-node-shell wf-material-node/);
  assert.match(shellSrc, /wf-material-node--selected/);
  assert.match(shellSrc, /wf-material-node__card--dragover/);
  assert.match(shellSrc, /useCanvasZoom/);
  assert.doesNotMatch(shellSrc, /\buseViewport\b/);
  assert.match(shellSrc, /inverseScaleForZoom/);
  assert.match(shellSrc, /wf-node-corner--tl/);
  assert.match(shellSrc, /wf-node-corner--tr/);
  assert.match(shellSrc, /wf-node-corner--bl/);
  assert.match(shellSrc, /wf-node-corner--br/);
  assert.match(shellSrc, /CanvasNodeHandle/);
  assert.match(shellSrc, /renderFloatingPill/);
  assert.match(shellSrc, /renderHeader/);
  assert.match(shellSrc, /renderConfigPanel/);
});

test('CanvasNodeShell 契约：仅在注册拖拽回调时拦截事件并标注 data-accepts-file-drop', () => {
  assert.match(shellSrc, /const acceptsFileDrop = Boolean\(onFileDrop \|\| onFilesDrop \|\| onDrop \|\| onDragOver\)/);
  assert.match(shellSrc, /data-accepts-file-drop=\{acceptsFileDrop \? 'true' : undefined\}/);
  const handlers = [
    shellSrc.indexOf('const handleDragOver'),
    shellSrc.indexOf('const handleDragLeave'),
    shellSrc.indexOf('const handleDrop'),
  ];
  for (const start of handlers) {
    assert.ok(start >= 0, '缺少拖拽事件处理器');
    const block = shellSrc.slice(start, start + 260);
    assert.match(block, /if \(!acceptsFileDrop\) return;/);
  }
});

test('FloatingTopPill 契约：支持声明式 actions 数组与反向缩放', () => {
  assert.match(pillSrc, /export interface FloatingPillAction/);
  assert.match(pillSrc, /wf-floating-top-pill nodrag nowheel/);
  assert.match(pillSrc, /wf-floating-top-pill__btn--primary/);
  assert.match(pillSrc, /useCanvasZoom/);
  assert.doesNotMatch(pillSrc, /\buseViewport\b/);
  assert.match(pillSrc, /inverseScaleForZoom/);
  assert.match(pillSrc, /section\?: ToolbarSection/);
  assert.match(pillSrc, /partitionToolbarActions/);
  assert.match(pillSrc, /maxWidth/);
  assert.match(pillSrc, /pill\.more/);
});

test('FloatingTopPill 契约：无 label 不渲染空 span，有 title 时 aria-label，overflow 回退 title', () => {
  assert.match(pillSrc, /label\?: React\.ReactNode/);
  assert.match(pillSrc, /action\.label \? <span>\{action\.label\}<\/span> : null/);
  assert.match(pillSrc, /aria-label=\{action\.title \? action\.title : undefined\}/);
  assert.match(pillSrc, /const menuLabel = action\.label \|\| action\.title/);
  assert.match(pillSrc, /\{menuLabel \? <span>\{menuLabel\}<\/span> : null\}/);
});

test('全仓只剩一份通用 FloatingTopPill，材质私有副本已删除', () => {
  assert.equal(existsSync(join(here, 'MaterialNode/FloatingTopPill.tsx')), false);
});

test('NodeHeader 契约：支持 customIcon、扩展 materialType、双击重命名与 StatusBadge', () => {
  assert.match(headerSrc, /customIcon/);
  assert.match(headerSrc, /video_composition/);
  assert.match(headerSrc, /className="wf-node-header"/);
  assert.match(headerSrc, /handleDoubleClick/);
  assert.match(headerSrc, /onLabelChange/);
  assert.match(headerSrc, /trailing/);
});

test('NodeLauncherState 契约：统一主图标、次级图标、blurb、建议与药丸按钮组', () => {
  assert.match(launcherStateSrc, /wf-node-launcher-state/);
  assert.match(launcherStateSrc, /wf-node-launcher-state__icon-box/);
  assert.match(launcherStateSrc, /wf-node-launcher-state__sub-icon/);
  assert.match(launcherStateSrc, /wf-node-launcher-state__blurb/);
  assert.match(launcherStateSrc, /wf-node-empty__try-label/);
  assert.match(launcherStateSrc, /wf-node-launcher-state__pill-btn/);
  assert.match(launcherStateSrc, /wf-node-launcher-state__pill-btn--primary/);
});

test('VideoCompositionNode 契约：接入 Shell/Header/Pill/Launcher/GSC 与状态映射模块', () => {
  assert.match(videoNodeSrc, /<CanvasNodeShell/);
  assert.match(videoNodeSrc, /<FloatingTopPill/);
  assert.match(videoNodeSrc, /<NodeHeader/);
  assert.match(videoNodeSrc, /<NodeLauncherState/);
  assert.match(videoNodeSrc, /mapVideoCompositionToBadge/);
  assert.match(videoNodeSrc, /mapVideoCompositionToView/);
  assert.doesNotMatch(videoNodeSrc, /<VideoCompositionResult/);
  assert.match(videoNodeSrc, /<GenerationStateContainer/);
  assert.match(videoNodeSrc, /loadingAspectRatio="video"/);
  // 旧私有产物态 DOM / 内联裸色彻底移除
  assert.doesNotMatch(videoNodeSrc, /wf-clip-launcher/);
  assert.doesNotMatch(videoNodeSrc, /rgba\(|#[0-9a-fA-F]{3,8}/);
  // 节点通过画布 Launcher 打开编辑器，具体事件由画布桥处理。
  assert.match(videoNodeSrc, /useContext\(CanvasClipLauncher\)/);
  assert.match(clipActionsSrc, /OMNIMUX_CLIP_OPEN/);
  assert.match(clipActionsSrc, /OMNIMUX_CLIP_SAVE/);
  assert.match(clipActionsSrc, /OMNIMUX_CLIP_PROGRESS/);
  assert.match(clipActionsSrc, /OMNIMUX_CLIP_CLOSE/);
  assert.match(clipActionsSrc, /collectUpstreamInputs/);
  assert.match(videoNodeSrc, /executorKey: 'video_composition'/);
  assert.match(clipPlannerSrc, /VIDEO_COMPOSITION_NODE_WIDTH = 350/);
  assert.match(videoNodeSrc, /VIDEO_COMPOSITION_NODE_HEIGHT = 440/);
});

test('VideoCompositionNode 保存与 chat 胶囊均为次区纯图标按钮', () => {
  const chatStart = videoNodeSrc.indexOf("key: 'add-to-conversation'");
  assert.ok(chatStart >= 0, 'missing add-to-conversation action');
  const chatObjStart = videoNodeSrc.lastIndexOf('{', chatStart);
  let depth = 0;
  let chatEnd = -1;
  for (let i = chatObjStart; i < videoNodeSrc.length; i++) {
    if (videoNodeSrc[i] === '{') depth += 1;
    else if (videoNodeSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        chatEnd = i + 1;
        break;
      }
    }
  }
  const chat = videoNodeSrc.slice(chatObjStart, chatEnd);
  assert.match(chat, /section:\s*'secondary'/);
  assert.match(chat, /icon:\s*MessageSquarePlus/);
  assert.match(chat, /title:\s*t\('pill\.addToConversation'\)/);
  assert.doesNotMatch(chat, /label:\s*t\('pill\.addToConversation'\)/);
  assert.doesNotMatch(chat, /variant:\s*'primary'/);

  const saveStart = videoNodeSrc.indexOf("key: 'save-file'");
  assert.ok(saveStart >= 0, 'missing save-file action');
  const saveObjStart = videoNodeSrc.lastIndexOf('{', saveStart);
  depth = 0;
  let saveEnd = -1;
  for (let i = saveObjStart; i < videoNodeSrc.length; i++) {
    if (videoNodeSrc[i] === '{') depth += 1;
    else if (videoNodeSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        saveEnd = i + 1;
        break;
      }
    }
  }
  const save = videoNodeSrc.slice(saveObjStart, saveEnd);
  assert.match(save, /section:\s*'secondary'/);
  assert.match(save, /icon:\s*Download/);
  assert.match(save, /t\('pill\.save'\)/);
  assert.doesNotMatch(save, /label:/);
  assert.match(videoNodeSrc, /saveUrlToLocal/);
});

test('videoCompositionStatus 模块契约：三条映射矩阵导出（纯逻辑已由同名单测断言）', () => {
  assert.match(statusModuleSrc, /mapVideoCompositionToBadge/);
  assert.match(statusModuleSrc, /mapVideoCompositionToGeneration/);
  assert.match(statusModuleSrc, /mapVideoCompositionToView/);
  assert.match(statusModuleSrc, /export function formatDuration/);
  assert.match(statusModuleSrc, /export function formatResolution/);
  assert.match(statusModuleSrc, /export function projectFileName/);
});

test('VideoCompositionResult 契约：Props 驱动纯展示、内联播放切换、无裸色', () => {
  assert.match(resultSrc, /export interface VideoCompositionResultProps/);
  for (const prop of ['outputVideoUrl', 'thumbnailUrl', 'durationMs', 'width', 'height', 'title', 'onReEdit', 'onDownload']) {
    assert.match(resultSrc, new RegExp(prop), `缺 props 字段 ${prop}`);
  }
  assert.match(resultSrc, /isPlayingInline/);
  assert.match(resultSrc, /wf-vc-result/);
  assert.match(resultSrc, /formatDuration/);
  assert.match(resultSrc, /formatResolution/);
  assert.doesNotMatch(resultSrc, /rgba\(|#[0-9a-fA-F]{3,8}/);
});

test('components.css 契约：wf-clip-launcher 私有族彻底删除，补齐 launcher/vc-result 标准类', () => {
  assert.doesNotMatch(cssSrc, /\.wf-clip-launcher/);
  assert.doesNotMatch(cssSrc, /\.wf-clip-status/);
  assert.match(cssSrc, /\.wf-node-launcher-state/);
  assert.match(cssSrc, /\.wf-node-launcher-state__icon-box/);
  assert.match(cssSrc, /\.wf-node-launcher-state__sub-icon/);
  assert.match(cssSrc, /\.wf-node-launcher-state__pill-btn/);
  assert.match(cssSrc, /\.wf-vc-result__preview/);
  assert.match(cssSrc, /\.wf-vc-result__play-chip/);
  assert.match(cssSrc, /\.wf-vc-result__meta/);
  assert.match(cssSrc, /\.wf-vc-result__btn/);
  assert.match(cssSrc, /\.wf-vc-result__btn--primary/);
  // Mono 数字时长
  assert.match(cssSrc, /\.wf-vc-result__mono/);
  assert.match(cssSrc, /ui-monospace/);
  assert.match(cssSrc, /var\(--dsw-alias-/);
  assert.match(cssSrc, /height:\s*32px;/);
  assert.match(cssSrc, /border-radius:\s*8px;/);
});

test('components.css 契约：wf-vc-result 新块 100% DSW Token 消费，0 裸色、0 私有变量', () => {
  const start = cssSrc.indexOf('.wf-vc-result');
  assert.ok(start >= 0, '缺少 .wf-vc-result 标准块');
  const nextSectionMatch = cssSrc.slice(start + 1).match(/\/\*\s*={3,}/);
  const nextSection = nextSectionMatch ? start + 1 + nextSectionMatch.index : -1;
  const block = nextSection > start ? cssSrc.slice(start, nextSection) : cssSrc.slice(start);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}/);
  assert.doesNotMatch(block, /rgba?\(/);
  assert.doesNotMatch(block, /--omx-|--wb-/);
  assert.doesNotMatch(block, /wf-clip-launcher/);
  assert.match(block, /var\(--dsw-alias-/);
  // 空白注释前置行（T5 块头注释）之后才是规则体
  assert.ok(block.includes('.wf-vc-result {'), '缺 .wf-vc-result 根规则');
  assert.ok(block.includes('height: 32px;'), '操作按钮未达 32px 控件高');
  assert.ok(block.includes('border-radius: 8px;'), '未声明 8px 圆角');
});

test('components.css 契约：.wf-floating-top-pill 块消费 DSW Token，本块零 hex / 零 rgba', () => {
  const start = cssSrc.indexOf('.wf-floating-top-pill {');
  assert.ok(start >= 0, '缺少 .wf-floating-top-pill 根规则');
  const nextSectionMatch = cssSrc.slice(start + 1).match(/\/\*\s*={3,}/);
  const nextSection = nextSectionMatch ? start + 1 + nextSectionMatch.index : -1;
  const block = nextSection > start ? cssSrc.slice(start, nextSection) : cssSrc.slice(start);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}/);
  assert.doesNotMatch(block, /rgba?\(/);
  assert.match(block, /var\(--dsw-alias-/);
  assert.match(block, /\.wf-floating-top-pill__section/);
  assert.match(block, /\.wf-floating-top-pill__more-menu/);
  assert.match(block, /border-radius:\s*10px;/);
  assert.match(block, /width:\s*max-content;/);
  assert.doesNotMatch(block, /max-width:\s*100%;/);
});

test('components.css 与 FloatingTopPill 契约：文字/纯图标按钮间分割线可见且带外宽测量与 separator 语义', () => {
  const dividerStart = cssSrc.indexOf('.wf-floating-top-pill__divider {');
  assert.ok(dividerStart >= 0, '缺少 .wf-floating-top-pill__divider 规则');
  const dividerEnd = cssSrc.indexOf('}', dividerStart);
  const dividerRule = cssSrc.slice(dividerStart, dividerEnd + 1);
  assert.match(dividerRule, /background:\s*var\(--dsw-alias-border-l4,\s*var\(--wb-border-strong\)\);/);
  assert.match(dividerRule, /height:\s*14px;/);
  assert.match(dividerRule, /margin:\s*0 4px;/);

  assert.match(pillSrc, /buildFloatingPillSegments/);
  assert.match(pillSrc, /role="separator"/);
  assert.match(pillSrc, /aria-orientation="vertical"/);
  assert.match(pillSrc, /measureOuterWidth/);
});
