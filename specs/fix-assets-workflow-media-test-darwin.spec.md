# 对齐资产路由测试中的 Workflow 媒体规范路径模拟（macOS）

## 背景与根因

- `plugins/plugins/omnimux-assets/src/http-routes.test.js` 在 `beforeEach` 中通过 `mkdtempSync(join(tmpdir(), 'assets-routes-'))` 创建临时目录；在 macOS 上该路径位于 `/var/folders/...`（符号链接至 `/private/var/folders/...`）。
- 生产代码 `plugins/plugins/omnimux-assets/src/import-sources.js` 在调用 `workflowAssetSources.resolve` 前会先用 `storagePath(path)` 将 `/var/...` 规范化为 `/private/var/...`，以匹配 `omnimux-workflow` 真实服务（`workflowAssetSources.ts` 与 `asyncFiles.ts`）对 `realpath(path) === path` 的契约要求，再通过 `originals.get(row.path)` 映射回原路径。
- 原测试用例 `combines registered Workflow media and desktop selections without trusting extra submitted paths` 的模拟服务直接用未规范化的 `media` 做 `paths.includes(media)` 判断，导致在 macOS 上匹配落空、`media` 回落到桌面选择分支，`POST /omnimux/assets/library` 返回 `400 path-denied` 而非 `200`；前一条拒绝断言在 macOS 上也因同时拒绝 `media` 而非预期原因通过。
- 本次不修改生产代码，也不改写 `beforeEach` 的临时目录创建逻辑，以保留文件内其他用例对 macOS `storagePath()` 别名的覆盖。

## 旧标准变更

原用例全部 5 条断言均原样保留（`path-denied`、`library.revision() === 0`、`existsSync(library.paths.filesDir) === false`、`batch.status === 200`、`['png', 'managed']`）。因仅改写测试夹具中模拟的 `workflowAssetSources.resolve` 与 `takeSelectedFiles` 回调以对齐真实 `storagePath` 规范路径契约，并新增 2 条分流与规范路径断言（验证 `workflowCalls` 两次均收到规范化路径，`selectedCalls` 依次为 `[[source, realDir], [source]]`），触发静态声明校验，在此逐条声明。

- `plugins/plugins/omnimux-assets/src/http-routes.test.js` :: `combines registered Workflow media and desktop selections without trusting extra submitted paths`

## 验证证据

- 定向测试：`node --test --test-name-pattern="combines registered Workflow media" plugins/plugins/omnimux-assets/src/http-routes.test.js`（1/1 通过）。
- 整文件回归：`node --test plugins/plugins/omnimux-assets/src/http-routes.test.js`（72/72 通过）。
- 真实 Workflow 鉴权回归：`node --test --test-name-pattern="library source authorization" plugins/plugins/omnimux-workflow/src/workflow/routes.smoke.test.mjs`（1/1 通过）。
