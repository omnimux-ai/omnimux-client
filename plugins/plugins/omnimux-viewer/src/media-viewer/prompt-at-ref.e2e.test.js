/**
 * 图像生成输入框 @xxx 自动适配素材卡槽引用端到端回归测试 (Issue #1672 / #1727 / #1740)
 * 对应规格：specs/viewer-prompt-at-ref.spec.md · specs/viewer-mention-popover-apple-hig.spec.md · specs/viewer-mention-caret-fix.spec.md
 * 实测证据：docs/evidence/viewer-mention-caret-qa.json
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runPromptAtRefBrowserQa } from '../../test-support/prompt-at-ref/prompt-at-ref-qa.mjs';

function assertTokenSummary(label, actual, expected) {
  assert.ok(actual, `${label}: 必须返回场景状态`);
  assert.equal(actual.overflowX, false, `${label}: 不得产生横向溢出`);
  assert.equal(actual.tokenCount, expected.length, `${label}: 胶囊数量不符`);
  for (let i = 0; i < expected.length; i += 1) {
    const token = actual.tokens.at(i);
    const exp = expected.at(i);
    assert.ok(token, `${label}: 缺少第 ${i + 1} 个胶囊`);
    assert.equal(token.kind, 'slot-ref', `${label}: 胶囊 kind 必须为 slot-ref`);
    assert.equal(token.label, exp.label, `${label}: 第 ${i + 1} 个胶囊展示标签不符`);
    assert.equal(token.materialType, exp.materialType, `${label}: 第 ${i + 1} 个胶囊素材类型不符`);
    assert.equal(token.hasImgThumb, exp.hasImgThumb, `${label}: 第 ${i + 1} 个胶囊缩略图状态不符`);
    assert.equal(token.hasIcon, exp.hasIcon, `${label}: 第 ${i + 1} 个胶囊图标状态不符`);
  }
}

function assertPopoverSurfaceAndGeometry(label, pop) {
  assert.ok(pop, `${label}: 必须返回浮层测量数据`);
  assert.equal(pop.zIndex, 2147482650, `${label}: 联想浮层 z-index 必须为 2147482650`);
  assert.equal(pop.backdropFilter, 'none', `${label}: 联想浮层不得使用 backdrop-filter`);
  assert.equal(pop.backgroundAlpha, 1, `${label}: 联想浮层背景必须 100% 不透明`);
  assert.equal(pop.opacity, 1, `${label}: 稳态浮层 opacity 必须为 1`);
  assert.equal(pop.display, 'flex', `${label}: 不得被跨插件 .omx-mention-popover grid 规则覆盖`);
  assert.equal(pop.hasMiddleDot, false, `${label}: 浮层文案不得包含中点分隔符`);
  assert.equal(pop.ariaLinked, true, `${label}: 输入框必须正确关联 listbox 与当前高亮选项`);
  assert.equal(pop.overflowX, false, `${label}: 打开候选浮层不得产生横向溢出`);
  assert.ok(pop.gapPx >= 4 && pop.gapPx <= 16, `${label}: 浮层必须紧贴 @ 光标弹出，实际 gapPx=${pop.gapPx}`);
  assert.equal(pop.thumbWidth, 32, `${label}: 缩略图宽度应为 32px，实际 ${pop.thumbWidth}`);
  assert.equal(pop.thumbHeight, 32, `${label}: 缩略图高度应为 32px，实际 ${pop.thumbHeight}`);
  for (const h of pop.optionHeights) {
    assert.ok(h >= 38 && h <= 56, `${label}: 候选行高必须紧凑 (38-56px)，实际 ${h}`);
  }
}

test('E2E: 真实 Chromium 下输入框 @ 引用自动适配、增删同步、候选浮层、原子退格与全屏 Escape 隔离 (#1672)', { timeout: 120000 }, async () => {
  const report = await runPromptAtRefBrowserQa();
  const s = report.scenarios;

  // 1. 仅 1 张图时粘贴：@Image1 变为胶囊，@Image2 与【构图】保持原文
  assertTokenSummary('pasteOneImage', s.pasteOneImage, [
    { label: '图片 1', materialType: 'image', hasImgThumb: true, hasIcon: false },
  ]);
  assert.equal(s.pasteOneImage.text, '以 图片 1 为底，融合 @Image2，保留【构图】', 'pasteOneImage: 未匹配引用与【构图】应保留原文');

  // 2. 动态新增第 2 张图：@Image2 自动晋升为胶囊（且不被中文逗号/【构图】阻塞）
  assertTokenSummary('afterAddImg2', s.afterAddImg2, [
    { label: '图片 1', materialType: 'image', hasImgThumb: true, hasIcon: false },
    { label: '图片 2', materialType: 'image', hasImgThumb: true, hasIcon: false },
  ]);
  assert.equal(s.afterAddImg2.text, '以 图片 1 为底，融合 图片 2，保留【构图】', 'afterAddImg2: 新增第 2 张图后应自动晋升');

  // 3. 动态删除第 2 张图：图片 2 降级回纯文本 @Image2
  assertTokenSummary('afterRemoveImg2', s.afterRemoveImg2, [
    { label: '图片 1', materialType: 'image', hasImgThumb: true, hasIcon: false },
  ]);
  assert.equal(s.afterRemoveImg2.text, '以 图片 1 为底，融合 @Image2，保留【构图】', 'afterRemoveImg2: 删除第 2 张图后应降级回纯文本');

  // 4. 混排图片 / 视频 / 音频：@素材1、@Video1、@音频1 各自命中对应胶囊且无残影浮层
  assertTokenSummary('mixedPills', s.mixedPills, [
    { label: '图片 1', materialType: 'image', hasImgThumb: true, hasIcon: false },
    { label: '视频 2', materialType: 'video', hasImgThumb: true, hasIcon: false },
    { label: '音频 3', materialType: 'audio', hasImgThumb: false, hasIcon: true },
  ]);
  assert.equal(s.pillsDarkMentionOpen, false, 'mixedPills: 外部重建文本后不得残留联想浮层');

  // 5. 提交编译：不得泄漏 @ref[...]，保留【分节标题】与未匹配 @Image9
  assert.equal(
    s.submittedMixed.raw,
    '参考 @素材1，动作 @Video1，配音 @音频1，保留【分节标题】与 @Image9。',
    'submittedMixed: 原始草稿应保留文本引用',
  );
  assert.equal(
    s.submittedMixed.prompt,
    '参考 图片 1，动作 视频 2，配音 音频 3，保留【分节标题】与 @Image9。',
    'submittedMixed: 提交 prompt 应编译为统一编号标签',
  );

  // 6. 邮箱不触发联想浮层，独立 @ 弹出隔离且 100% 不透明的高层级候选浮层
  assert.equal(s.emailPopoverOpen, false, '邮箱 user@image1.com 不得触发联想浮层');
  assertPopoverSurfaceAndGeometry('popoverDark', s.popoverDark);
  assert.equal(s.popoverDark.optionCount, 3, '深色候选浮层应列出 3 个素材候选');
  assert.deepEqual(s.popoverDark.roleLabels, ['', '参考视频', '配音'], '应隐藏泛化参考图角标并保留语义化角色');

  // 6b. Home / End 键盘导航
  assert.ok(s.homeEndNavigation.afterEnd.endsWith('-opt-2'), 'End 应跳转至末项');
  assert.equal(s.homeEndNavigation.afterHome, s.homeEndNavigation.initial, 'Home 应回到首项');

  // 7. 关键字筛选与回车选中插入（不误提交表单）
  assert.equal(s.filteredCount, 1, '输入 video1 应筛选出 1 项视频候选');
  assert.equal(s.afterMentionSelect.popoverOpen, false, '回车选择后应关闭联想浮层');
  assert.equal(s.afterMentionSelect.submissionsLen, s.submissionsBeforeSelect, '回车选择候选不得误触发表单提交');
  assert.equal(s.afterMentionSelect.tokenCount, 1, '选中后应插入 1 个胶囊');
  assert.equal(s.afterMentionSelect.lastTokenLabel, '视频 2', '选中项应显示视频 2');
  assert.ok(
    s.afterMentionSelect.rawPrompt.startsWith('user@image1.com @ref[') && s.afterMentionSelect.rawPrompt.includes(':1:运镜参考.mp4] '),
    `选中后底层文本应写入稳定 @ref[...] 标记，实际: ${s.afterMentionSelect.rawPrompt}`,
  );

  // 8. 原子退格：一次 Backspace 整块删除胶囊
  assert.equal(s.afterAtomicBackspace, 0, '胶囊后按 Backspace 应整块删除');

  // 8b. 浅色主题不透明表面与几何
  assertPopoverSurfaceAndGeometry('popoverLight', s.popoverLight);

  // 8c. 哈希文件名静默降噪与搜索匹配高亮恢复
  assertPopoverSurfaceAndGeometry('hashAtRest', s.hashFilenameSuppression.atRest);
  assert.deepEqual(s.hashFilenameSuppression.atRest.metaTexts, ['', 'image.png'], '静默态应隐藏哈希文件名噪声');
  assert.deepEqual(
    s.hashFilenameSuppression.onSearch.metaTexts,
    ['ce98c9ff18bd269dbb91f19e0081447c.png'],
    '搜索命中哈希关键词时应恢复展示完整文件名',
  );

  // 9. 390px 窄屏混排与展开浮层无横向溢出
  assertTokenSummary('narrowState', s.narrowState, [
    { label: '图片 1', materialType: 'image', hasImgThumb: true, hasIcon: false },
    { label: '视频 2', materialType: 'video', hasImgThumb: true, hasIcon: false },
    { label: '音频 3', materialType: 'audio', hasImgThumb: false, hasIcon: true },
  ]);
  assertPopoverSurfaceAndGeometry('narrowPopover', s.narrowPopover);

  // 10. 全屏预览底部按 Escape 仅关联想浮层，保留外层预览
  assert.ok(
    s.fullscreenEscapeIsolation.fpPopZ > s.fullscreenEscapeIsolation.fpOverlayZ,
    '联想浮层层级必须高于全屏预览层',
  );
  assert.equal(s.fullscreenEscapeIsolation.afterFpMentionEscape.mentionOpen, false, 'Escape 后联想浮层必须关闭');
  assert.equal(s.fullscreenEscapeIsolation.afterFpMentionEscape.fullscreenOpen, true, 'Escape 不得误关外层全屏预览');

  // 11. 真实 MediaViewerComposer（无打点标注）与全屏预览底部选中 @ 及末尾空格后光标稳定性回归 (#1740)
  const cc = s.composerCaret;
  assert.ok(cc, '必须返回 composerCaret 真实输入面板测量结果');

  const assertCaretAfterPill = (label, state) => {
    assert.ok(state, `${label}: 必须返回光标测量对象`);
    assert.equal(state.focused, true, `${label}: 编辑器必须保持聚焦`);
    assert.equal(state.inEditor, true, `${label}: 选区必须位于编辑器内`);
    assert.equal(state.collapsed, true, `${label}: 选区必须折叠为光标`);
    assert.equal(state.popoverOpen, false, `${label}: 选中后联想浮层必须关闭`);
    assert.equal(state.startNode, '#text(" ")', `${label}: 光标必须落在尾随空格文本节点内而非父容器缝隙`);
    assert.equal(state.startOffset, 1, `${label}: 光标必须位于尾随空格末尾`);
    assert.equal(state.hasEmptyTextChild, false, `${label}: 不得残留空 split 文本子节点`);
    assert.ok(state.clientRectsCount >= 1, `${label}: 光标必须具备非空客户端矩形`);
    assert.ok(
      typeof state.caretLeft === 'number' && typeof state.lastTokenRight === 'number' && state.caretLeft >= state.lastTokenRight,
      `${label}: 光标水平位置必须位于胶囊右侧（caretLeft=${state.caretLeft}, lastTokenRight=${state.lastTokenRight}）`,
    );
  };

  assertCaretAfterPill('clickSelect.afterSelect', cc.clickSelectAndType.afterSelect);
  assert.equal(cc.clickSelectAndType.afterSelect.textContent, '图片 1 ', '点击选中后必须保留胶囊后空格');
  assert.equal(cc.clickSelectAndType.afterType.textContent, '图片 1 穿着白裙子', '点击选中后继续输入必须落在胶囊后');
  assert.match(cc.clickSelectAndType.afterType.rawText, /\] 穿着白裙子$/, '点击选中后底层文本必须保留空格与后续文字');

  assertCaretAfterPill('textThenAtEnter.afterSelect', cc.textThenAtEnter.afterSelect);
  assert.equal(cc.textThenAtEnter.afterSelect.textContent, '请把图片 1 ', '正文后回车选中必须保留前文与尾随空格');
  assert.equal(cc.textThenAtEnter.afterType.textContent, '请把图片 1 换成红色', '正文后回车选中继续输入不得跳回句首');

  assert.equal(cc.trailingSpace.afterSpace.textContent, 'hello ', '纯文本末尾敲空格不得被裁剪');
  assert.equal(cc.trailingSpace.afterSpace.startOffset, 6, '纯文本末尾敲空格后光标必须留在末尾');
  assert.equal(cc.trailingSpace.afterWorld.textContent, 'hello world', '末尾空格后继续输入必须保持顺序');

  assert.equal(cc.atomicBackspace.afterFirstBackspace.tokenCount, 1, '首次 Backspace 仅删尾随空格，胶囊保留');
  assert.equal(cc.atomicBackspace.afterSecondBackspace.tokenCount, 0, '第二次 Backspace 原子删除整枚胶囊');

  assertCaretAfterPill('fullscreenPreview.afterSelect', cc.fullscreenPreview.afterSelect);
  assert.equal(cc.fullscreenPreview.afterSelect.textContent, '图片 1 ', '全屏预览选中 @ 后必须保留尾随空格');
  assert.equal(cc.fullscreenPreview.afterType.textContent, '图片 1 加柔光', '全屏预览选中后继续输入必须落在胶囊后');
});
