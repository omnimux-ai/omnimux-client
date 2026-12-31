# 常用提示词快捷栏与命令浮层（对接本地提示词文件）

> 关联工单：#1712

## 假设

1. 将常用提示词按分类存放在 `omnimux-assets` 本地「提示词（`knowledge`）」分类下的受管文件夹资产中，每条提示词保存为独立的 `.md` 纯文本文件（轻量 `quick-prompts.json` 仅保存置顶、排序、悬浮栏显隐开关及文件映射），可在资产库中直接浏览、编辑正文与保留版本历史，且与已合入的本地分类改造 `#1706` 零迁移无缝衔接。
2. 对话输入框上方挂载 `conversation.input.dock` 悬浮置顶提示词条、底栏右侧挂载 `conversation.input.right` 触发按钮并支持 `Alt+P` / `Option+P` 唤起实体不透明 L2 命令浮层，可在不修改只读上游 `deepseek-harness` 源码的前提下实现与标杆一致的快速点击、搜索、分类筛选、键盘导航（`↑`/`↓`/`Enter`/`1~9`/`Esc`）及内联增删改排序。
3. 在命令浮层内提供兼容常见结构的 JSON 导入/导出入口（支持 `{ version, ui, items }` 与纯数组，导入支持合并与覆盖），通过单次批量分类确保与受控并发写盘，可支持数百条提示词的一次性迁入。
4. 常用提示词 HTTP 路由 `/omnimux/assets/quick-prompts` 需返回用户编写的原始文本内容（可能包含 `access_token` 或 `sk-` 等编程术语），单独采用受 `hostRequestRejection` 与 `assertLocalWrite` 保护的 `rawJson` 响应路径可避免常规 JSON 密钥正则误杀编程提示词正文，同时不削弱既有资产路由的 `sendJson` 密钥守卫。
5. 通过聚合式 Agent 工具 `assets_quick_prompts`（与 HTTP 路由共享同一个 `quickPromptsStore`，列表默认返回摘要、`delete` 与覆盖式 `import` 强制要求 `confirm: true`），满足双面同源交付且控制上下文预算。

## 证伪方式

1. 存储与双向同步反证：若首次加载未自动在 `type: 'knowledge'` 下创建分类文件夹资产与 4 条独立 `.md` 文件、或修改/重命名/跨分类移动未同步更新对应 `.md` 与清理空目录、或通过 `library.writeTextFile` 修改 `.md` 后 `quickPrompts.load()` 未读到新内容、或在文件夹内手动新增 `.md` 未被发现，即证伪假设 1。
2. 交互与浮层安全反证：若置顶条未通过原生 `inputActions.insertText` 插入光标处、若浮层包含 `backdrop-filter` 模糊透底或引用未定义令牌、若在 `390px` 窄屏出现横向溢出或截断、或若 `Alt+P` / `1~9` / `↑↓` / `Enter` / `Esc` 任一键位失效，即证伪假设 2。
3. 迁移与安全边界反证：若包含 500 条提示词的 JSON 批量导入超时或丢失字段、若恶意标题/分类（如 `../escape`、`/etc/passwd`、NUL 字节）能逃逸受管文件夹目录、或若含 `access_token` / `sk-demo123` 文本的提示词被误判返回 500，即证伪假设 3 或假设 4。
4. 双面契约反证：若 `assets_quick_prompts` 缺失 `verify:tools` / `plugin-route-tool-parity.json` / 领域白名单登记、或 `delete` / 覆盖 `import` 缺少 `confirm: true` 守卫而仍执行写入，即证伪假设 5。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `omnimux-assets` 内新增常用提示词存储（`quick-prompts.json` + 本地 `knowledge` 文件夹资产与独立 `.md` 文件）、`/omnimux/assets/quick-prompts` 路由、`assets_quick_prompts` 工具、以及挂载于 `conversation.input.dock` / `conversation.input.right` 的前端置顶条与命令浮层；严禁改动上游 `deepseek-harness` 源码或既有 `sendJson` 密钥守卫。

### 对标 1：danny-avila/LibreChat

- 来源：danny-avila/LibreChat
- 固定版本：1587bdc6226d5f812e98844c5f25fcec46e3d11a (2026-12-29)
- 证据引用：https://github.com/danny-avila/LibreChat/blob/1587bdc6226d5f812e98844c5f25fcec46e3d11a/packages/api/src/prompts/service.ts
- 证据等级：source-read
- 许可证核验：MIT，仅借鉴提示词分组管理与参数校验分层设计，未复制第三方代码或资产。
- 借鉴点：将分组校验、内容检查与数据持久化收敛在独立的领域 Service 中，前端浮层与后台接口共用同一份读写与导入逻辑。
- 不采用及原因：不引入多租户 ACL 权限矩阵和 Langfuse 远端同步层，本功能面向单机桌面创作工作台，本地资产库文件为唯一真源。
- 反面样本或已知限制：数据库驱动的提示词集合对用户不透明，无法直接在本地文件管理器或资产库文本编辑器中逐条打开查看与做版本对比。

### 对标 2：continuedev/continue

- 来源：continuedev/continue
- 固定版本：5522c6f44ca0ac3528b37244818fbfa39b5af470 (2026-07-21)
- 证据引用：https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/promptFiles/getPromptFiles.ts
- 证据等级：source-read
- 许可证核验：Apache-2.0，仅借鉴按目录扫描 `.md` 独立提示词文件的模型，未复制第三方代码或资产。
- 借鉴点：每条提示词保存为独立 `.md` 纯文本文件，读取时容忍目录动态增删文件，天然兼容用户手工编辑和外部版本管理。
- 不采用及原因：不采用其将异常吞入 `console.error` 返回空数组的做法，也不在每次加载时扫描整仓；本实现严格收敛到受管 `quick-prompts:group:*` 文件夹并保留明确错误信息。
- 反面样本或已知限制：纯文件扫描本身不保存「置顶状态」「手动排序顺序」与「悬浮栏显隐开关」，因此必须配套轻量 `quick-prompts.json` 侧边索引承载这些纯 UI 元数据。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅写单一私有 `prompts.json` 文件） | 实现最简单，无需创建资产库文件夹与同步逻辑 | 无法在资产库本地「提示词」分类中按文件夹浏览、用文本编辑器修改或查看版本历史，违背用户存储要求 | 用户在资产库里新增或编辑提示词文件时，对话框快捷栏完全无感知 | 放弃 |
| 方案 B（推荐方案：资产库 `knowledge` 分类文件夹 + 独立 `.md` 文件 + 轻量 `quick-prompts.json` 索引 + 导入导出 JSON） | 同时满足 1:1 快捷交互、资产库按分类文件化管理、正文可版本回溯与 500+ 条 JSON 迁移；与 `#1706` 零迁移兼容 | 需要维护索引与 `.md` 文件的双向对账、跨分类移动清理空目录以及文件名消毒防逃逸 | 外部直接改名 `.md` 时按新文件重新发现并丢失原置顶标记，属文件型索引可接受边界 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `assets_quick_prompts` 触发工具预算门禁失败、若 500 条批量导入耗时不可接受或破坏 `library.json` 一致性、或若原生 `conversation.input.dock` / `conversation.input.right` 挂载破坏既有输入框宽度或密度单测。
- 最小实验：先通过 `store.test.js` 验证首次种子建档、增改移删双向同步、500 条批量导入导出及路径逃逸拦截，再通过 `ego-browser` 实测深浅双主题、`390px` 窄屏、JSON 导入导出与资产库文件联动。
- 原创与许可证声明：全部实现均为本仓原创代码，未复制第三方源码或视觉资产。

## 回归验证

### 事件总线双参数订阅与错误恢复

- 输入范围：携带真实双参数 `subscribe(type, cb)` 契约的 `window.__omnimuxHubEvents` 事件总线，以及首次加载抛出 `network-down` 与变更请求抛出 `offline-test` 的场景。
- 性质：客户端须以 `subscribe('omnimux:assets:changed', cb)` 订阅事件，并在加载失败时渲染可重试的 `role="alert"` 错误态、在变更失败时捕获异常并展示错误提示。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js`
- 撤回后失败：在基线提交 `692d053ef` 上以真实 `installHubEventsGlobal` 双参数契约调用 `subscribe(onHubEvent)` 会抛出 `TypeError: event subscriber must be a function`，且 `QuickPromptsPopover` 未渲染 `state.error` 导致加载失败显示空列表。
- 恢复后通过：在当前修复提交上运行 `node --test --test-force-exit plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js`，4 项全部通过（退出码 0）。

### 合并导入重名复用、大小写重命名与异常分组防护

- 输入范围：合并导入时同批将旧条目 `Alpha` 改名为 `Beta` 并新增另一条 `Alpha`；macOS APFS 大小写不敏感目录将 `api` 改名为 `API`；分组名为 `__proto__`、标题或分组含 NUL 字节，以及存在畸形百分比编码的 `source` 资产。
- 性质：合并导入与大小写重命名不得误删刚写入的 `.md` 文件，`__proto__` 分组须安全持久化，NUL 字节输入须被拒绝，畸形 `source` 不得阻断其余提示词加载。
- 属性用例：`plugins/plugins/omnimux-assets/src/quick-prompts/store.test.js`
- 撤回后失败：在基线提交 `692d053ef` 上复现，合并导入重名复用后重载丢失 `qp-new-alpha`（`load total: 5` 对比 `import total: 6`），大小写重命名后重载 `still exists: false`，`__proto__` 分组未写入索引键。
- 恢复后通过：在当前修复提交上运行 `node --test plugins/plugins/omnimux-assets/src/quick-prompts/store.test.js`，6 项全部通过（退出码 0）。

### HTTP 删除与覆盖导入确认守卫

- 输入范围：向 `POST /omnimux/assets/quick-prompts` 发送缺省 `confirm` 的 `action: 'delete'` 与 `action: 'import', mode: 'replace'` 请求，以及携带 `confirm: true` 的删除请求。
- 性质：缺少 `confirm: true` 时必须拒绝并返回 400 `confirmation-required`，携带 `confirm: true` 时正常执行。
- 属性用例：`plugins/plugins/omnimux-assets/src/http-routes.test.js`
- 撤回后失败：在基线提交 `692d053ef` 上 `http-routes.js` 的 `delete` 与 `replace` 分支未校验 `body.confirm`，缺省确认仍直接执行写入。
- 恢复后通过：在当前修复提交上运行 `node --test plugins/plugins/omnimux-assets/src/http-routes.test.js`，含 `confirmation-required` 拒止与放行断言在内全部通过（退出码 0）。
