# #521 安装包冒烟与 Golden 变更路由

[工单 #521](https://github.com/omnimux-ai/omnimux-client/issues/521) · [既有打包前置](../.github/actions/prepare-desktop-package/action.yml)

## 假设

桌面安装包继续使用项目已有的无凭据预演和物理 ASAR 校验。macOS 验证从实际 DMG 运行的 App，Windows 验证隔离运行器通过 NSIS 安装后的可执行文件。两种平台均走真实 Electron/CDP 和脚本网关。启动测试度量新配置冷启与旧配置迁移，旧配置使用脱敏历史结构夹具。现有 Golden 工作流根据差异安全缩小执行范围，共享或无法精确判断的改动仍使用完整配置。

## 证伪方式

- 在 macOS arm64、macOS x64 和 Windows x64 的原生运行器上从锁文件构建。现有打包器复核 ASAR 和实体文件，冒烟从 DMG 或实际安装目录启动并记录产物与源提交指纹。Windows 使用干净提交和空打包输出生成构建记录，启动安装前复核该记录中的提交和安装包指纹。
- 市场插件的 TypeScript 编译固定输出 LF。Windows 预演重新生成已经跟踪的 `lib` 时应保持 Git 输入干净，由构建安装器前的源码校验捕获不一致。
- 用独立临时目录启动新配置和脱敏旧配置。逐次确认宿主就绪、真实窗口可达，以及脚本网关收到本机目录请求。旧配置采用与新配置不同的语言，首启和重启时均从实际渲染器检查语言已应用。执行完关闭本次进程及挂载目录，只保留脱敏结果。
- 测试路由覆盖文档、单个用例、运行时共享输入、无有效差异点和重命名。策略检查明确拒绝会伪造真实桌面结果的桥接代码和弱化的测试配置。通过定向和全套运行检查实际可达性。

## 旧标准变更

以下验证面向已退役的桌面 Beta 目录。现有主线采用真实 Next Golden 路由和策略测试。

- `app/scripts/test-platform-specs.test.mjs` :: `finds runIf, negated skipIf and skip-option gates, written directly or through an alias`
- `app/scripts/test-platform-specs.test.mjs` :: `lists every Beta spec with a Windows-only or macOS-only case, plus the program-gated specs`
