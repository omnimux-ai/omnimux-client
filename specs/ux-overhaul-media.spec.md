# 媒体与创意制作插件 UX 重构规格（PR 2B：omnimux-video + omnimux-viewer + omnimux-clip + omnimux-workflow，Ref #432）

## 假设

如果按「复杂留给系统，体验留给用户」与 UI 极简克制规范（禁用中点分隔符、移除冗余状态复读与未交付占位、破坏性操作统一二次确认、已知失败显式可恢复重试、真实契约单一真源），对创作层四大插件完成如下重构：

1. **视频引擎层（`plugins/plugins/omnimux-video`）**：`apply()` 执行期支持二进制路径动态重探（运行中安装 `ffmpeg`/`ffprobe` 无需重启宿主），`probeUv()` 失败时不再把 `depthUvCache.checked = true` 永久毒化为 `null` 死锁，深度依赖提示给出可操作指引；并在工作流界面映射 `VideoError.code` 为清晰中文建议。
2. **预览与直生层（`plugins/plugins/omnimux-viewer`）**：`ReferencePickerPopover` 废除 1x1 透明 PNG 假素材兜底并改为可重试错误态，按实际参考槽位区分图片/视频直传，按 Tab 条件显隐「只看我的」与补充点击外部/Esc 关闭；`MediaViewerComposer` 移除未接入 `@` 假提及占位与多余成功复读提示；`MediaViewerTab` 为清空所有评论增加危险二次确认、修复无效缩略图/加载失败态与视频提示；`MediaConfigControls` 与 `ViewerCard` 严格消费目录契约、为非折叠卡片头取消可点击按钮语义、为灯箱补可见关闭按钮，并全量移除中点分隔符。
3. **剪辑域层（`plugins/plugins/omnimux-clip`）**：在严格遵守 `openreel-vendor-contract.md` 前提下，清理 `src/client/i18n/zh/` 乱码机翻与中点分隔符；为 `OpenReelStudioTab` 补充异常边界隔离并消除独立新建画布与欢迎页的重复画幅录入；统一 `RecentProjects` 的真实持久化移除、国际化时间与内联错误提示；为 `RecoveryDialog` 的「清空全部」补齐二次确认防误删；收敛画布模式工具栏样式作用域并保留撤销/重做可见反馈。
4. **创作画布层（`plugins/plugins/omnimux-workflow`）**：将画布删组、字段删除/校验、版本回滚/删除快照与素材重命名/移动文件夹等原生 `confirm`/`alert`/`prompt` 全面替换为应用内模态确认与内联校验，为素材库删除补齐危险确认；消除项目列表禁用中的「共创项目（即将上线）」占位 Tab、`modelVisuals` 的促销徽标与 `AppTab` 硬编码兜底模型列表；修复画布「一键网格对齐」误伤组内子节点、多选浮动条平移缩放漂移、新建节点脱离当前视口中心、队列面板暴露原始内部 ID 且缺点击定位、`MaterialNode` 残留原生 `<select>` 与静默 `catch`、冗余结果复读 Toast 及中点分隔符问题。

则创作者在参考素材选取、画面预览、视频剪辑与画布编排四条核心路径中不会再遇到假素材兜底、静默吞错、误触丢稿与原生弹窗割裂，且全量单测、构建与工作区静态门禁保持全绿。

## 证伪方式

1. **静态与契约门禁**：在工作树中执行 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`verify-plugin-builds.mjs`、`verify:dsw-tokens`、`verify:stages`、`verify:stage-scroll`、`verify:slots`、`verify:product-baseline`、`verify:plugin-load`、`verify:model-contracts`、`verify:tools`、`verify-plugin-boundaries`、`verify-test-standard-declarations.mjs . origin/main`、`verify-fix-regression-test.mjs . origin/main`、`doc-lint.mjs`、`auto-qa-gate.mjs . --diff` 与 `gitleaks git` 全部通过；工作流桌面端源码再跑 `corepack yarn typecheck`。
2. **包级单测与双向证伪**：`omnimux-video`、`omnimux-viewer`、`omnimux-clip` 与 `omnimux-workflow` 既有单测及本次新增 UX 回归测试（纯 JS 语法，兼容 `acorn` 校验）全部通过；针对至少两项核心修复（如 `probeUv()` 失败不毒化缓存、`RecentProjects` 移除真实清理存储、`CanvasEditor` 离散删除带 `{ undoStep: true }` 与仅排布顶层节点）临时回退后，新增回归断言明确失败，恢复后全绿。
3. **真实浏览器交互验收**：通过 `ego-browser` 在独立 TaskSpace 中打开 `ui-demo/ux-overhaul-media-demo.html`，覆盖亮/暗双主题与 1280px 桌面 / 390px 窄屏视口，实测零横向溢出、参考弹层错误重试与关层、评论清空二次确认、剪辑清空保护、工作流自定义下拉与队列定位交互正常并留存截图核验。

## 范围与保留边界

- 本阶段（PR 2B）覆盖 `omnimux-video`、`omnimux-viewer`、`omnimux-clip` 与 `omnimux-workflow`；其余 9 个垂直领域插件在紧随其后的 PR 2C 收口并闭合 `#432`。
- `omnimux-clip` 严格遵循 [OpenReel 供应商契约](../plugins/docs/contracts/openreel-vendor-contract.md)，保留开源项目完整署名与 `NOTICE`/License 边界，不破坏画布 MP4 版本化导出与重连契约。
- `omnimux-viewer/src/client/` 严格遵守宿主 `bundle-purity` 约束（仅允许 React、相对模块与纯类型导入，不引入重型 UI 包）。
- 既有 `.test.js` / `.test.mjs` 文件中因主动体验改进而调整的旧断言，均在下节 `## 旧标准变更` 逐条如实声明。

## 旧标准变更

- `plugins/plugins/omnimux-viewer/src/media-viewer/ref-picker-loading.e2e.test.js` :: `离线占位只在「无缓存且请求失败」时使用；加载态为骨架而非占位`
  - 原断言允许无缓存请求失败时回退使用 `PRESET_REFERENCE_ASSETS`（1x1 透明 PNG 假素材）。
  - 变更理由：已知失败不得伪造可点击的透明假素材（用户误选后会附带 1x1 空白像素），改为明确展示错误态与「重试」按钮重新请求真实资产目录。
- `plugins/plugins/omnimux-viewer/src/media-viewer/ref-picker-loading.e2e.test.js` :: `新增可见文字数量为 0：无加载中/失败/重试/toast 等字样`
  - 原断言禁止在 `ReferencePickerPopover.jsx` 中出现「加载失败」「重试」字样。
  - 变更理由：同上，无缓存请求失败需向用户诚实解释并给出显式重试恢复入口，移除空白加载字样同时保留真实错误与重试提示。
- `plugins/plugins/omnimux-workflow/src/client/projects/local-tab-placeholder.test.mjs` :: `mounts disabled 共创项目（即将上线） tab`
  - 原断言要求 `ProjectLibraryPage.jsx` 挂载 `id: 'featured'` 与 `disabled: true` 的「共创项目（即将上线）」分类 Tab。
  - 变更理由：此刻无可用内容的禁用占位不进入界面，移除禁用中的「共创项目（即将上线）」Tab，改为断言其已从源码移除。
- `plugins/plugins/omnimux-workflow/src/client/projects/projectLibraryPage.apps.test.mjs` :: `分类栏为三项且顺序是 本地项目 → 共创项目（禁用）→ AI应用`
  - 原断言期望分类栏存在三项（含禁用的「共创项目（即将上线）」）。
  - 变更理由：同上，移除禁用占位 Tab 后仅保留「本地项目」「AI应用」两项可交互分类。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 1→7：一次会话走完分类切换、空态、网格、过滤、开标签页、菜单、删除与编辑`
  - 原断言检查三项顶层分类 Tab 并点击索引 2 的「AI应用」。
  - 变更理由：同上，顶层分类精简为「本地项目」「AI应用」两项并点击索引 1 的「AI应用」。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 2 负向：清单损坏时回落真实空态，存储不可用时才是真实错误`
  - 原断言通过索引 2 点击「AI应用」Tab。
  - 变更理由：同上，移除禁用占位 Tab 后「AI应用」位于索引 1。
- `plugins/plugins/omnimux-workflow/tests/ai-app-library.e2e.test.mjs` :: `旅程 8：内置应用与用户应用合并展示，内置卡片无删除入口且标签页按 appId 解析（Issue #3876）`
  - 原断言通过索引 2 点击「AI应用」Tab。
  - 变更理由：同上，移除禁用占位 Tab 后「AI应用」位于索引 1。
- `plugins/plugins/omnimux-workflow/src/client/projects/appTabWidgets.test.mjs` :: `AppTab.jsx thoroughly eliminates "(工程默认 · 作者推荐)" and robustly resolves default model (Issue #2647)`
  - 原断言匹配源码中的硬编码兜底写法 `defaultModelName || 'Seedance 2.0'`。
  - 变更理由：遵循契约单一真源，移除客户端硬编码模型名兜底，改为展示真实默认模型名或加载/不可用重试状态。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/FloatingSelectionToolbar.test.mjs` :: `CanvasEditor handleGroupSelected 打组防御闭环与选区过滤契约`
  - 原断言要求 `handleGroupSelected` 成功成组后调用 `toast.success(t('group.toast.grouped'))`。
  - 变更理由：画布上新分组框与标题已直接呈现在视口内，遵循 Show Don't Tell 原则移除成功复读 Toast，保留失败错误提示闭环。
- `plugins/plugins/omnimux-workflow/src/canvas/ui/ModelBrandIcon.hybrid.test.mjs` :: `renders all 4 tiers in ModelBrandIcon cleanly without raw HTML injection`
  - 原断言期望 `getModelVisuals('nano-banana-2-1', ...).badge === 'Yearly -20%'`。
  - 变更理由：移除脱离渠道计费真实状态的硬编码促销角标，仅保留真实能力规格副标题。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `dynamically appends byok channel when runtime key is verified`
  - 原断言期望自备渠道 `badge` 含中点 `'自备 API Key · 直连专线'`。
  - 变更理由：全仓UI禁用中点分隔符，统一替换为 `'自备 API Key / 直连专线'`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `returns isFallback: false when byok channel is verified in runtimeSettings`
  - 原断言期望 `triggerDisplayText` 含中点 `'Seedance 2.0 · 我的 fal.ai'`。
  - 变更理由：同上，统一改为 `'Seedance 2.0 / 我的 fal.ai'`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `returns isFallback: true when sourceType is byok but targetGroupId is missing`
  - 原断言期望 `triggerDisplayText` 含中点 `'Seedance 2.0 · 我的自备渠道 (已失效)'`。
  - 变更理由：同上，统一改为 `'Seedance 2.0 / 我的自备渠道 (已失效)'`。
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/channelContractReconciler.test.mjs` :: `returns isFallback: true with exact copy when byok channel is missing/unverified`
  - 原断言期望 `triggerDisplayText` 含中点 `'Seedance 2.0 · 我的 fal.ai (已失效)'`。
  - 变更理由：同上，统一改为 `'Seedance 2.0 / 我的 fal.ai (已失效)'`。
