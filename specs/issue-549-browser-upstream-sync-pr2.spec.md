# Issue #549：omnimux-browser 上游选择性同步 PR 2（输入交互、剪贴板/上传/截图与斜杠命令权限 UI）

## 变更范围

- 将 `omdsh-dev/dsh-browser`（`v0.1.5`–`v0.1.7`）中除实验性 DevTools（归入 PR 3）、冗余交互式切页弹窗与商业/反馈导流外的高价值能力选择性合入 `omnimux-browser`：
  - **Chrome 扩展 MV3 能力面**：增量加入 `debugger`、`clipboardWrite`、`offscreen`、`<all_urls>`、`minimum_chrome_version: "125"` 与 offscreen 打包入口；保留既有 `version: "0.1.4"`、`downloads`、`cdn.syndication.twimg.com` CSP 与 `capture-main.js`。
  - **共享调试租约与输入通道**：引入引用计数 `debugger-broker.ts`（同一标签页多租户安全复用）、跨源 iframe 坐标修正 `debugger-frame.ts`、`keys.ts`、`input-actions.ts`、`clipboard-write.ts`（offscreen `sender.id` 校验 + DOMPurify HTML 净化）与 `find.ts`（`browser_snapshot(query)`）。
  - **安全守卫增强**：
    - 宿主 `validateUploadPaths` 对 `paths` 的原始字符串与 `realpathSync` 规范化目标做双重检查，拒绝相对路径、NUL、非常规文件、超 50 MiB 文件及敏感目录/凭据文件名。
    - 扩展侧 `browser_upload` 始终强制弹侧栏审批且不可选中信任域（不受 `unrestrictedAccess` 或 `trustedActionOrigins` 豁免），审批详情仅展示文件 basename。
  - **动态工具与合约同步**：扩展 `browser_clipboard`、`browser_upload`，丰富 `browser_snapshot` / `browser_click` / `browser_type` / `browser_press` 参数，实现基于连接 `caps.screenshot` 的动态 `browser_screenshot` 注册/注销，同步更新 `dsh.manifest.json`（18 工具）与 `plugins/docs/contracts/plugin-agent-tools-inventory.md`。
  - **侧栏 `/` 斜杠命令与权限预设 UI**：新增 `remote-host-api.ts` 6 个 Composer RPC（`permission.catalog`、`session.permissions`、`session.setPermission`、`commands.list`、`commands.execute`、`skills.list`）、面板 `/` 命令菜单（`/model` 联动既有 `AutoModelPicker`）、权限预设切换与高风险确认框、图片粘贴/拖放；保留全部 OmniMux 定制交互。

## 旧标准变更

以下既有测试因 PR 2 合理扩展浏览器工具面（15 -> 17 基础工具 + 1 动态 `browser_screenshot`、选择器寻址及 iframe 作用域扩展）而同步更新断言，原有行为约束未弱化；其余既有单测保持零修改：

- `plugins/plugins/omnimux-browser/tests/tools.spec.ts` :: `normalizes every DSH parameter map to JSON Schema before registration`
- `plugins/plugins/omnimux-browser/tests/tools.spec.ts` :: `keeps model-facing tool descriptions concise`
- `plugins/plugins/omnimux-browser/tests/tools.spec.ts` :: `exposes optional frame routing on frame-local tools only`
- `plugins/plugins/omnimux-browser/tests/tool-visibility.test.ts` :: `browser tool registrar exposes all 15 tools only while connected and survives reconnect`

### 新增覆盖范围

所有新增能力与双向证伪回归验证均放在新增的独立测试文件中：

- Server：`tests/upload-security.spec.ts`、`tests/screenshot-tools.spec.ts`、`tests/remote-host-api-composer.spec.ts`、`tests/tools-pr2.spec.ts`
- Extension：`extension/tests/debugger-broker.spec.ts`、`extension/tests/input-actions.spec.ts`、`extension/tests/find.spec.ts`、`extension/tests/clipboard-write.spec.ts`、`extension/tests/upload-approval.spec.ts`、`extension/tests/panel-commands-permissions.spec.ts`
