# 隐式工具域解锁补充上下文回执

关联 Issue：[#1077](https://github.com/omnimux-ai/omnimux-client/issues/1077)（跟进 PR `#1080` 实机验收中发现的模型自述归因偏差）。

## 问题与改动

- 在 `toolUpdate === undefined` 的 Responses 路由下，DSH `projectToolUpdates()` 会移除 `developer/message` 中的 `tool-addition` 块并将最新全量工具直接写回请求顶层 `tools` 数组。
- 显式调用 `omnimux_activate_tools` 会通过工具返回体携带 `newlyActivated` 与 `addedTools`，但隐式触发路径（`skill` 与 `workbench_open_tab`）只在只读 `tools/result` 中解除 `restrict`，模型在下一步无法从上下文记录中区分新解锁工具是否由本步动作触发。
- 本次改动：
  1. 在 [activation.js](../plugins/plugins/omnimux/src/tools/activation.js) 通过 `tools/post-execute` 先委托下游 `next()`，仅在 `decision.kind === 'accept'`、`!result.isError`、`!exec.signal?.aborted`、`workbench_open_tab` 的生效结果 `applied !== false`、且存在尚未激活的托管领域及已注册工具时，附加一条深冻结非用户 `UserMessage`（`source.kind: 'omnimux-tool-activation'`、`source.form: 'notice'`、`source.summary` 限长 `120` 字符的单行摘要，配单行 `<system-reminder>` 回执）；回执仅列出实际新增了已注册工具的领域；真实 `restrict` 解禁继续保留在权威 `tools/result`。
  2. 在 [domains.js](../plugins/plugins/omnimux/src/tools/domains.js) 的 `omnimux:tool-domains` 提示词目录开头补明 `workbench_open_tab` 与 `skill` 会自动激活对应领域并记录简短回执，同时保持整段字符数严格低于 `2000`（实测 `1796` 字符）。
- 兄弟路径排查：
  - `skill` 与 `workbench_open_tab`：均经本次 `tools/post-execute` 统一覆盖；共用 `resolveImplicitToolDomains()` 与 `listManagedToolsForDomains()`。
  - `omnimux_activate_tools`：自身返回体已携带显式 `newlyActivated` / `addedTools`，不重复追加。
  - `session/event`（斜杠技能 / `@` 引用）与 `onViewportUpdate`（面板切换）：发生在请求构建前或会话外部事件，不在工具流水线内，保持既有行为。

## 回归验证

### 隐式工具域解锁缺少上下文回执

- 输入范围：代表性已映射技能（`omnimux-social-data`、`products-physical-import`、`clip-craft`、`workflow-director-analyze`、`ad-creative`、大小写及空白填充技能名）、已映射工作台页签（`omnimux-assets:library`、`omnimux-social:workbench`、`omnimux-workflow:library`、`omnimux-market:plaza`、`omnimux-clip:studio`）、重叠领域连续触发、重复触发、部分领域无已注册工具、超 `120` 字符摘要截断，以及下游 `block`、工具报错、`exec.signal.aborted`、`applied: false`（原值与后置替换，含携带 `content`）、`content` / `value` 互斥透传、非 `omni-agent` 预设、`omnimux_activate_tools` 与零已注册工具边界。
- 性质：仅在首次真正解锁新领域工具、下游接受且未中止时附加唯一一条深冻结 `source.kind !== 'user'`、`source.form === 'notice'` 且含 `<= 120` 字符 `source.summary` 的 `<system-reminder>` 回执，精确列出实际新增工具的领域与工具数，在 `tools/post-execute` 返回后至 `tools/result` 触发前不提前解除 `restrict`，不覆写 `content`/`value` 互斥契约，不重复提示已激活领域。
- 属性用例：`plugins/plugins/omnimux/src/tools/activation.test.js`
- 撤回后失败：分别在工作树临时撤回 `tools/post-execute` 监听、`source.summary` 字段及 `exec.signal?.aborted` 检查后运行 `node --test plugins/plugins/omnimux/src/tools/activation.test.js`，依次报 `undefined !== 1`（`first skill(omnimux-social-data) must attach 1 notice`）、`'undefined' !== 'string'`（缺少 `source.summary`）及中止后仍附加 `additionalContexts` 失败（退出码均为 `1`）。
- 恢复后通过：恢复代码后运行同一命令 `node --test plugins/plugins/omnimux/src/tools/activation.test.js`，全部 `7/7` 通过（退出码 `0`）。

## 免调研声明

本变更为 PR `#1080` 按需工具激活机制的定向小范围修复，直接复用宿主 DSH 既有 `tools/post-execute` `additionalContexts` 契约与 `ui-chat` 对 `source.kind !== 'user'`、`source.form: 'notice'` 的内置折叠渲染分类，无新架构选型、无新增依赖且不涉及跨插件公共协议变更。
