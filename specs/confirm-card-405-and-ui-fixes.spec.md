# 规格：确认卡片 405 前缀路由、窄屏溢出滚动与精选模板移除联动修复

## 背景与目标

桌面端真实界面验收与 B2 单图链路排查暴露出三项阻塞或影响核心交互体验的缺陷：

1. **P0 — 确认卡片提交与取消接口返回 HTTP 405**：`creative-brief-http.js` 与 `interactive-confirm-http.js` 将 `kind: 'prefix'` 路由注册为带尾部斜杠的 `'/omnimux/creative-briefs/'` 与 `'/omnimux/approvals/'`。DSH `WebServer` 按 `pathname === prefix || pathname.startsWith(prefix + '/')` 匹配前缀，尾部斜杠导致双斜杠失配，使 `POST /omnimux/creative-briefs/:id/resolve` 与 `POST /omnimux/approvals/:id/resolve` 落入静态资源处理器并返回 `HTTP 405 (Allow: GET, HEAD)`。全仓 19 个文件 22 处 `kind: 'prefix'` 注册排查确认仅此两处存在尾部斜杠。
2. **P1 — 创作提问确认卡在 390px 窄屏横向裁切且高度无上限**：`.omx-cq-card` 缺少 `box-sizing: border-box`、`min-width: 0`、宽度约束与内部滚动体，导致在 `390×844` 视口下右缘超出屏幕且整卡高达 1349.5px，顶部标题与前两个选项被推出可视区。同级审批卡片按 `.omx-approval-card[data-omnimux-composer-card="approval"]` 精确限定作用域并补齐容器尺寸与最大高度防护，避免影响 `omnimux-bots` 复用的同名 `.omx-approval-card` 样式。
3. **P1 — 精选模板附件移除后未同步撤回未修改的自动预填提示词**：从托盘点击移除按钮时仅调用 `store.removeAttachment`，未派发 `LIBRARY_STAGE_PROMPT_EVENT`（`mode: 'remove'`），导致未改动的自动预填文本残留；同时 `SessionGuide` 的 `dockedItem` 未随外部移除释放，再次点击同卡片会被误判为反悔收起。

## 假设

假设去掉 `BRIEFS_PREFIX` 与 `APPROVALS_PREFIX` 尾部斜杠即可完整匹配 DSH `WebServer` 分段前缀规则而不影响 `/pending` 精确路由；假设将 `.omx-cq-grid`、素材区与补充文本框包裹进可滚动 `.omx-cq-body` 并保持头尾 `flex: none` 可在桌面与窄屏下同时保留标题、选项与主操作可见；假设以 `metadata.autoPrompt`（及模板/精选应用的 `metadata.prompt` 回退）记录随附件自动写入的未修改文本，并在仍有其他附件共享同一 `autoPrompt` 时保留文本，即可安全撤回未改动预填而不误删用户编辑。

## 证伪方式

若出现以下任一情况即证伪上述假设：1) 按 DSH `WebServer` 分段前缀匹配规则派发 `POST /omnimux/creative-briefs/:id/resolve` 或 `POST /omnimux/approvals/:id/resolve` 仍无法命中或返回 405；2) 创作确认卡在 `390×844` 窄屏下仍有横向裁切或无法滚动访问顶部选项与底部按钮；3) 移除未修改的精选模板附件后输入框仍残留自动预填文本，或用户修改/另行添加文字后被误删。

## 免调研声明

本次仅针对三项已定位缺陷执行最小局部修复：对齐既有 DSH `WebServer` 前缀契约（去掉两处尾斜杠）、在既有创作/审批确认卡内补齐容器盒模型约束与内部滚动体、复用既有 `LIBRARY_STAGE_PROMPT_EVENT` 事件打通托盘移除与提示词撤回联动；不新增第三方依赖、不修改公开协议或跨插件服务名、不改变设计系统 Token，无需额外开源对标调研。

## 旧标准变更

- `plugins/plugins/omnimux/src/auth/http-routes.test.js` :: `apply mounts auth routes when webServer arrives through inject`
  原断言要求注册表字符串为 `'prefix:/omnimux/creative-briefs/'` 与 `'prefix:/omnimux/approvals/'`，恰恰固化了导致 DSH `WebServer` 失配返回 405 的尾斜杠缺陷；更新为无尾斜杠前缀并新增全量 `kind === 'prefix'` 禁尾斜杠校验。
- `plugins/plugins/omnimux-assets/src/asset-hub/featured-card-click.e2e.test.js` :: `E2E: 非空白活跃对话中点击「精选」应用卡与模板卡挂入输入框附件托盘、写入提示词并支持双向取消同步`
  原测试在第 3 步点击托盘移除按钮后未同步撤回 `appPrompt2`，从而在第 4 步断言草稿仍保留 `appPrompt2\ntplPrompt`；与本次 P1 需求修复（托盘移除未改动模板附件须同步撤回对应自动预填提示词）直接冲突，更新为第 3 步即断言撤回 `appPrompt2`、第 4 步仅余 `tplPrompt`。

## 回归验证

### 缺陷 1：creative-brief-http 前缀尾斜杠导致 resolve 返回 405

- 输入范围：使用与 DSH `WebServer` 一致的分段前缀匹配器（`pathname === r.path || pathname.startsWith(r.path + '/')`），覆盖全量 `kind: 'prefix'` 禁尾斜杠断言、`GET /omnimux/creative-briefs/pending` 精确路由、`POST /omnimux/creative-briefs/:id/resolve` 的 `cancelled: false`（`submitted`）与 `cancelled: true`（`cancelled`）双路径。
- 性质：`registerCreativeBriefRoutes` 注册的 prefix 路由不得带尾部斜杠，并在 DSH 分段前缀语义下将提交与取消请求稳定路由至 HTTP 200。
- 属性用例：`plugins/plugins/omnimux/src/tools/creative-brief.test.js`
- 撤回后失败：将 `plugins/plugins/omnimux/src/tools/creative-brief-http.js` 回退至 `origin/main` 后运行 `node --test plugins/plugins/omnimux/src/tools/creative-brief.test.js`，新增用例失败（`AssertionError [ERR_ASSERTION]: prefix route must not end with '/': /omnimux/creative-briefs/`，`pass 7, fail 1`）。
- 恢复后通过：恢复修复后重跑 `creative-brief.test.js`，8/8 全部通过（exit 0）。

### 缺陷 2：interactive-confirm-http 前缀尾斜杠导致 approvals resolve 返回 405

- 输入范围：使用与 DSH `WebServer` 一致的分段前缀匹配器，覆盖全量 `kind: 'prefix'` 禁尾斜杠断言、触发 `omnimux_publish_create` 待审批项后经 `POST /omnimux/approvals/:id/resolve` 提交 `{ decision: 'allow' }` 并核验宿主守卫放行。
- 性质：`registerInteractiveConfirmRoutes` 注册的 prefix 路由不得带尾部斜杠，并在 DSH 分段前缀语义下完成审批决断并返回 HTTP 200。
- 属性用例：`plugins/plugins/omnimux/src/tools/interactive-confirm.test.js`
- 撤回后失败：将 `plugins/plugins/omnimux/src/tools/interactive-confirm-http.js` 回退至 `origin/main` 后运行 `node --test plugins/plugins/omnimux/src/tools/interactive-confirm.test.js`，新增用例失败（`AssertionError [ERR_ASSERTION]: prefix route must not end with '/': /omnimux/approvals/`，`pass 3, fail 1`）。
- 恢复后通过：恢复修复后重跑 `interactive-confirm.test.js`，4/4 全部通过（exit 0）。

### 缺陷 3：CreativeQuestionComposer 与审批卡片缺少窄屏约束与内部滚动体

- 输入范围：渲染包含 3 个带预览图选项、素材区与自定义补充框的 `CreativeQuestionComposer`，核验 `.omx-cq-head`、`.omx-cq-body`、`.omx-cq-footer` DOM 层级，并校验 `styles.js` 中 `.omx-cq-card`、`.omx-cq-body`、`.omx-cq-head`、`.omx-cq-footer` 与作用域限定的 `.omx-approval-card[data-omnimux-composer-card="approval"]` 的 `box-sizing`、`min-width: 0`、`max-width`、`max-height`、`overflow-y: auto`、`padding: 2px` 与 `flex: none` 规则，同时断言裸 `.omx-approval-card` 不含 `margin:` 与 `max-height:`。
- 性质：确认卡片在窄屏下不得撑破容器宽边界，选项区可在受限最大高度内独立滚动且头尾保持固定可见。
- 属性用例：`plugins/plugins/omnimux/src/client/creative-question/creative-question.e2e.test.js`
- 撤回后失败：将 `CreativeQuestionComposer.jsx` 与 `styles.js` 回退至 `origin/main` 后运行 `node --test plugins/plugins/omnimux/src/client/creative-question/creative-question.e2e.test.js`，新增用例失败（`AssertionError [ERR_ASSERTION]` 缺少 `.omx-cq-body` 包装，`pass 2, fail 1`）。
- 恢复后通过：恢复修复后重跑 `creative-question.e2e.test.js`，3/3 全部通过（exit 0）。

### 缺陷 4：精选模板附件移除未同步撤回未修改的自动预填提示词

- 输入范围：覆盖 `resolveAttachmentAutoPrompt` 优先级（显式 `autoPrompt` > `template`/`featured_app` 的 `prompt` > 非模板返回空）、多行连续匹配撤回、真实渲染 `AttachmentTray` + `AttachmentSubmitBridge` 下：1) 未改动精选模板移除清空芯片与草稿；2) 用户改写草稿后移除保留改写；3) 用户另行补充文字后移除仅删模板行；4) 两个附件共享同一 `autoPrompt` 移除首个保留、移除第二个清空；5) 普通商品附件无 `autoPrompt` 移除不影响草稿；同步审计 `SessionGuide` 释放 `dockedItem` 以支持移除后再次点击重新挂载，以及 `AssetHubPanel` 写入 `autoPrompt`。
- 性质：移除带 `autoPrompt` 的附件时仅精确撤回未被用户改写且不再被其余附件共享的预填文本，不误删用户文本。
- 属性用例：`plugins/plugins/omnimux/src/client/attachments/attachment-remove-prompt-sync.test.js`
- 撤回后失败：回退全部 3 个生产文件至 `origin/main` 后因缺少 `resolveAttachmentAutoPrompt` 导出导致失败（`pass 0, fail 1`）；仅回退 `AttachmentTray.tsx` 至 `origin/main` 后运行同样失败（`AssertionError: actual '用「街头麦克风真实试用」做一条真人出镜、像朋友种草竖屏短视频。' !== expected ''`，`pass 1, fail 1`）。
- 恢复后通过：恢复修复后重跑 `attachment-remove-prompt-sync.test.js`（2/2 通过，exit 0）与 `featured-card-click.e2e.test.js`（3/3 通过，exit 0）。
