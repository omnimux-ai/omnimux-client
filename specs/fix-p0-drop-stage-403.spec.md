# 桌面拖放暂存媒体 403 修复与写入屏障

## 假设

Golden E2E `core-preview-stages.spec.ts` 在 `stageProductImage()` 通过 CDP `Input.dispatchDragEvent` 模拟拖放图片后，稳定在 `POST /omnimux/products/media/stage` 返回 HTTP `403 path-denied`（#1878）。实测定位两项独立问题：

1. **测试夹具提前移除 `dragover` 拦截**：`core-preview-stages.spec.ts` 为捕获阶段 `dragover` 监听设置了 `{ once: true }`。Chromium 在执行 `drop` 前会再触发一次 `dragover`，第二次 `dragover` 未被测试监听拦截，落入 `omnimux` 的冒泡阶段兜底监听 `onSilentOver` 并被写入 `dropEffect = 'none'`，导致 Chromium 取消 `drop` 事件，`preload-app.ts` 与主进程均未收到拖放路径。
2. **真实桌面拖放缺少登记写入屏障**：`preload-app.ts` 使用单向异步 `ipcRenderer.send`，主进程 `ipc-protocol.ts` 在 `ipcMain.on(DESKTOP_FILE_DROP_CHANNEL)` 中异步触发 `selectedFilesReporter()(paths)` 且不阻塞后续写请求。由于渲染进程 IPC 与自定义协议 `dsh-app://` 经由不同通道，拖放回调若立即发起 `POST`/`PUT`，可能在 Host 完成 `rememberSelectedFiles(paths)` 确认前到达 Host 并触发 `403 path-denied`。

本修复包含最小改动：

1. `core-preview-stages.spec.ts`：移除 `dragover` 与 `drop` 临时监听的 `{ once: true }`，改用 `AbortController` 在 `finally` 回收，并断言 `drop` 事件实际触发；保留 `event.stopPropagation()` 以维持与真实页面处理顺序的一致性。
2. `preload-app.ts`：将拖放登记改为 `ipcRenderer.sendSync(DESKTOP_FILE_DROP_CHANNEL, documentId, paths)`；主进程零磁盘 I/O，仅同步校验并登记内存队列后立即返回 `event.returnValue`。
3. `ipc-protocol.ts`：维护按 `documentId` 作用域隔离的 `pendingDropSelections`，在 `protocol.handle('dsh-app')` 转发非 `GET`/`HEAD` 请求前等待当前文档尚未完成的拖放登记确认；支持 `request.signal` 中止退出、Host 消失后重检返回 `503`、以及旧文档残留条目清理；登记失败时不吞错阻塞，交由 Host 按未授权路径 fail-closed 返回 `403`。

## 回归验证

### 产品媒体拖放测试取消 drop 事件

- 输入范围：已登录隔离桌面窗口打开画布后，通过 CDP `Input.dispatchDragEvent` 在左侧边栏坐标 `(10, 10)` 依次派发 `dragEnter`、`dragOver`、`drop`，携带项目目录内真实 PNG 路径并保留捕获阶段 `stopPropagation()`。
- 性质：整个拖放序列内的多次 `dragover` 均应阻止默认行为且不被冒泡兜底改为 `dropEffect = 'none'`；`drop` 必须实际触发，随后 `preload-app.ts` 上报路径并使 `POST /omnimux/products/media/stage` 返回 `2xx` 且生成受管副本路径。
- 属性用例：`app/dsh-desktop-next/e2e/golden/core-preview-stages.spec.ts`
- 撤回后失败：在修复前 `HEAD` 运行 `OMNIMUX_E2E_BACKGROUND=hidden corepack yarn workspace dsh-desktop-next e2e:golden e2e/golden/core-preview-stages.spec.ts`，诊断探针确认 `dragenter` 与 `dragover` 命中 `ASIDE` 后无 `drop` 事件，连续两次均在 `POST /omnimux/products/media/stage` 返回 HTTP `403`（`{"error":"path-denied","message":"select the local files again before staging"}`），退出码 `1`。
- 恢复后通过：移除 `{ once: true }` 并补齐 `AbortController` 回收与 `drop` 触发断言后，同一命令连续运行两次全部通过（Run 1 `34.60s`，Run 2 `53.12s`），退出码均为 `0`。

### 桌面拖放登记缺少写入屏障

- 输入范围：活跃文档有效拖放、Host 异步延迟确认、Host 确认拒绝、文档切换后的旧残留登记、请求 `AbortSignal` 中止、等待期间 Host 失效、以及未信任发送方/非法路径/退出中拖放。
- 性质：有效拖放在主进程同步返回 `event.returnValue = true` 并入队登记；同文档后续非 `GET`/`HEAD` 请求在登记完成前不得调用 `forwardWebRequest`，而 `GET` 读取不阻塞；登记失败或中止时解除等待且不泄漏集合项；Host 失效返回 `503`；非法或未信任拖放返回 `event.returnValue = false` 且不触发 `selectedFilesReporter`。
- 属性用例：`app/dsh-desktop-next/tests/ipc-protocol-drop.spec.ts`
- 撤回后失败：将 `app/dsh-desktop-next/src/main/ipc-protocol.ts` 临时还原至 `HEAD` 后运行 `corepack yarn workspace dsh-desktop-next test tests/ipc-protocol-drop.spec.ts`，退出码 `1`（4/4 失败：`returnValue` 为 `undefined`，且 `POST` 在登记未完成前即调用 `forwardWebRequest`，预期 `1` 次实际 `2` 次）。
- 恢复后通过：恢复 `ipc-protocol.ts` 后运行同一命令，4/4 通过，退出码 `0`。

- **兄弟路径排查**：原生文件选择器通道 `DESKTOP_FILE_PICKER_CHANNEL` 已在返回结果前 `await reportSelectedFiles?.(result.paths)`；`platformView.bootstrap` 与 `omniMuxWebView.bootstrap` 已采用主进程零 I/O 的 `sendSync` 握手模式；本次 `preload-app.ts` 同步断言已在 `app/dsh-desktop-next/tests/preload-app.spec.ts` 同步更新并通过；`omnimux`、`omnimux-products`、`omnimux-assets`、`omnimux-workflow`、`omnimux-clip`、`omnimux-video` 源码未修改。另排查发现 `omnimux-products` 的 `CoverDropzone` 与 `omnimux-assets` 的 `AddAssetDialog` 在客户端 `onDrop` 中读取 `file.path` 而非 `__DSH_HOST_PATHS__.pathFor(file)`，不在本 PR 范围内，已单独记录供后续跟进。
