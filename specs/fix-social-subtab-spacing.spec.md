# 发布子标签栏与面板纵向间距修复

## 假设

在 `plugins/plugins/omnimux-social/src/client/SocialStage.jsx` 中，`PublishHubTab` 包裹在 `.omnimux-social-tab-panel` 容器内，但 `plugins/plugins/omnimux-social/src/client/styles.js` 仅声明了 `.omnimux-social-tab-panel[data-active="false"] { display: none; }`，缺失基础纵向 Flex 布局与 `gap` 规则，导致「内容日历 / 撰写内容 / 发布记录」胶囊按钮栏与下方工具栏、发布账号卡片及列表间纵向间距坍缩为 `0px`，而 `.omnimux-social-sched-banner` 上残留的补偿性 `margin-bottom: 10px` 在恢复面板间距后会造成双倍留白；同时 `.omnimux-social-content` 桌面端 `padding-top: 14px` 偏离 `DESIGN.md` 的 `4/8px` 间距网格。

在 `.omnimux-social-tab-panel` 补齐 `display: flex; flex-direction: column; gap: 16px; min-width: 0;`（`@media (max-width: 820px)` 下 `gap: 12px`），将 `.omnimux-social-content` 桌面端 `padding` 调整为 `16px 20px 28px`，并移除 `.omnimux-social-sched-banner` 上的 `margin-bottom: 10px`，即可在桌面端形成按钮栏上下对称 `16px`、窄屏对称 `12px` 的统一纵向间距，且不影响非激活面板隐藏与粘性侧栏定位。

## 证伪方式

在 `plugins/plugins/omnimux-social/src/client/publish-subtab-spacing.e2e.test.js` 中使用真实样式表与 Chrome DOM 探针测量 `1280px` 与 `390px`、深浅双主题下 `calendar`、`compose`、`records` 三个子视图的 `getBoundingClientRect()` 纵向间距、横向溢出及非激活态隐藏状态；同时在真实浏览器中渲染并目视核对亮暗双主题和 `390px` 窄屏截图，并运行 `omnimux-social` 全量测试（含 `tabs-sticky-clipping.e2e.test.js`）与相关 UI 门禁。若任一视图出现上下间距不对称（桌面偏离 `16px` 或窄屏偏离 `12px`）、`.omnimux-social-sched-banner` 出现双倍间距、出现横向溢出、`tabs-sticky-clipping.e2e.test.js` 失败或非激活面板未隐藏，即证伪上述假设。

## 免调研声明

本改动属于 L1 单插件 CSS 布局缺陷修复，严格沿用仓库根目录 `DESIGN.md` 第 6.1 节 `4/8px` 间距标尺及仓内兄弟容器 `.omnimux-social-accounts-space`（`gap: 12px`）、`.omnimux-social-auto-wrap`（`gap: 16px`）、`.omnimux-ttsel-tab-panel`（`gap: 14px`）与 `.omx-bot-tab-panel`（`gap: 12px`）既有模式，不涉及新架构、新依赖或公共契约变更。

## 回归验证

### 发布子标签栏与面板纵向间距

- 输入范围：`omnimux-social` 发布工作区（`calendar`、`compose`、`records` 三个子视图）在 `1280px` 与 `390px` 视口、深浅双主题下的 `.omnimux-social-tab-panel`（含激活与 `data-active="false"` 非激活态）、`.omnimux-social-pub-subbar` 与 `.omnimux-social-sched-banner`
- 性质：激活态面板采用纵向 Flex 布局，桌面端上下与子元素间纵向间距统一为 `16px`，`<= 820px` 窄屏统一为 `12px`，`.omnimux-social-sched-banner` 的 `margin-bottom` 为 `0px`，无横向溢出且非激活面板保持 `display: none`、`height: 0`
- 属性用例：`plugins/plugins/omnimux-social/src/client/publish-subtab-spacing.e2e.test.js`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-social/src/client/publish-subtab-spacing.e2e.test.js`，内存逐项独立撤回 4 个约束均退出码 1：① 移除 `.omnimux-social-tab-panel` 基础规则报 `pub-gap-1280-dark-calendar: active panel must use flex layout`（`'block' !== 'flex'`）；② 将 `.omnimux-social-content` 的 `padding-top` 退回 `14px` 报 `pub-gap-1280-dark-calendar: top spacing above subbar must be 16px`；③ 将 `@media (max-width: 820px)` 规则移回基础规则之前报 `pub-gap-390-dark-calendar: panel rowGap must be 12px`；④ 恢复 `.omnimux-social-sched-banner` 的 `margin-bottom: 10px` 报 `pub-gap-1280-dark-records: schedule banner must not carry compensating bottom margin`
- 恢复后通过：恢复 `styles.js` 后运行同一命令，2/2 全部通过（`1280px` 与 `390px` × 深浅主题 × 3 子视图共 12 组场景全部命中，含桌面端 `compose` 滚动时粘性侧栏 `top: 65px` 与间隙 `>= 12px`、真实 `.omnimux-social-pagination` 间距校验），且 `inspectTestAuthoring` 判定 `allowed: true`、`unattributedAssertions: 0`（两条静态标题用例分别归因 15 条与 13 条断言），退出码为 0

兄弟路径排查：已核查同插件及兄弟插件的同类标签页容器，均已具备显式纵向 Flex/Grid 与 `gap` 声明，无同类遗漏：`.omnimux-social-accounts-space`（`gap: 12px`）、`.omnimux-social-auto-wrap`（`gap: 16px`）、`.omnimux-social-analytics-wrap`（`gap: 14px`）、`.omnimux-social-device-drawer-body`（`gap: 12px`）、`.omnimux-social-kv-list`（`gap: 6px`）、`.omnimux-ttsel-tab-panel`（`gap: 14px`）与 `.omx-bot-tab-panel`（`gap: 12px`）。
