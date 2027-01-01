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

### 弹出层 JS 字符串字面量顶层逗号拆分

- 输入范围：同一条 JS 字符串字面量中同时包含带鉴别属性的 `moreMenu` 分支与裸 `moreMenu` 分支、两条分支均带鉴别属性、以及 `:is([data-match-anchor-width], [data-anchor-align="end"])` 组合写法。
- 性质：`auditJsQueries` 必须按顶层逗号逐段检查 `moreMenu` 弹出层选择器字面量，防止同串中带鉴别的兄弟分支掩盖未限定的分支，同时放行所有合法全鉴别写法。
- 属性用例：`plugins/scripts/verify-next-shell-selectors.test.mjs`
- 撤回后失败：运行 `node --test plugins/scripts/verify-next-shell-selectors.test.mjs`，内存暂存回退为对整个 `lit.text` 判定 `PORTALED_DISCRIMINATOR_RE` 后，用例 `splits portaled JS literals on top-level commas without flagging fully discriminated branches` 失败（`AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（16/16），退出码 `0`。

### CSS 模板识别剥离块注释防 JS 关键字误排除

- 输入范围：顶部 `/* ... */` 注释包含 `document.body`、`return value` 或 `left => right` 的 CSS 模板字面量，其后紧跟裸 `[class*="moreAnchor"] { left: 0; }` 规则。
- 性质：`looksLikeCssTemplate` 在检查 JS 关键字排除前须先剥离 CSS 块注释，确保合法 CSS 模板仍交由 `auditCssBlock` 检查，不因注释措辞静默漏检。
- 属性用例：`plugins/scripts/verify-next-shell-selectors.test.mjs`
- 撤回后失败：运行 `node --test plugins/scripts/verify-next-shell-selectors.test.mjs`，内存暂存移除 `looksLikeCssTemplate` 中的 `stripBlockComments(...)` 后，用例 `ignores JS-like keywords inside CSS block comments when detecting CSS templates` 失败（`AssertionError [ERR_ASSERTION]: expected violation for comment /* portaled to document.body */`），退出码 `1`。
- 恢复后通过：恢复源码后同一命令全部通过（16/16），退出码 `0`。
