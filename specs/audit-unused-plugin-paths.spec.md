# 移除四组没有在用的客户端入口

## 假设

角色工作台已切换到现行图标和媒体读取路径。工作台上下文通过独立注入器交付，编辑器保留用户原文。剪辑由探索和画布入口承载。私有共享包有四个没有跨包使用者的导出和一个孤立图标文件。

## 证伪方式

查调用点、模块导出、构建和测试夹具。任一仍有动态装载、包外消费者、数据迁移责任或授权职责的实现均保留。验证角色资源路径和格式仍受检查，用户输入保持原文且上下文只注入一次，剪辑入口可打开，保留的预设和精选技能可用。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：限定在工作区私有包未消费的四个子路径与三个插件内部不可达实现。保留子路径对应的实际数据、内部实现、所有在用的组件和工具协议。

### 对标 1：TypeScript

- 来源：microsoft/TypeScript
- 固定版本：v6.0.3
- 证据引用：已安装发行版 lib/typescript.js 的 loadModuleFromExports 与 loadModuleFromExportsOrImports
- 证据等级：source-read
- 许可证核验：发行包 LICENSE.txt 为 Apache-2.0，只核对模块解析逻辑。
- 借鉴点：分开检查包子路径、声明文件与内部相对导入。删去对外别名不意味着底层实现可删。
- 不采用及原因：仅靠编译器无法覆盖运行脚本、纯 JavaScript 和配置中的动态入口。
- 反面样本或已知限制：直接使用相对路径的测试可以通过，而消费者仍可能依赖包导出。

### 对标 2：esbuild

- 来源：evanw/esbuild
- 固定版本：v0.25.12
- 证据引用：已安装发行版 lib/main.d.ts 的 treeShaking、metafile 与 sideEffects 声明
- 证据等级：source-read
- 许可证核验：发行包 LICENSE.md 为 MIT，只参考构建与依赖验证方法。
- 借鉴点：检查实际客户端构建使用的入口和保留的导出，对可能被自动裁剪的图标补充产物对照。
- 不采用及原因：打包器只能说明该入口的可达范围，不能代替宿主装载与产品路径验证。
- 反面样本或已知限制：已被构建器裁剪的代码删除后体积可能完全不变，不能据此宣称启动性能改善。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 只清理图标 | 旧空回调和旧侧栏测试仍引导调用者 | 新增功能可能接到无实际消费者的旧路径 | 放弃 |
| 方案 B（推荐方案） | 逐组核验后删除，改由现行路径承担测试 | 需核对动态装载与负向行为 | 外部发布的包、受支持的旧数据或真实权限检查均不能套用 | 采用 |

### 证伪条件与最小验证

- 推翻条件：合法导入失败、编辑器被改写、剪辑页缺席、媒体校验改变，或共享包实际消费者依赖待删入口。
- 最小实验：先核对完整跟踪树和包声明，再对照构建并执行组件、上下文、媒体和工作台相关测试。
- 原创与许可证声明：仅移除本仓未使用入口、更新验证，不引入外部实现或资产。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/client/sidebar-entry.test.js` :: `clip sidebar store forwards to hub createSidebarStore and never claims product stage`
  - 理由：独立侧栏已退役，转发器不在剪辑的注册链上。
  - 新期望与证据：workbench-seat.test.js 核对正式入口注册原生剪辑标签，不占用产品舞台。
- `plugins/plugins/omnimux-clip/src/client/sidebar-entry.test.js` :: `clip sidebar store is a no-op when workbench factory is missing`
  - 理由：侧栏工厂缺失的静默分支只存在于退役的转发器中。
  - 新期望与证据：正式入口不再依赖该转发器，剪辑工作台的单实例与保活断言保留。
- `plugins/plugins/omnimux-clip/src/client/workbench-seat.test.js` :: `sidebar entry uses the workbench store, not the product stage`
  - 理由：旧断言直接读取不参与入口注册的两个文件。
  - 新期望与证据：直接检查注册函数、单一剪辑页、保活和不抢占其他面板。
- `plugins/plugins/omnimux/src/client/composer-envelope.test.js` :: `Composer Envelope`
  - 理由：已无实际输入框监听，用户原文与上下文由正式发送链分开交付。
  - 新期望与证据：clean-submit-flow.e2e.test.mjs 检查回车发送、草稿和历史消息展示。
- `plugins/plugins/omnimux/src/client/composer-envelope.test.js` :: `attachComposerEnvelope does not tamper with contenteditable user text`
  - 理由：对无操作的辅助函数断言不能验证实际发送行为。
  - 新期望与证据：e2e-synergy.test.js 改验实际注入前后的用户原文和独立上下文消息。
- `plugins/plugins/omnimux/src/client/composer-envelope.test.js` :: `setComposerValue sets value and triggers event on textarea`
  - 理由：旧写入辅助函数没有调用方，正式输入链不再需要模拟写入后触发事件。
  - 新期望与证据：保留实际编辑器的发送流程测试，验证输入未受污染。
- `plugins/plugins/omnimux/src/client/composer-envelope.test.js` :: `setComposerValue supports contenteditable div`
  - 理由：直接改写可编辑节点已退出发送路径。
  - 新期望与证据：通过现有 clean-submit-flow.e2e.test.mjs 验证可编辑节点发送与旧消息兼容。
- `plugins/plugins/omnimux/src/test-support/test-discovery.test.js` :: `includes every current source test and the previously omitted contracts`
  - 理由：测试发现样本中保留了退役输入框用例的文件名。
  - 新期望与证据：改为核对工作台注入器测试被发现，其他类别不变。
- `plugins/plugins/omnimux/src/workbench/e2e-synergy.test.js` :: `verifies full cycle: context capture -> tool execution -> RPC bridge -> event invalidation`
  - 理由：测试此前在实际消息链之外单独检查一个空回调。
  - 新期望与证据：用实际 pre-step 返回值断言用户消息内容、来源与独立上下文，保留后续工具调用和视口切换。
