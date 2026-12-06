# 社媒运营工作台界面视觉减法与信息收敛规格

- **关联工单**：Issue #718
- **所属包**：`plugins/plugins/omnimux-social`
- **前置参考**：基于同仓 `dsh-ui-kit` 与宿主 `--dsw-*` 设计系统，参考多账号浏览器与内容工作台「列表优先、静默 Chrome、去卡片套娃、渐进披露」视觉预算规律实施原创精简。

## 假设

在不削弱任何既有功能与无障碍/测试契约的前提下，移除或收敛 `omnimux-social` 五个工作区中与当前高频任务无关的冗余视觉元素：

1. **顶部与计数收敛**：`Sidecar` 运行正常时以无框状态点 `.omnimux-social-status-dot` 替代刺眼绿色胶囊；账号矩阵、发布记录与风控守卫顶部的宽大 `StatBar` 指标卡条统一收敛为轻量摘要条 `.omnimux-social-summary-strip`，仅高亮非零异常项。
2. **消除嵌套卡片与正常态噪音**：
   - `AccountsMatrixTab` / `AccountCard` / `AccountTable`：隐藏空分组筛选器，将卡片/表格切换收拢为 `.omnimux-social-seg-group`；账号卡头内嵌静音平台名、正常一致态（`pass`）隐藏绿色徽标、底部 AI 授权改为紧凑内联开关并收敛为单一主次明确按钮，表格同步合并账号与平台列。
   - `RiskGuardTab`：移除账号风险网格外层冗余卡片容器（去 Card-ception），空熔断/锁压缩为单行提示，审计日志收进原生 `<details>` 渐进披露面板。
3. **发布工作台去重复**：
   - `PublishComposer`：平台胶囊默认去重边框并隐藏零账号计数；单账号下隐藏无效的全选/清空及单媒体排序箭头；账号选项去除双彩色胶囊；上传区收敛为紧凑横条并去除重复标题按钮；可见范围仅支持公开时在标签旁直接展示内联说明。
   - `PublishPreviewCard`：移除冗余「本地预览」角标与内层文字框边框，将 5 行属性表收敛为单行底部元数据汇总栏。
   - `PublishHubTab`（记录）：单任务记录不在卡片头部重复渲染状态徽标与预检按钮，任务行改用发丝分割线与等宽文本导出节点。
4. **数据分析与运行环境渐进披露**：
   - `AnalyticsTab` / `AnalyticsChartsSection` / `AnalyticsTablesSection`：单账号时隐藏多余账号下拉框；6 项指标切换改用 `.omnimux-social-seg-group`；无多日趋势时将粉丝空折线图收敛为单行首日基线提示卡；策略分布收进 `<details>` 折叠面板；表头计数改为静默数字。
   - `RuntimeEnvTab`：合并核心与引擎状态为单一主卡片，将路径、底层工具、Widevine 与 MCP 诊断收进 `<details>`「高级与诊断」，团队同步与黑白名单收进 `<details>`「团队同步与扩展」；代理池与指纹容器改为「列表优先 + 弹窗新增」（`DropdownSelect` 选择协议），移除长期占屏的多输入框横条；同步修正 `copy-lint` 标出的英文禁用词 `Unlock`。

若上述收敛落地，界面噪点与视觉层级深度显著降低，亮/暗主题与 `390px` 窄屏均可无横向溢出完整交互，且既有 102 项及新增 UX 回归测试全数通过。

## 证伪方式

1. **构建、锁文件与静态门禁**：在工作树运行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`corepack pnpm --dir plugins run verify:dsw-tokens`、`corepack pnpm --dir plugins run guard:popover`、`corepack pnpm --dir plugins run verify:stages`、`corepack pnpm --dir plugins run verify:stage-scroll`、`corepack pnpm --dir plugins run verify:product-baseline`、`corepack pnpm --dir plugins run verify:tools`、`node plugins/scripts/scan-ui-gates.mjs`（确认 `omnimux-social` 零违规）、`node plugins/scripts/verify-test-standard-declarations.mjs`、`copy-lint.mjs --kind ui-labels`（`0 FAIL`）与 `git diff --check`。
2. **单元测试与新增收敛契约测试**：运行 `corepack pnpm --filter omnimux-social test`，验证全部 102 项既有测试未削弱直接通过，以及新增 `ui-simplify.test.js` 对五个工作区视觉收敛、原生 `<details>` 折叠、代理/容器弹窗创建及开关形态的精确断言全绿。
3. **真实构建产物 Chrome 验收**：使用无头 Chromium 加载当前构建产出的 `lib/client.js` 与 DSH 真实 `base.css`/`design-platform.css`，分别在 `1440×900` 暗色、亮色（含打开 `DropdownSelect` 与 `AddProxyModal`）及 `390×844` 窄屏下截图并人工逐张核验，确认 `scrollWidth <= clientWidth`、零控制台错误且无裁切或对比度异常。
