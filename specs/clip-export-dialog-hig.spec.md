# 规格：OmniMux Clip 导出视频弹窗 Apple HIG 交互收敛

- 关联工单：#1538
- 关联契约：[DESIGN.md](../DESIGN.md)（v3.0.0）、[openreel-vendor-contract.md](../plugins/docs/contracts/openreel-vendor-contract.md)、[ui-copy-naming.md](../plugins/docs/contracts/ui-copy-naming.md)
- 改动边界：仅覆盖 `plugins/plugins/omnimux-clip/src/client/`（`ExportDialog.tsx`、`ExportPresetManager.tsx`、`device-capabilities.ts`、`theme/apple-hig.css`、`i18n/zh/editorChrome.js`、`i18n/zh/v1Workspace.js`、`i18n/zh/v1Editing.js` 及单测与 E2E 测试）、`plugins/docs/contracts/openreel-vendor-contract.md` 与本规格；不改动 `app/`、`app/deepseek-harness`、导出引擎逻辑、Host 协议、工具契约或 npm 依赖。

## 假设

1. 用户当前打开导出视频弹窗时面临明显的层级与密度过载：标题区同时平铺导出部分、烧录时间码开关、模式选项卡和占据整行的高亮快速导出卡片，预设区顶部又常驻预设保存与导入导出栏，底部再叠加设备信息条、保存位置下拉、复用预渲染帧开关与多个胶囊标签，导致核心选择（模式、平台/预设、核心输出参数、主导出按钮）被非核心低频控制稀释，且英文/中文界面出现多处中点 `·`、`•` 分隔符及明显机翻文案（如「种子标签的平方格式」「集装箱」）。
2. 在不改动导出参数模型、载荷语义、副作用及既有 `aria-label` / `MobileExportSheet` 契约的前提下，将模式分段控件收入弹窗顶栏、把「匹配源素材」降级为轻量次级条、把低频管理与专业设置收进默认折叠的按需展开区（管理预设、存为预设、更多选项统一收口导出范围/保存位置/烧录时间码/复用预渲染帧/设备预估，自定义页收口编码与色彩/音频/字幕/画质增强四组并带实时摘要），同时在 `theme/apple-hig.css` 下按 `DESIGN.md` v3.0 精修圆角、中性面层与双主题对比度，即可显著降低首屏视觉噪声并保持所有专业能力一步可达。
3. 针对窄分屏画布容器（如 `499.5px`–`575.5px`），利用 CSS `@container export-dialog` 将顶栏模式分段控件折至独立整行、把平台导航转为横向可滚动胶囊条并切换单列预设卡片，可在不遮挡四个核心按钮的前提下解决窄屏拥挤问题。

## 证伪方式

1. 若 `corepack pnpm --filter omnimux-clip build`、`corepack pnpm --filter omnimux-clip test`、`node --test plugins/plugins/omnimux-clip/src/client/apple-hig-clip.e2e.test.js plugins/plugins/omnimux-clip/tests/e2e/export-dialog-hig.e2e.test.mjs` 或仓内门禁（`verify:dsw-tokens`、`guard:popover`、`verify:stages`、`lint:i18n`、`test:ui`、`verify:decision-research`、`doc:lint`、`verify-tracked-media`）任一失败，则对应假设被证伪。
2. 若在打包产物的 Chromium 实机验证中，默认打开态仍可见 `export-preset-manager`、`export-timecode-burn-in` 或 `export-save-video`，或可见文本出现中点 `·` / `•`，或展开「更多选项」「管理预设」「自定义」折叠组后无法正常操作对应控件，或浅色主题顶栏与画布出现同色白叠白，或在 `1280px` 宽屏与 `499.5px` 画布分屏下发生横向溢出或按钮遮挡，则交互收敛假设被证伪。
3. 若目视审查前后对比 HTML 演示及真实打包渲染截图（深/浅双主题与宽/分屏视口）发现对比度不足、文字截断、层次模糊或关键操作不易发现，则视觉达标假设被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：ux-paradigm
- 决策边界：在保持 `omnimux-clip` 导出参数模型、导出队列/画布上传链路及移动端 `MobileExportSheet` 行为不变的前提下，将桌面及分屏导出弹窗重构为「核心可见、低频按需展开」的 Apple HIG 层级，并修复机翻与中点分隔符问题。

### 对标 1：本仓 DESIGN.md v3.0 与 omnimux-clip 外置主题层

- 来源：omnimux-ai/omnimux-client
- 固定版本：086196d55ae7d8fe3b670358445824a96ade1598
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/086196d55ae7d8fe3b670358445824a96ade1598/DESIGN.md ; https://github.com/omnimux-ai/omnimux-client/blob/086196d55ae7d8fe3b670358445824a96ade1598/specs/clip-apple-hig-polish.spec.md ; https://github.com/omnimux-ai/omnimux-client/blob/086196d55ae7d8fe3b670358445824a96ade1598/plugins/plugins/omnimux-clip/src/client/theme/apple-hig.css
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓自有规范与代码，未复制第三方闭源代码或视觉资产）。
- 借鉴点：沿用已落地的 `.openreel-studio-root` 作用域 `theme/apple-hig.css` 模式、零裸色与零 `backdrop-filter` 约束、胶囊控件配 `corner-shape: round`、容器骨架 `superellipse(1.5)`、单一主行动 CTA 优先级以及浅色中性面层差（`bg-base` / `card-fill` / `bg-module-platform`）。
- 不采用及原因：不在导出弹窗引入毛玻璃透底或硬编码 macOS 系统蓝，以符合 `guard:popover`、`apple-hig-clip.test.js` 静态检查与双主题宿主强调色映射契约。
- 反面样本或已知限制：`tailwind.openreel.config.js` 开启了 `important: '.openreel-studio-root'`，若外置 CSS 选择器特异性不足会被工具类覆盖；且 `clip-i18n.test.js` 校验 14 个子词典零重复键与占位符一致，新增词条前须先排查现有词典。

### 对标 2：Apple Human Interface Guidelines（Disclosure Controls 与 Sheets）

- 来源：https://developer.apple.com/design/human-interface-guidelines/disclosure-controls
- 固定版本：2026-12-30（Apple HIG 现行网页版）
- 证据引用：https://developer.apple.com/design/human-interface-guidelines/disclosure-controls （Best practices 与 Disclosure buttons 章节） ; https://developer.apple.com/design/human-interface-guidelines/sheets
- 证据等级：official-doc
- 许可证核验：闭源公开规范，仅参考交互层次与渐进披露原则，未复制第三方代码、图标或视觉资产。
- 借鉴点：高频核心选项常驻顶层（模式切换、匹配源素材、平台与预设、主导出按钮），低频高级选项收纳进带清晰文案与箭头态的展开区（管理预设、存为预设、更多选项、自定义四组手风琴），并保持单层 Sheet 上下文。
- 不采用及原因：不照搬 macOS 原生系统蓝强调色、毛玻璃材质或二级弹出面板，以遵循本仓 `DESIGN.md` v3.0 语义 Token、`guard:popover` 不透底硬约束及 Radix 单层弹窗焦点契约。
- 反面样本或已知限制：若过度折叠已生效的关键状态（如已标记入出点范围），用户可能忽略当前导出边界；因此在「更多选项」栏右侧上下文透出精简的入出点切换器。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）：仅调整间距、圆角并修正中文机翻文案 | 改动面最小，无需管理折叠态 | 顶栏仍堆叠导出范围、烧录时间码、模式 Tab 和高亮快导卡片，视觉噪声与双主按钮冲突未解决，非核心信息依然抢占首屏 | 在 `680px` 高度或 `500px` 分屏窗口下，预设列表仍被压缩到极窄区域，用户需要不断滚动才能对比预设 | 放弃 |
| 方案 B（推荐方案）：渐进披露重组 + 顶栏分段切换 + 次级快导条 + Apple HIG 外置主题样式 + 文案精修 | 首屏只留决策核心，低频功能一键展开且带激活态指示；消除双主 CTA 与冗余胶囊/中点；同步兼容宽屏与分屏双主题 | 需调整 `ExportDialog.tsx` 布局并补充针对默认折叠/展开切换与双主题窄屏的回归测试 | 若用户已标记入出点却找不到导出范围开关，会多一次点击；因此在「更多选项」栏右侧上下文透出精简的入出点切换器化解该失效边界 | 采用 |

### 证伪条件与最小验证

- 推翻条件：默认折叠导致既有 E2E 核心按钮不可见、展开交互失效、出现 `·` / `•` 分隔符、触发 `apple-hig-clip.test.js` / `verify:dsw-tokens` / `guard:popover` / `clip-i18n.test.js` 任一红灯，或实拍截图存在裁切、重叠及浅色白叠白。
- 最小实验：先在仓外生成交互式 HTML 前后对比演示并通过 `copy-lint.mjs` 与目视检查；再在工作树内构建真实插件产物，运行 Playwright 实机截图核验深/浅双主题与宽屏/分屏/窄屏视口，并补齐单测与独立端到端回归测试 `export-dialog-hig.e2e.test.mjs`。
- 原创与许可证声明：本任务新增规格、样式、测试与演示均为本仓原创编写（AGPL-3.0），未复制任何第三方代码或视觉资产；沿用本仓已包含的 Lucide 图标与语义 `--dsw-*` Token。

## 回归验证

### 自定义页「编码与色彩」折叠时卸载编码器探针导致 `encoderBlocked` 校验失效

- 输入范围：`ExportDialog.tsx` 自定义模式（`activeTab === "custom"`）下的 `Encoding & color` 手风琴与内嵌 `EncoderPicker`（H.264 / H.265 / AV1）；同时覆盖默认折叠打开态与展开后再收起态。
- 性质：只要处于自定义模式，即使 `Encoding & color` 处于折叠态，`EncoderPicker` 仍须保持挂载（通过 `hidden={!openCustomSections.encoding}` 仅在视觉上隐藏面板）以便持续执行可用性探测并维持 `encoderBlocked` 禁用态；且固定档位编码器（`prores` / `dnxhr` / `xdcamhd422` / `avcintra100`）折叠摘要不再展示被忽略的码率数值。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/export-dialog-hig.test.js`
- 撤回后失败：仅撤回 `ExportDialog.tsx` 中 `className="clip-export-accordion-body" hidden={!openCustomSections.encoding}` 回条件挂载 `{openCustomSections.encoding && ...}` 后运行 `node --test plugins/plugins/omnimux-clip/src/client/export-dialog-hig.test.js`，`ExportDialog defaults non-core disclosures to collapsed and removes middle dots and bullets` 失败（3 pass / 1 fail），报错 `AssertionError [ERR_ASSERTION]: The input did not match the regular expression /className="clip-export-accordion-body" hidden=\{!openCustomSections\.encoding\}/`。
- 恢复后通过：恢复修复后运行同一命令，4/4 通过，退出码为 0；另于打包后 Chromium E2E `plugins/plugins/omnimux-clip/tests/e2e/export-dialog-hig.e2e.test.mjs` 实测自定义页折叠态下 `encoder-picker` 数量为 1 且 `#export-codec` 不可见，展开后 `#export-codec` 可见，并同步验证已开启 `Switch` 滑块圆点与轨道背景色不同（3/3 通过）。
