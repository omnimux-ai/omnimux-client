# OmniMux Bots

启用内测插件后，首页左侧的 Bots 与项目并列。项目区域复用原生工作区树。点 Bot 名打开主对话，点任务名打开独立的 DSH 对话。在对话标题栏打开「Bot 详情」可以查看任务和分段，续开或结束空闲的任务。续开时使用新的 Session，已结束的分段仍可打开阅读。两段的聊天上下文分别由原生 Session 提供。

## 装载

在独立 OmniMux 测试配置中同时启用 `omnimux` 和 `omnimux-bots`。后者是 [beta 档](../../../app/config/plugin-tiers.json)，通过自身的 [Cordis patch](cordis.patch.yml) 装载。侧栏组合固定到 OmniMux 当前捆绑的 DSH `0.2.3-alpha.2` 源提交 `4b399c3`。运行时的发布信息或工作区插槽结构不匹配时，宿主继续渲染自带工作区树。

## 会话与任务

[Host 领域服务](src/host/index.js)通过 StorageDomain 持久化 Bot、任务、分段和请求回执。新建 Bot 时选择已登记的目录。Host 按该目录创建独立 Session 并保存实际 Session ID，项目的新建会话仍按工作区成员查找可复用草稿。Hub 根据归属索引投影项目列表，并由有权限的桌面或浏览器窗口通过 [HTTP](../omnimux/src/host/bot-http.js) 读取变更。

任务的原生执行、模型选择、提问和审批由 DSH 提供。Bot 主会话的 Agent 可调用 `omnimux_bot_start_task` 委派任务。工具和新建任务界面调用同一个状态服务。Bot 身份、提示词和任务说明进入原生交互链路，任务输出留在对应会话中。

DS Bot v0.4.3 的 [线程源码](src/vendor/threads.js) 负责 `foreground:<botId>` 和 `task:<taskId>` 的解析与分段切换，按其 [Apache-2.0 许可](src/vendor/LICENSE) 和 [NOTICE](src/vendor/NOTICE) 分发。Host 的逻辑地址投递通过 `expectedSessionId` 固定原始收件方。对于回执中断的请求，使用同一请求 ID 检查原始 Session 的持久化记录。未确认时返回 `unknown-delivery`，避免再次唤醒或重定向到其他 Session。

已结束的 Session 在原生编辑器中只读。Host 在模型执行前拦截已关闭或已续开的旧 Session。直调 DSH 的原生入队接口仍可能得到入队回执，任务逻辑地址接口会拒绝新的陈旧送达。

## 验证

```sh
corepack pnpm --filter omnimux-bots build
corepack pnpm --filter omnimux-bots test
node ui-demo/bots-projects/build.mjs --verify-vendor
```

[实施规格与验收项](../../../specs/bots-projects-demo.spec.md)
