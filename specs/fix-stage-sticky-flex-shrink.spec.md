# 修复一级页 `.omx-stage-sticky` 与 `dsh-ui-kit` Toolbar 的纵向 Flex 收缩裁切问题

- 追踪 Issue：[#917](https://github.com/omnimux-ai/omnimux-client/issues/917)
- 覆盖范围：`plugins/scripts/verify-stage-scroll-contract.mjs`、`plugins/packages/dsh-ui-kit`（`Toolbar.module.css`）、7 个登记一级页（`omnimux-assets`、`omnimux-market`、`omnimux-inspiration`、`omnimux-tiktok-selection`、`omnimux-social`、`omnimux-workflow`、`omnimux-influencer`）与 `omnimux-products` 样式表，以及 `omnimux-social` 顶栏与粘性侧栏偏移

## 假设

1. 在纵向 Flex 滚动容器（`.omx-stage-scroll` + `display: flex; flex-direction: column`）中，带 `overflow-x: auto`（隐式将 `overflow-y` 提升为 `auto`）或 `overflow: hidden` 且缺少 `flex-shrink: 0` 的吸顶栏，会在内容高度超出视口时先于滚动条发生纵向压缩，从而裁切底部激活指示线或工具栏高度，并制造隐式纵向滚动。
2. 将 `flex-shrink: 0` 纳入一级页滚动归属契约真源 `CANONICAL_STICKY` 与 `dsh-ui-kit` `Toolbar.module.css` `.bar`（并同步全部一级页声明），同时在 `omnimux-social` 中去掉 `.omnimux-social-tabs-wrap` 多余底边距（`padding: 6px 20px 0` / 窄屏 `6px 12px 0`）、显式设置 `overflow-y: hidden`，并将 `.omnimux-social-pub-accounts-rail` 吸顶偏移从 `56px` 调整为 `65px`，即可在任意内容高度下保持顶栏固定 `51px`、零指示线裁切、零隐式纵向滚动且侧栏吸顶不压边。

## 证伪方式

1. 构造跨越视口高度阈值的内容（`300px`、`560px`、`700px`、`1200px`），覆盖宽/窄视口（`1280px` / `390px`）与亮/暗双主题，使用 `style-dom-probe.mjs` 在真实无头 Chromium 中测量 `.omnimux-social-tabs-wrap`、`.omnimux-ttsel-tabs-wrap` 与 `.dshUk-Toolbar-bar` 的 `getComputedStyle`、`getBoundingClientRect()`、`scrollHeight`、`clientHeight` 与 `<Tabs>` `.indicator` 边界；若仍发生压缩、裁切或隐式滚动，则假设被证伪。
2. 分别撤回三处核心修复（`omnimux-social` 样式、`Toolbar.module.css`、`verify-stage-scroll-contract.mjs`），验证回归用例与门禁测试均按预期失败并报错定位到对应业务断言，恢复后全部通过。

## 兄弟路径排查

- 已全面排查全仓 7 个登记一级页（`omnimux-assets`、`omnimux-market`、`omnimux-inspiration`、`omnimux-tiktok-selection`、`omnimux-social`、`omnimux-workflow`、`omnimux-influencer`）与 `omnimux-products` 的 `.omx-stage-sticky` 声明：均已统一同步补齐 `flex-shrink: 0`。
- 同构兄弟路径 `omnimux-tiktok-selection` 的 `.omnimux-ttsel-tabs-wrap.omx-stage-sticky` 同样挂于纵向 Flex 滚动容器中且自身未写 `flex: none`，本次通过提升契约 `CANONICAL_STICKY` 一并消除其引入 `overflow-x: auto` 后的塌陷隐患，并在几何 E2E 测试中一并覆盖。
- `dsh-ui-kit` 的 `Toolbar.module.css` `.bar`（`FilterBar` 底层容器）同样缺少 `flex-shrink: 0` 且带 `overflow: hidden`，本次在共享组件库统一修复并加测。
- `omnimux-bots` 的 `.omx-bot-tabs-wrap` 位于 `display: block` 的 `.omx-bot-inspector` 内部且已有 `overflow-y: hidden`，不受纵向 Flex 压缩影响；`dsh-ui-kit` 的 `PageHeader.module.css` 已声明 `flex: none`。

## 回归验证

### `omnimux-social` 顶栏纵向 Flex 收缩裁切激活指示线与粘性侧栏偏移

- 输入范围：在 1280px 与 390px 宽度、暗色与亮色双主题下，向 `.omnimux-social-stage-body.omx-stage-scroll` 注入高度跨越视口阈值的作品表单（300px、560px、700px、1200px）及粘性侧栏 `.omnimux-social-pub-accounts-rail`（并测试滚动至 320px 后）。
- 性质：`.omnimux-social-tabs-wrap` 在任意内容高度下保持 `flex-shrink: 0`、`overflow-y: hidden` 与恒定 `51px` 高度，不出现垂直滚动溢出且 `<Tabs variant="underline">` 底部 `2px` 激活指示线完整贴底可见；滚动吸顶时左侧账号栏保持 `top: 65px` 且与顶栏之间至少保留 `12px` 间距；同构兄弟路径 `omnimux-tiktok-selection` 即使开启 `overflow-x: auto` 也不收缩裁切。
- 属性用例：`plugins/plugins/omnimux-social/src/client/tabs-sticky-clipping.e2e.test.js`
- 撤回后失败：撤回 `plugins/plugins/omnimux-social/src/client/styles.js` 的 `.omx-stage-sticky` `flex-shrink: 0;`、`.omnimux-social-tabs-wrap` 底边距收口/纵向溢出抑制及侧栏 `top: 65px` 后运行 `node --test plugins/plugins/omnimux-social/src/client/tabs-sticky-clipping.e2e.test.js`，`case-1280-dark-700` 与 `case-390-dark-560` 在第 161 行均报 `AssertionError [ERR_ASSERTION]: active underline indicator clipped`（`false !== true`），2 项失败、退出码 `1`。
- 恢复后通过：恢复修复后重跑同一命令，3 项用例（1280px、390px 及 `omnimux-tiktok-selection` 兄弟路径）全部通过，退出码 `0`。

### `dsh-ui-kit` `Toolbar` 在纵向 Flex 滚动容器中被压缩

- 输入范围：在 1280px 与 390px 宽度、暗色与亮色双主题下，将 `.dshUk-Toolbar-bar`（直接挂入与置于 `.omx-stage-sticky` 内两种场景）嵌入高度 480px 的纵向 Flex 滚动容器，并传入 200px、700px、1400px 三档内容高度。
- 性质：`.dshUk-Toolbar-bar` 在所有内容高度与主题下均保持 `flex-shrink: 0` 与 `48px` 高度（不退缩至 `min-height: 44px`），且内部 `<Tabs>` 激活指示线不被裁切。
- 属性用例：`plugins/packages/dsh-ui-kit/src/toolbar/Toolbar.layout.e2e.test.js`
- 撤回后失败：撤回 `plugins/packages/dsh-ui-kit/src/toolbar/Toolbar.module.css` 中 `.bar` 的 `flex-shrink: 0;` 后运行 `node --test plugins/packages/dsh-ui-kit/src/toolbar/Toolbar.layout.e2e.test.js`，`tb-1280-dark-700-direct` 与 `tb-390-dark-700-direct` 在第 130 行均报 `AssertionError [ERR_ASSERTION]: Toolbar .bar height must stay 48px (got 44)`（`44 !== 48`），2 项失败、退出码 `1`。
- 恢复后通过：恢复修复后重跑同一命令，2 项用例全部通过，退出码 `0`。

### 一级页 `.omx-stage-sticky` 契约缺少 `flex-shrink: 0` 守卫

- 输入范围：构造沿用旧四行声明（缺少 `flex-shrink: 0`）的隔离插件样式夹具与页面源码，以及本仓全部 7 个登记一级页插件样式表。
- 性质：`verifyStageScrollContract` 必须强制要求 `.omx-stage-sticky` 包含 `flex-shrink: 0`，缺少时返回 `ok === false` 并报告 `声明与契约不一致`。
- 属性用例：`plugins/scripts/verify-stage-scroll-contract.test.mjs`
- 撤回后失败：撤回 `plugins/scripts/verify-stage-scroll-contract.mjs` 中 `CANONICAL_STICKY` 末尾的 `flex-shrink:0;` 后运行 `node --test plugins/scripts/verify-stage-scroll-contract.test.mjs`，第 158 行反向对照用例报 `AssertionError [ERR_ASSERTION]: 缺少 flex-shrink: 0 必须失败`（`true !== false`）且全仓契约校验报告 7 个一级页声明与旧契约不一致，2 项失败、退出码 `1`。
- 恢复后通过：恢复修复后重跑同一命令，7 项用例全部通过，退出码 `0`。
