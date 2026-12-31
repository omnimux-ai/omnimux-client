# Cross-Region DSH Sidebar Selector & Right-Sidebar More Tools Gates

Tracking Issue: [#1804](https://github.com/omnimux-ai/omnimux-client/issues/1804)

## 回归验证

### 跨区选择器滑窗误放行与调用边界收紧

- 输入范围：包含相邻带鉴别属性的 `moreMenu` 常量、紧邻 `isRightbarGuideMoreMenu` 的裸查询、以及紧邻 `sidebarCol` 字符串的裸 `moreAnchor` 查询的 JS 源码样本；同时涵盖多行 DOM 查询、camelCase 常量、转义引号与短常量字面量。
- 性质：`moreMenu` 仅按字面量自身判定区域鉴别标记，栏内 `moreAnchor` 等共享类名仅按括号配平的 DOM 查询参数及其紧邻的 `.find(...)` 或 `for (... of varName)` 过滤体判定，不发生跨行滑窗污染。
- 属性用例：`plugins/scripts/verify-next-shell-selectors.test.mjs`
- 撤回后失败：运行 `node --test plugins/scripts/verify-next-shell-selectors.test.mjs`，内存暂存将 `verify-next-shell-selectors.mjs` 的 `moreMenu` 字面量自身鉴别回退为邻近行窗口与 helper 名匹配后，用例 `prevents sliding-window discriminator bleed across sibling expressions and unrelated lines` 失败，退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（14/14），退出码 `0`。

### 右栏更多工具可达门禁缺失阶段页签检测

- 输入范围：`captureStageContracts` 产出的 7 个阶段注册快照，以及将 `market` 阶段 `registeredTabs` 置空的变异输入。
- 性质：`verifyGuideMoreToolsReachability` 必须校验每个阶段对应的 `target.tabId` 均出现在 `registeredTabs` 中，并在正式渠道下同时断言非 Alpha 列表非空且无 Alpha（含截断命名空间）泄漏。
- 属性用例：`plugins/scripts/live-qa.test.mjs`
- 撤回后失败：运行 `node --test plugins/scripts/live-qa.test.mjs`，内存暂存移除 `live-stage-contracts.mjs` 中 `defsByKind.has(target.tabId)` 断言后，用例 `stage selection and actual runtime discovery reject empty or unknown targets` 失败（`AssertionError [ERR_ASSERTION]: Missing expected rejection.`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（10/10），退出码 `0`。
