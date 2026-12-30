# 桌面端重新启用内置 Office 预览引擎与 Office 技能

- 关联工单：#1531
- 基线：`origin/main`（`e00dd0e87`）
- 影响范围：`app/dsh-desktop-next/`、`app/docs/`

## 假设

1. DSH `0.4.0-rc.1` 已在 `app/dsh-desktop-next/package.json` 的依赖闭包与 `yarn.lock` 中锁定 `@deepseek-ai/dsh-office-kit`、`@deepseek-ai/dsh-skill-office` 与 `@deepseek-ai/libreoffice-kit`（按目标架构携带单一原生引擎，如 `darwin-arm64` / `darwin-x64` / `win32-x64`），并在 `app/dsh-desktop-next/scripts/office-packages.ts`、`prepare-pack.ts`、`packaged-payload.ts` 与 `src/host/office-engine.ts` 中保留了完整的打包解包与 ASAR 外部路径解析钩子。
2. 此前桌面端右栏打开 `.docx` / `.doc` / `.pptx` / `.ppt` 报「Office 预览不可用」的唯一根因，是 `app/dsh-desktop-next/cordis.patch.yml` 显式禁用了 `office-kit` 与 `skill-office`，同时 `scripts/runtime-file-policy.ts` 的 `UNUSED_FEATURE_PACKAGES` 将其整包排除。
3. 移除上述禁用与排除后，同时在 `src/host/index.ts` 的 `runtimePatch` 中随 `workspace-dependencies` 一并配置 `skill-office.pythonEnvironment = 'workspace-dependencies'`，即可恢复 Word / PPT / Office 文件的高保真 PDF 转换预览与内置 Office 技能，且不新增第三方依赖、不放开实验性 `office-frame-forwarding-bundle`，也不引入其它平台架构的冗余二进制。

## 证伪方式

1. 若 `corepack yarn check` 或 `verify:notices` 在移除禁用与排除后失败（例如出现缺失依赖、未解包校验失败、许可证遗漏或插件加载异常），则假设 1 不成立。
2. 若 macOS `arm64` `package:dir` 真实打包中 `afterPack`（`auditNextPayload` / `OFFICE_REQUIRED_UNPACKED`）失败、误打入非目标平台引擎，或 `thinUniversalBinaries` 破坏 `libreoffice-kit-darwin-arm64`，则假设 1/3 不成立。
3. 若以 `@deepseek-ai/dsh-office-kit` 加真实 `.docx` 文件运行转换后无法产出以 `%PDF-` 开头的有效 PDF 字节，或 `skill-office` 在 `omnimux` profile 下仍落回 `user` Python 环境，则假设 2/3 不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在 `app/dsh-desktop-next` 中恢复 DSH 底座内置的 Office 预览引擎（`office-kit` + 单目标 `libreoffice-kit-*`）与 `skill-office`，在不修改只读 `app/deepseek-harness/` 子模块的前提下解决 `.docx` / `.doc` / `.pptx` / `.ppt` 预览报错并恢复办公技能；保持 `voice-input`、`sherpa-onnx`、`@dataiku/uv` 与实验性 `office-frame-forwarding-bundle` 排除状态不变。

### 对标 1：deepseek-harness 内置 Office Kit 管线

- 来源：`deepseek-ai/deepseek-harness`（本仓子模块 `app/deepseek-harness`）
- 固定版本：`0.4.0-rc.1`
- 证据引用：`app/deepseek-harness/packages/document/office-kit/README.zh.md`、`app/deepseek-harness/packages/bundle/web-app/cordis.patch.yml:348-369`、`app/deepseek-harness/packages/client/ui-sidebar-documentpreview/src/client/office/OfficeBody.tsx`
- 证据等级：source-read
- 许可证核验：MIT（`@deepseek-ai/dsh-office-kit`、`@deepseek-ai/dsh-skill-office`）与 MPL-2.0（`@deepseek-ai/libreoffice-kit-*`），均已登记在 `app/dsh-desktop-next/THIRD_PARTY_NOTICES.md`
- 借鉴点：直接复用上游完整的 `office-kit` 队列/缓存/授权读取、`ui-sidebar-documentpreview` PDF 回退渲染与 `dsh-skill-office` 技能资产；通过 `nextRuntimeFileExclusion` 按目标架构只保留单一原生引擎。
- 不采用及原因：暂不启用上游实验性 `@deepseek-ai/dsh-office-frame-forwarding-bundle`，因为当前 `dsh-desktop-next` 尚未接入 `shared-texture` / `frame-forwarding` 原生接收器，且上游仍标为实验只读态。
- 反面样本或已知限制：单架构原生引擎解包后仍增加约 156–163 MB（macOS 单架构压缩后体积以实际打包为准），同时暂不支持批注与文档编辑保存。

### 对标 2：Crosery/dsh-viewer 宿主机 LibreOffice 探测回退

- 来源：`Crosery/dsh-viewer`（本仓已迁入 `plugins/plugins/omnimux-viewer/src/convert.ts`）
- 固定版本：`4a913a476f8a7554de90e9382b4e7adb354831fa`
- 证据引用：`plugins/plugins/omnimux-viewer/src/convert.ts:27-70`
- 证据等级：source-read
- 许可证核验：MIT
- 借鉴点：外部 `soffice` 探测思路可作为后续 `omnimux-viewer` 对 `odt`/`ods`/`odp`/`rtf` 等扩展格式的轻量兜底。
- 不采用及原因：不作为桌面端主路径，因为新用户机器默认未安装 LibreOffice，依赖本机软件无法兑现开箱即用的 Word/PPT 预览体验。
- 反面样本或已知限制：无系统 LibreOffice 时直接不可用；不同本机版本间字体和排版差异不可控。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅探测本机 LibreOffice + 纯 JS DOCX） | 安装包体积不增长 | 未装 LibreOffice 的机器无法高保真预览 `.doc` / `.ppt` / `.pptx`，复杂 Word 排版偏差明显 | 客户交付的复杂版式汇报或老版 `.doc` 打开错乱或无法预览 | 放弃 |
| 方案 B（恢复 DSH 内置 `office-kit` + `skill-office` + 单目标 `libreoffice-kit-*`） | 开箱即用覆盖 DOC/DOCX/PPT/PPTX 等高保真 PDF 预览，并恢复 7 项内置 Office 技能，复用上游已维护的打包与解析链 | 单架构安装包体积明显增加（约 156–163 MB 磁盘占用），打包与签名耗时小幅上升 | 后续上游升级 `libreoffice-kit` 若改变原生依赖结构，需同步复核 `office-packages.ts` 与 `afterPack` | 采用 |
| 方案 C（同时启用实验性 `office-frame-forwarding-bundle`） | 额外支持原生交互选择与 PPT 放映 | 需在桌面壳新建整套 `shared-texture` 与帧转发原生模块，且仍为只读 | 跨平台合成器时序与 GPU 后端兼容风险高，超出本轮目标 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：`yarn check`、`verify:notices` 或 macOS arm64 `package:dir` 出现 `libreoffice-kit` 签名/解包/依赖闭环失败，或实测 `.docx` 转换无法产出有效 PDF。
- 最小实验：在隔离工作树修改配置后依次执行 `corepack yarn check`、`verify:notices`、`DSH_MAC_SMOKE_ARCH=arm64 corepack yarn workspace dsh-desktop-next package:dir` 与真实 `.docx` 转 PDF 转换脚本，核验产物目录与实际体积增量。
- 原创与许可证声明：未新增任何第三方依赖或复制外部代码；仅重新启用 `app/dsh-desktop-next` 与 `app/vendor/dsh-runtime/0.4.0-rc.1/` 中已锁定且已登记许可证（MIT / MPL-2.0）的上游内置组件。
