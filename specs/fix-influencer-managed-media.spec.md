# 修复角色工作台跨插件受管媒体上传白名单漂移与错误码误映射

## 背景与根因

- 线索：`omnimux-influencer / influencer_inspect_video`（`mode: "recreate"`，输入 `@inspiration/<id>`）在正式版报 `Upload path inside DSH home must reside in managed media storage`。
- 真实调用链：`influencer_inspect_video` -> `omnimux-influencer/src/gateway-service.js`（`resolveMaterialUrl`）-> Hub `mediaResolver` -> `omnimux-inspiration` 提供器（解析至 `$DSH_HOME/omnimux/inspirations/media/...`）-> `media-security.js`（`assertSafeLocalMediaPath`，放行）-> Hub `omnimux/src/official/influencer.js`（`uploadLocalFile` -> `assertNotForbiddenSensitivePath`，拒绝）。
- 根因：
  1. Hub `plugins/plugins/omnimux/src/official/influencer.js` 仍保留 4 条旧白名单（`omnimux/assets`、`omnimux/influencer/cache`、`omnimux/influencer/uploads`、`omnimux/influencer/outputs`），未与 `omnimux-influencer/src/media-security.js` 及 `omnimux-browser/src/upload-security.ts` 的 14 条受管媒体目录对齐，导致灵感库、商品库、剪辑导出、工作流媒体、选品资产、社媒媒体及生成产物目录在真实上传阶段被全部拒绝；同时对 `realpathSync(resolveDshHome())` 非 `OmnimuxError` 异常静默吞错且未归一化默认 `~/.dsh`/`~/.omnimux` 与 macOS 根目录别名。
  2. `plugins/plugins/omnimux-influencer/src/gateway-service.js` 的 `mapCloudError` 将所有 `status === 403` 统一映射为 `needs-omnimux`，掩盖了上游明确返回的 `forbidden-path` 本地策略错误码。

## 改动范围

- `plugins/plugins/omnimux/src/official/influencer.js`：对齐 14 条受管媒体子目录（并将 `omnimux/assets` 收紧为 `data/files` 与 `artifacts`）、大小写无关包含判定、多候选 DSH Home 与 macOS 根目录别名检查，以及非 `ENOENT` 异常显式失败闭合。
- `plugins/plugins/omnimux-influencer/src/gateway-service.js`：`mapCloudError` 保留 `code === 'forbidden-path'`（403），避免误报为 `needs-omnimux`。
- `plugins/tests/integration/cross-plugin-media-matrix.test.mjs`：新增脱敏端到端回归测试，覆盖真实 `mediaResolver`、`createInspirationMediaProvider`、`createInfluencerGatewayService` 与 `createInfluencerApi.uploadLocalFile`。

## 调研依据豁免

本次为既定跨插件受管媒体白名单漂移与错误码误映射修复，无架构选型变更，直接复用仓内既有 `media-security.js` 与 `upload-security.ts` 的 14 条受管媒体目录契约。

## 回归验证

### 灵感视频跨插件上传与受管媒体白名单一致

- 输入范围：隔离临时 `DSH_HOME` 下经 `@inspiration/<id>` 解析的 MP4 视频、14 个受管媒体子目录中的合法 MP4/PNG、非受管 `omnimux/assets/stray.png` 与 `auth.json`、符号链接逃逸文件、伪装 SVG。
- 性质：所有 14 个受管媒体子目录均通过 `assertSafeLocalMediaPath` 与 `createInfluencerApi.uploadLocalFile` 上传；非受管路径与符号链接拒绝且返回 `forbidden-path`（403，不泄露宿主机路径、不被 `mapCloudError` 改写为 `needs-omnimux`）；伪装 SVG 返回 `unsupported-media-type`（415）。
- 属性用例：`plugins/tests/integration/cross-plugin-media-matrix.test.mjs`
- 撤回后失败：在修复前运行 `node --test --test-name-pattern "influencer_inspect_video" plugins/tests/integration/cross-plugin-media-matrix.test.mjs`，真实链路抛出 `InfluencerError: Upload path inside DSH home must reside in managed media storage`，且错误码被改写为 `needs-omnimux`（status 403）。
- 恢复后通过：应用修复后运行 `node --test plugins/tests/integration/cross-plugin-media-matrix.test.mjs plugins/plugins/omnimux/src/official/influencer.test.js plugins/plugins/omnimux-influencer/src/gateway-tools.test.js plugins/plugins/omnimux-influencer/src/media-security-allowlist.test.js plugins/tests/integration/influencer-assets-sync.test.mjs`，13/13 通过，退出码为 0。
