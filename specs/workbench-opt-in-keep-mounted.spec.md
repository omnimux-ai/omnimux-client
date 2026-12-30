# Workbench opt-in `keepMounted` for OmniMux native sidebar tabs

Tracking issue: #1577

## 假设

- 默认将 OmniMux 封装的原生右侧栏标签 `keepMounted` 由 `true` 改为 `false`（按需显式传 `keepMounted: true`），可在用户切走标签后卸载隐藏的 React 子树，释放 DOM、画布、视频解码与内存占用。
- 仅 `omnimux-clip:studio` 因交互式本地导出会在 React 卸载时取消进行中的任务（见 `plugins/plugins/omnimux-clip/src/client/openreel/web/services/export-runner.ts`），需要显式声明 `keepMounted: true`；其余 11 个插件标签在卸载后再次挂载均可安全恢复核心状态。
- `native-tab-registry.js` 中的 `NativeTabOverlayStore` 生命周期绑定到宿主 `tab.signal` 而非 React 组件挂载态，因此 `keepMounted: false` 下标签标题与 `meta` 在卸载与重新挂载之间仍能保持一致。

## 证伪方式

- 检查 `registerNativeWorkbenchTab` 单测断言：默认及显式 `keepMounted: false` 注册出的定义均为 `keepMounted: false`，仅显式 `keepMounted: true` 为 `true`。
- 检查 `omnimux-clip:studio` 注册契约：明确声明 `single: true` 且 `keepMounted: true`。
- 验证 `NativeTabOverlayStore` 在组件卸载与重新挂载期间保持标题与 `meta`，直到 `tab.signal` 中止后清理。
- 验证 `omnimux-workflow:app` 在卸载再重新挂载同一 `tabId` 后保留标量表单草稿及 `localStorage` 任务记录，并正常释放对象 URL。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：改变 `plugins/packages/client-shared` 共享注册器 `registerNativeWorkbenchTab` 的 `keepMounted` 默认语义（跨 9 个插件包共 12 个标签页），不可改动 `app/deepseek-harness/` 子模块，并须确保进行中的视频交互导出与资产云端保存不因切页被取消。

### 对标 1：DSH `ui-sidebar-right` 原生标签保活契约

- 来源：仓内只读上游子模块 `app/deepseek-harness/packages/client/ui-sidebar-right`
- 固定版本：`app/deepseek-harness` 当前 `PROVENANCE.json` 固定提交
- 证据引用：`app/deepseek-harness/packages/client/ui-sidebar-right/src/client/shell/SidebarRight.tsx:180`、`session-view.ts:90`、`service.ts:104,654`、`tab-registry.ts:88`
- 证据等级：source-read
- 许可证核验：仓内已固定依赖上游包，未复制代码或资产
- 借鉴点：宿主自身严格采用 `definition.keepMounted === true` 默认关闭保活，仅当扩展明确要求时才保持隐藏树常驻，未启用保活的标签在切走或会话视图释放时自动回收。
- 不采用及原因：不修改上游 `ui-sidebar-right` 或强制绕过 `isContentTab(tab)` 对文档标签的宿主策略，所有改动严格收敛在 `plugins/` 扩展层。
- 反面样本或已知限制：若封装层反向把默认值写成 `descriptor.keepMounted !== false`，会让所有业务插件在不知情的情况下长期驻留内存并叠加渲染开销。

### 对标 2：VS Code WebviewPanel `retainContextWhenHidden` 与 Chromium 标签回收机制

- 来源：`microsoft/vscode` Webview API 官方文档（`WebviewPanelOptions.retainContextWhenHidden`）与 Chromium Tab Discarding 设计文档
- 固定版本：核查日期 2026-12-30（VS Code Webview API 现行规范）
- 证据引用：`retainContextWhenHidden?: boolean`（默认 `false`），官方明确指出该选项存在显著内存开销，仅应用于无法廉价序列化/重建的运行态视图。
- 证据等级：official-doc
- 许可证核验：仅参考公开 API 设计原则，未复制代码或资产
- 借鉴点：默认卸载隐藏标签，以显式状态持久化（草稿缓存、任务本地存储）替代常驻 DOM 节点，仅对确有不可中断运行态的编辑场景按需开启保活。
- 不采用及原因：不引入全局 LRU 隐藏实例池，以免复杂化各插件生命周期与多会话隔离边界，保持宿主 `ui-sidebar-right` 单一真源。
- 反面样本或已知限制：若某个标签把不可中断的导出或上传循环绑定在组件局部 state 上而不显式保活或外置到服务层，切走标签会导致任务中断。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（维持默认 `keepMounted: true`，逐个插件补 `keepMounted: false`） | 改动表面看起来局部、旧单测无需更新 | 新增插件标签仍会默认常驻内存，持续回退资源占用目标 | 后续新增任意插件忘记显式传 `false` 即重新造成多页常驻内存泄漏 | 放弃 |
| 方案 B（默认改为 `keepMounted: false`，仅对确需保活的 `omnimux-clip:studio` 显式传 `keepMounted: true`，并将 `omnimux-assets:library` 云端保存上提到模块级存储） | 与宿主 `ui-sidebar-right` 及 VS Code 语义完全对齐，新增插件默认节省资源，11 个现有插件页即刻卸载释放，进行中的云端保存不随切页中断 | 必须核验其余标签卸载与重挂载恢复安全性，并更新共享契约文档与单测 | `omnimux-clip:studio` 交互式导出会在卸载时触发 `cancel()`（已显式 `keepMounted: true` 保护）；`omnimux-assets:library` 原 `useCloudSave` 在卸载时中断保存（已上提到模块级存储保护）；`omnimux-workflow:app` 依赖标量草稿缓存、`localStorage` 任务记录与 `omnimux-app-tasks-updated` 事件刷新；`omnimux-social:hub` 交互式扫码/设备登录弹窗在切页卸载时停止客户端轮询（内测标签可接受边界，重开后需重新查看） | 采用 |

### 证伪条件与最小验证

- 推翻条件：任一默认 `keepMounted: false` 的插件标签在切走再切回时出现无法恢复的崩溃、白屏卡死、或导致进行中的后台任务被静默取消。
- 最小实验：翻转 `native-tab-registry.js` 默认值并对 `omnimux-clip:studio` 显式保活，先跑 `client-shared`、`omnimux-clip`、`omnimux-workflow` 单测与插件加载验证，再跑 Worktree Web QA 与 `AppTab` 卸载重挂载回归测试，核验 15 个插件均正常加载与恢复。
- 原创与许可证声明：本规格与全部改动为原创实现，未复制第三方代码或视觉资产。

## 旧标准变更

- `plugins/packages/client-shared/test/native-tab-registry.test.mjs` :: `registerNativeWorkbenchTab registers exact kind, omnimux-tab implId, body/title bridges, and idempotent disposer`

## 回归验证

### 资产库切页卸载中断云端保存

- 输入范围：在 `omnimux-assets:library` 发起进行中的云端保存后卸载视图（模拟默认 `keepMounted: false` 切走标签），等待异步保存完成后重新挂载；以及显式调用 `cancel(asset)`。
- 性质：组件卸载不得中止进行中的云端保存，重新挂载后立即可见已保存态，仅显式 `cancel(asset)` 可静默中止。
- 属性用例：`plugins/plugins/omnimux-assets/src/client/batch2-p1-regressions.test.js`
- 撤回后失败：在内存临时恢复卸载即 `controller.abort()` 并运行 `node --test plugins/plugins/omnimux-assets/src/client/batch2-p1-regressions.test.js`，命中 `AssertionError [ERR_ASSERTION]: unmount must not abort in-flight cloud save`。
- 恢复后通过：恢复模块级 `cloudSaveStore` 后重跑同一命令，6/6 全部通过，退出码为 0。

### 应用标签重挂载后不响应旧轮询写盘更新

- 输入范围：`AppTab` 通过真实上传按钮触发 `refImage` 创建 Object URL，卸载（模拟 `keepMounted: false` 切页）后重新挂载同一 `tabId`，随后旧轮询闭包以 `isMounted: false` 调用 `patchTaskRecordForApp` 将任务更新为 `completed`。
- 性质：卸载时精确释放已创建的 Object URL，重挂载后保留标量表单草稿，且在 `writeCachedTasks` 落盘后通过 `omnimux-app-tasks-updated` 事件即时刷新页面任务状态为「生成成功」。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/projects/app-tab-unmount-remount.e2e.test.mjs`
- 撤回后失败：在内存临时移除 `omnimux-app-tasks-updated` 事件派发并运行 `node --import ./plugins/plugins/omnimux-workflow/test-setup.mjs --test plugins/plugins/omnimux-workflow/src/client/projects/app-tab-unmount-remount.e2e.test.mjs`，命中 `AssertionError [ERR_ASSERTION]: The input did not match the regular expression /生成成功/`。
- 恢复后通过：恢复事件派发后重跑同一命令，1/1 通过，退出码为 0。
