# fix(media): 统一收口三家媒体提供方根目录不可用与未配置判定

## 假设

当 `omnimux-products`、`omnimux-inspiration` 或 `omnimux-assets` 的托管媒体根目录出现以下情况时：

1. 未配置（空字符串、空白或未传值）；
2. 任一祖先路径不是目录（`ENOTDIR`）或配置根目录本身是普通文件；
3. 非符号链接祖先或根目录因权限不足不可访问（`EACCES` / `EPERM`）；

若候选路径严格位于配置根目录（以及已解析的无符号链接规范化根目录）之外，三家提供方应返回 `not-managed` 而不是 `path-denied`，从而避免在 Hub `mediaResolver.resolveReference` 首个提供方处将无关外部路径锁定为拒绝访问，确保 `omnimux-clip` 可继续检查其他提供方或回退至当前会话用户引用的本地文件授权。与此同时，以下 fail-closed 安全不变量必须继续成立：

- 位于不可用根目录内或指向该根目录本身的路径仍返回 `path-denied`（固定消息，不泄露宿主路径或 `error.message`）；仅在无非系统符号链接的 `ENOENT` 分支下维持原有 `no-local-media` 语义。
- 显式虚拟引用（`@product/...`、`@inspiration/...`、`rival:...`、`@asset/...` 及 `artifact:` 引用）在根目录未配置或目标落于受管目录之外时，仍返回 `path-denied`。
- 句柄级 `stat()` / `open()` 对非 `no-local-media` 的校验失败仍映射为 `access_denied`。
- 悬空符号链接根目录、符号链接循环（`ELOOP`）以及包含非系统符号链接的祖先路径（即使后续段同时存在 `ENOTDIR` / `EACCES`）仍返回 `path-denied`，且日志只记录错误码不泄露宿主路径。

## 证伪方式

1. 分别在 `omnimux-products`、`omnimux-inspiration`、`omnimux-assets` 单元测试与跨插件联调测试 `plugins/tests/integration/clip-uninit-media-dirs.test.mjs` 中构造未配置目录、`ENOTDIR` 非目录祖先、普通文件根目录、`EACCES` 不可读父目录（非 root POSIX 下执行并 `finally` 恢复权限）、`ELOOP` 符号链接循环与符号链接指向普通文件祖先：确认改动前外部路径在业务断言上失败（实际返回 `path-denied`），改动后外部路径返回 `not-managed` 且不污染 `mediaResolver`，而目录内路径、显式虚拟引用与符号链接异常仍返回 `path-denied` 且无宿主路径泄露。
2. 逐个将三家核心实现文件在内存中临时撤回至 `origin/main` 并重跑对应测试记录实际业务断言失败，恢复后重跑确认退出码为 0。
3. 执行受影响包测试、`build:all`、`verify:tools`、`test-agent-tools.mjs --all --budget`、`verify:decision-research`、`verify-fix-regression-test.mjs` 与 `prepush:check`。

## 回归验证

### 商品库根目录未配置与不可用判定

- 输入范围：商品库 `mediaDir` 为未配置（空字符串或 `{}`）、`ENOTDIR` 非目录祖先、普通文件根目录、`EACCES` 无权限父目录（非 root POSIX 执行并 `finally` 恢复权限）、`ELOOP` 符号链接循环与符号链接指向普通文件祖先；输入为目录外文件、目录内文件、根目录本身（含正常、未初始化与符号链接根目录）、显式 `@product/<id>` 引用以及 `provider.stat()`/`open()` 句柄调用。
- 性质：目录未配置或非符号链接异常时，目录外原始路径返回 `not-managed` 且不泄露宿主路径；目录内路径、根目录本身与显式 `@product/<id>` 引用仍返回 `path-denied`（符号链接根目录返回 `symlinked` 固定消息）；`provider.stat()`/`open()` 映射为 `access_denied`/`access-denied`；`ELOOP`、非系统符号链接祖先及 Darwin OS 别名校验异常仍返回 `path-denied`。
- 属性用例：`plugins/plugins/omnimux-products/src/media-provider.test.js`
- 撤回后失败：仅将 `plugins/plugins/omnimux-products/src/media-provider.js` 撤回至 `origin/main` 并运行 `node --test --test-name-pattern "unconfigured, non-directory, or unreadable" plugins/plugins/omnimux-products/src/media-provider.test.js`，断言失败：`actual: 'path-denied', expected: 'not-managed'`（退出码 1）。
- 恢复后通过：恢复同一文件并重跑同一命令，全部通过（退出码 0）。

### 灵感库根目录未配置与不可用判定

- 输入范围：灵感库 `paths` 与 `rivalPaths` 均未配置、`ENOTDIR` 非目录祖先、普通文件根目录、`EACCES` 无权限父目录（非 root POSIX 执行并 `finally` 恢复权限）、`ELOOP` 符号链接循环与符号链接指向普通文件祖先；输入为目录外文件、目录内文件、根目录本身（含正常、未初始化与符号链接根目录）、显式 `@inspiration/<id>` 引用以及 `provider.stat()`/`open()` 句柄调用。
- 性质：目录未配置或非符号链接异常时，目录外原始路径返回 `not-managed` 且不泄露宿主路径；目录内路径、根目录本身与显式 `@inspiration/<id>` 引用仍返回 `path-denied`（符号链接根目录返回 `symlinked` 固定消息）；`provider.stat()`/`open()` 映射为 `access_denied`/`access-denied`；`ELOOP`、非系统符号链接祖先及 Darwin OS 别名校验异常仍返回 `path-denied`。
- 属性用例：`plugins/plugins/omnimux-inspiration/src/media-provider.test.js`
- 撤回后失败：仅将 `plugins/plugins/omnimux-inspiration/src/media-provider.js` 撤回至 `origin/main` 并运行 `node --test --test-name-pattern "unconfigured, non-directory, or unreadable" plugins/plugins/omnimux-inspiration/src/media-provider.test.js`，断言失败：`actual: 'path-denied', expected: 'not-managed'`（退出码 1）。
- 恢复后通过：恢复同一文件并重跑同一命令，全部通过（退出码 0）。

### 资产库根目录未配置与不可用判定

- 输入范围：资产库 `vaultDir` 为未配置（空字符串或 `{}`）、`ENOTDIR` 非目录祖先、普通文件根目录、`EACCES` 无权限父目录（非 root POSIX 执行并 `finally` 恢复权限）、`ELOOP` 符号链接循环与符号链接指向普通文件祖先；输入为目录外文件、目录内文件、根目录本身（含正常、未初始化与符号链接根目录）、显式 `@asset/<id>` 与 `@asset/art_...` 引用以及 `provider.stat()`/`open()` 句柄调用。
- 性质：目录未配置或非符号链接异常时，目录外原始路径返回 `not-managed` 且不泄露宿主路径；目录内路径、根目录本身以及显式 `@asset/<id>`、`@asset/art_...` 引用仍返回 `path-denied`（符号链接根目录返回 `symlinked` 固定消息）；`provider.stat()`/`open()` 映射为 `access_denied`/`access-denied`；`ELOOP`、非系统符号链接祖先及 Darwin OS 别名校验异常仍返回 `path-denied`。
- 属性用例：`plugins/plugins/omnimux-assets/src/media-provider.test.js`
- 撤回后失败：仅将 `plugins/plugins/omnimux-assets/src/resolve-local-video.js` 撤回至 `origin/main` 并运行 `node --test --test-name-pattern "unconfigured, non-directory, or unreadable" plugins/plugins/omnimux-assets/src/media-provider.test.js`，断言失败：`actual: 'path-denied', expected: 'not-managed'`（退出码 1）。
- 恢复后通过：恢复同一文件并重跑同一命令，全部通过（退出码 0）。

### Hub mediaResolver 在异常根目录下的跨插件联调

- 输入范围：真实 Hub `createMediaResolver()` 同时挂载 `ENOTDIR` 商品库、未配置灵感库与 `EACCES` 资产库（非 POSIX 或 root 场景退化为 `ENOTDIR`）；输入为用户消息明确引用的外部 PNG、未引用外部 PNG，以及配置 `ELOOP` 符号链接循环的商品库。
- 性质：未配置与非符号链接异常根目录不污染 `mediaResolver`，用户明确引用的外部 PNG 经 `resolveAuthorizedMediaDigest` 正常通过；未引用外部 PNG 与 `ELOOP` 根目录仍以 `path-denied` 拒绝且不泄露宿主路径。
- 属性用例：`plugins/tests/integration/clip-uninit-media-dirs.test.mjs`
- 撤回后失败：仅将 `plugins/plugins/omnimux-products/src/media-provider.js` 撤回至 `origin/main` 并运行 `node --test --test-name-pattern "unavailable or unconfigured provider roots" plugins/tests/integration/clip-uninit-media-dirs.test.mjs`，抛出 `ClipDomainError: product media directory unavailable`（退出码 1）。
- 恢复后通过：恢复同一文件并重跑同一命令，全部通过（退出码 0）。

## 兄弟路径排查

- `plugins/packages/host-kit/src/managed-media-provider.js`：`createManagedMediaDirProvider` 构造期要求目录非空，且 `verifyContainedFile` 在 `realpath(configuredRoot)` 抛出任何异常时均返回 `not-found`，因此 `resolvePath` 不会因根目录异常以 `path-denied` 污染无关外部路径。
- `plugins/plugins/omnimux-workflow/src/workflow/media/workflowMediaProviders.ts`：`resolvePath` 仅匹配 `/omnimux-workflow/api/workspaces/:id/file?rel=...` 地址，对普通本地路径直接返回 `not-managed`。
- `plugins/plugins/omnimux/src/host/media-resolver.js`：`resolveReference` 仅在提供方返回 `path-denied` / `access-denied` / `unsupported-media` 时记录 `denial`，全部返回 `not-managed` 时保留 `not-managed` 供下游回退；中枢无需修改。
