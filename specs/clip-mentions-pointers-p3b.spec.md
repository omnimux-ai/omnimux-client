# Issue #643 Clip Structured `@` Mentions & Frozen Editor Pointers Spec (P3-B)

## 背景与目标

用户与 Clip Agent 协作精剪时，在输入框指代「开场那段」「主轨」「当前播放头」或「入出点」常遇到两个问题：
1. 纯文本描述容易与时间轴真实 ID、片段和位置脱钩，导致 Agent 重新猜测甚至误改错误目标。
2. 用户点击发送后继续拖动播放头或更改选区，在请求抵达宿主或 `agent/pre-step` 刷新视口时发生状态漂移，模型看到的是发送后的新位置而非发送瞬间的目标位置。

P3-B（关联 `#643`）在同一 Composer 输入链路交付两项能力：
- **结构化 `@` 实体提及**：在 `@` 菜单（仅当当前会话存在就绪 Clip 编辑器时出现）展示活跃剪辑指针（`@选区`、`@出入点`、`@播放头`）与时间轴实体（片段、素材、轨道、标记）。用户气泡保持可读短名，模型经 `<ui_context>` 收到精确 `mentionedClipEntities` 载荷。
- **锁定指针与发送瞬间冻结**：`ClipContextChip` 支持展示实时播放头、入出点与选区标签，提供「锁定指针 / 恢复跟随」开关与快捷插入胶囊；点击发送瞬间自动为本轮冻结编辑指针并直推视口快照，首个 `refreshId` 回执送达宿主后单轮冻结自动释放。

## 契约边界

- 插件隔离：`omnimux-clip` 与 `omnimux` 仅经 `window.__omnimuxWorkbench` 通信，禁止跨插件运行时直接导入。
- 工具预算：`omnimux-clip` 已注册工具总数维持 18 个不变，不新增工具。
- 隐私与安全：`mentionCatalog` 与 `clipContextFromEnvelope` 严格剔除本地路径、`file:`、`blob:`、`url` 及原始二进制字段，禁止通过 DOM 或 `<ui_context>` 泄露本机路径。
- 文案与视觉规范：零中点字符（U+00B7），零未交付能力文案，产品样式仅消费 `--dsw-alias-*` 与 `--dsw-specific-*` 语义 Token。

## 交互状态矩阵

- 无活跃 Clip 编辑器：`@` 菜单返回空候选、`ClipContextChip` 不渲染。
- 未锁定实时跟随：拖动时间轴或更改选区/入出点，`ClipContextChip` 实时刷新；点击指针胶囊插入结构化 `@` 引用。
- 用户手动锁定指针：切换为「已锁定 / 恢复跟随」，拖动时间轴不再改写芯片读数与发送快照，直到用户取消锁定或关闭芯片。
- 点击发送后立即拖动：发送桥捕获单轮冻结快照（含 `frozen: true`、`frozenAt` 与已解析 `mentionedClipEntities`）并立即触发 `pushViewport()`，使 `agent/pre-step` 精确拿到发送瞬间指针；下一次自然轮次自动恢复实时读取。

## 验收与门禁

- 先行交付高保真 HTML 演示并在无头 Chrome 下完成暗色桌面、亮色桌面（含 `@` 浮层打开态与锁定态）、390px 窄屏多场景实拍审阅。
- 全量单测与集成测试：`omnimux`、`omnimux-clip`、`clip-composer-context.test.mjs`，含发送后拖动防漂移端到端验证与双向证伪回归测试。
- 静态门禁与元数据：`build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`verify:dsw-tokens`、`verify:plugin-load`、`auto-qa-gate.mjs --diff`。
