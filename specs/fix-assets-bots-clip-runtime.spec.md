# 修复资产工具无损输出、机器人客户端节点包含检查与剪辑流背压监听泄漏

关联 Issue：#1644。

## 假设

1. 网关公共资产目录快照允许条目省略可选字段 `aliases` 与 `default_variant`；在 `gateway-catalog.js` 直接赋值这两个键会生成值为 `undefined` 的自有属性，且 `omnimux-assets` 的 8 个工具返回值未统一经 `sanitizeLosslessJson` 清洗，触发宿主严格无损 JSON 校验报错。
2. 机器人客户端（`omnimux-bots/src/client/`）的 `pointerleave`、`dragleave`、`blur`、`pointerdown` 与焦点判断直接调用 DOM `.contains(target)`；当 `relatedTarget`、`target` 或 `activeElement` 为 `window`、自定义 `EventTarget`、`null` 或非 Node 对象时，浏览器抛出 `TypeError: Failed to execute 'contains' on 'Node'`。
3. `omnimux-clip` 的 `materializeOpenStream` 在每次背压等待时注册 `out.once('error', reject)`，但 `drain` 触发后未解绑该 `error` 监听；多块媒体文件连续触发背压超过 10 次时会触发 `MaxListenersExceededWarning` 并累积错误监听。

## 证伪方式

1. 构造省略 `aliases` 与 `default_variant` 的网关目录缓存快照并调用 `assets_search`（以及全部 8 个 `omnimux-assets` 工具），递归校验返回树中不存在值为 `undefined` 的自有属性、非有限数值、`-0` 或非纯对象。
2. 在真实 JSDOM 中先断言原生 `outer.contains(window)` 抛出 `TypeError`，再对 `containsNode` 施加 `window`、`EventTarget`、普通对象、`null`、`undefined`、原始类型与嵌套 DOM 树（seed `20261230`）验证永不抛错且与原生包含关系一致；并在渲染后的 `BotTree` 上派发 `relatedTarget = window` 的 `pointerleave` 与 `dragleave`。
3. 使用低水位 `Writable` 与真实 `createWriteStream`（30 × 64 KiB）经 `waitForWritableDrain` 与 `resolveAuthorizedMediaFile` 连续写入多块背压数据，监听 `process.on('warning')`，并分别测试 `error`、`close` 与 `AbortSignal` 中止路径，断言每步结束后 `drain`/`error`/`close` 监听器计数全部归零且无 `MaxListenersExceededWarning`。

## 回归验证

### 素材库工具输出非无损 JSON 校验失败

- 输入范围：包含省略 `aliases`、`default_variant` 的网关缓存快照矩阵（4 种有无组合，逐项断言自有属性存在性）以及全部 8 个 `omnimux-assets` 工具（含 `assets_cloud_save`）的本地与云端返回路径。
- 性质：所有工具返回对象均满足无损 JSON 约束，不存在值为 `undefined` 的自有属性，且缺省可选字段不出现在返回条目中。
- 属性用例：`plugins/plugins/omnimux-assets/src/tools.test.js`
- 撤回后失败：仅恢复 `origin/main` 的 `gateway-catalog.js` 与 `index.js` 后运行 `node --test plugins/plugins/omnimux-assets/src/tools.test.js`，退出码 1，`assets_search` 网关用例与矩阵用例均报 `$.cloud_assets[0].default_variant: undefined-property, $.cloud_assets[0].aliases: undefined-property`。
- 恢复后通过：同一命令退出码 0，7 项通过、0 项失败（1 项因独立环境缺少宿主 `dsh-tools` 保持原有 skip）。

### 机器人侧边栏非 Node 目标触发 contains 异常

- 输入范围：JSDOM 中的 `window`、`EventTarget`、伪造 `{ nodeType: 1 }` 对象、`null`、`undefined`、基础类型、分离节点、兄弟节点、跨 realm `Document` 容器与 `adoptNode` 节点、深度 1 至 5 的嵌套 DOM 树（seed `20261230`），以及渲染后的 `BotTree` `BotRow`（`div[data-row-kind="bot"] > .omx-bot-line`）悬停卡片打开后的冒泡 `pointerout` 与行/表头 `dragleave` 事件。
- 性质：`containsNode` 与 `trapDialogFocus` 在任意非 Node 目标上均返回安全布尔结果且不抛错，在真实同 realm 与跨 realm Node 目标上与原生 DOM 包含关系一致。
- 属性用例：`plugins/plugins/omnimux-bots/src/client/a11y-helpers.test.js`
- 撤回后失败：保留导出签名并将 `containsNode` 函数体撤回为裸 `container.contains(target)` 后运行 `node --test plugins/plugins/omnimux-bots/src/client/a11y-helpers.test.js`，退出码 1，4 项用例均抛 `TypeError: Failed to execute 'contains' on 'Node': parameter 1 is not of type 'Node'.`（二轮加固后 `BotTree` 用例精确命中 `div[data-row-kind="bot"]` 的 `pointerout`/`dragleave`）。
- 恢复后通过：同一命令退出码 0，4/4 项全部通过。

### 剪辑媒体流背压等待泄漏 error 监听

- 输入范围：40 块连续背压写入、1 至 50 块随机长度属性用例（seed `20261230`）、背压期间与预先触发的 `error`/`close`/`AbortSignal`/已结束/已销毁流路径、携带活跃 `AbortSignal` 的 20 块连续背压写入，以及经真实 `createWriteStream` 的 30 × 64 KiB `resolveAuthorizedMediaFile` 端到端物化。
- 性质：每次背压等待结算（正常 drain 或异常/关闭/中止）后，`drain`、`error`、`close` 与 `abort` 监听全部解绑，不产生 `MaxListenersExceededWarning`，输出字节与 SHA-256 摘要完全一致。
- 属性用例：`plugins/plugins/omnimux-clip/src/media/resolveToolMedia.test.js`
- 撤回后失败：保留导出签名并将 `waitForWritableDrain` 函数体撤回为原内联 `once('drain', resolve); once('error', reject)` 后运行 `node --test plugins/plugins/omnimux-clip/src/media/resolveToolMedia.test.js`，退出码 1，断言捕获 `error listener leaked after chunk 0` 及 `MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 error listeners added to [WriteStream]. MaxListeners is 10.`。
- 恢复后通过：同一命令退出码 0，5/5 项全部通过。

## 兄弟路径排查

- **`omnimux-assets` 全部注册工具**：已逐一检查并包裹 `assets_list`（4 个 scope）、`assets_search`、`assets_cloud_save`、`assets_get`、`assets_create`（新建与 artifact 提升两分支）、`assets_update`、`assets_delete`、`assets_upload` 共 8 个工具的返回值。
- **`omnimux-bots/src/client/` 全部 DOM `.contains` 调用**：共清查 15 个文件（`a11y-helpers.js`、`tree.jsx`、`BotAgentPicker.jsx`、`BotSidebarOptionsMenu.jsx`、`MemoryPanel.jsx`、`BotProjectPopover.jsx`、`SidebarContextMenu.jsx`、`MentionInput.jsx`、`BotAvatarPopover.jsx`、`TaskHeaderBar.jsx`、`PermissionPicker.jsx`、`AttentionInbox.jsx`、`GroupChatView.jsx`、`GroupReplyPicker.jsx`、`RoomMentionTrigger.jsx`），全部替换为 `containsNode(...)`（不改动 `classList.contains`），无遗留裸 DOM `.contains` / `?.contains?.` 调用。
- **全仓其他 `.once('drain', ...)` EventEmitter 兄弟实现**：逐一核对全部 7 处（`omnimux-inspiration/src/index.js`、`omnimux-video/src/engine/ffmpeg.js`、`omnimux-video/src/engine/remote-media.js`、`omnimux-social/src/engine/installer.js`、`omnimux-social/src/engine/progress-hub.js`、`omnimux-social/src/devices/iphone-control-ipc.js`、`omnimux-clip/src/live/headlessEdit.js`），均已有成对 `off`/`cleanup` 解绑逻辑，无同类泄漏。
- **既有 `node:events` `once(..., 'drain')` 后续关注项（本 PR 未改动）**：`omnimux-clip/src/motion/ffmpegPipe.js:694` 使用 `Promise.race([once(child.stdin, 'drain'), done])`（`done` 先结算时败方监听可能滞留），`omnimux-clip/src/http/routes.js:170,1313` 使用 `await once(..., 'drain')`（缺少 `close`/`signal` 中止守卫），留待后续独立工单收口。
