# Spec: 剪辑时间轴反向导出复刻配方 (R2a, #512)

## 问题与目标

当前复刻配方（`omnimux.replication-recipe/v0.1`）仅能从灵感拆解手动或由 Agent 拼装写入资产库，而创作者在 Clip 编辑器完成一条结构清晰的多段成片或人工微调版本后，缺少一条「从时间轴反向抽取并固化为复刻配方」的确定性路径：
1. 复制已有工程的时间轴结构时仍需人工整理分镜时长、槽位占位、字幕样式与视觉检查点，耗时且易与真实轨道产生偏差。
2. 缺乏纯函数抽取引擎与同一套领域的 HTTP 路由、`clip_recipe_export` Agent 工具及前端快捷入口。

R2a 的目标是交付端到端的 **时间轴反向导出配方** 能力：
- 纯领域抽取：`extractRecipeFromProject` 与 `runRecipeExportFromProject`，把任意非空原生时间轴映射为通过 `validateRecipe` 校验的 `omnimux.replication-recipe/v0.1` JSON。
- 同源双面契约：`POST /omnimux-clip/api/projects/:id/export-recipe` 与 Agent 工具 `clip_recipe_export`（分级 `L1`），共享抽取逻辑、`dryRun` 预览、乐观锁 `expectedEtag` 冲突校验与错误映射。
- 编辑器入口：在 `Toolbar.tsx` 右段提供「存为配方」按钮与可编辑预览弹窗（名称、摘要、统计指标、警示与冲突反馈），遵守前端演示先行与语义 Token 规范。

## 对标研究与取舍

1. **反向抽样契约借鉴**：
   - 借鉴视频剪辑模板化工具将工程结构显式抽离为「时间片段（segments）+ 可替换槽位（slots）+ 全局约束（scope/captions/audio/checks）」的做法，但不做隐式猜测或捏造素材来源：源类型固定标为 `clip-project`，仅从真实轨道、字幕、标记与图文模板中确定性提取，缺失属性保留明确 `fallback` 与警告提示。
2. **空白间隙与超限段数处理**：
   - 时间轴空洞不静默丢弃：相邻主视觉片段之间超过 0.05s 的空白若不单独建段，会由最后紧邻分段补齐作用域并向 `warnings` 追加明确提示；主视觉分段超过 Schema 上限（64 段）时自动合并尾部段并记录警告；完全无可用片段或有效时长 <= 0 时返回确定性错误 `recipe-extract-empty`（HTTP 400）。
3. **冲突安全边界**：
   - 新建遇到同名资产仍走既有 `recipe-conflict`（409，`name-conflict`）；更新已有配方资产必须显式携带 `expectedEtag`，沿用 `assetLibrary.writeTextFile` 乐观锁，绝不覆盖并发修改。

## 假设

1. 当 `extractRecipeFromProject` 确定性地读取项目设置、视觉/音轨/字幕轨道、章节标记（`markers`）与图形模板实例（`graphicInstances`），并对产物执行 `validateRecipe` 自检后：任何有效非空 Clip 工程均能生成合法 `omnimux.replication-recipe/v0.1` JSON；空工程会明确拒绝。
2. 当 `POST /omnimux-clip/api/projects/:id/export-recipe` 与 `clip_recipe_export` 共用 `runRecipeExportFromProject`，且 `Toolbar.tsx` 右段「存为配方」弹窗先经 `dryRun: true` 预览再调用保存/凭 `expectedEtag` 更新时：Agent 与 UI 获得完全一致的验证、预警、保存与冲突行为，且不破坏画布/独立模式工具栏既有显隐契约。

## 证伪方式

1. 暂存（`git stash push`）本 PR 在 `plugins/plugins/omnimux-clip/src/recipes/extract.js`、`src/errors.js`、`src/http/routes.js`、`src/tools.js` 与 `Toolbar.tsx` 相关前端组件的改动。
2. 运行新增测试 `plugins/plugins/omnimux-clip/src/recipes/extract.test.js`、`tools.test.js` 与 `canvas-toolbar-mode.test.js`：预期空工程 `recipe-extract-empty`、多轨抽取校验、HTTP 与工具双面一致、`expectedEtag` 冲突拒绝及 UI 工具栏接入断言直接失败。
3. 恢复改动（`git stash pop`）并执行全仓构建与全部门禁验证通过。

## 验收标准

1. **纯抽取引擎（`src/recipes/extract.js`）**：能从多轨工程（含视频/图片片段、字幕、章节标记、图形实例与音频闪避参数）提取合规 `omnimux.replication-recipe/v0.1` 配方并附带统计与警告；空时间轴返回 `recipe-extract-empty`（400）；标题长度自动裁剪至 40 字符以内。
2. **HTTP 与 Agent 双面同源**：`POST /omnimux-clip/api/projects/:id/export-recipe` 与 `clip_recipe_export` 共用 `runRecipeExportFromProject`，支持 `dryRun`、`validateOnly`、新建（201）及携带 `expectedEtag` 更新（200 / 409 冲突）；[插件工具契约清单](../plugins/docs/contracts/plugin-agent-tools-inventory.md) 同步登记并校验通过。
3. **编辑器前端与演示先行**：高保真 HTML 演示先在独立浏览器覆盖暗色、亮色、400px 窄屏及预览/冲突/已保存态评审通过；编辑器 `Toolbar.tsx` 右段展示「存为配方」入口且保持画布模式显隐契约测试通过，弹窗消费语义 `--dsw-*` Token，界面文案无中点分隔符。
4. **全门禁与 Dev 实测**：`build:all`、`bundle-lock.mjs --check`、工具套件、边界与 Token 门禁、AST 与旧标准声明门禁全绿；合并后隔离 Dev 环境使用真实工程实测「存为配方」弹窗预览、保存到资产库并清理还原通过。

## 旧标准变更

以下三个既有用例的期望随 Clip 注册工具从 13 个增至 14 个（新增 `clip_recipe_export`）而更新，不是削弱。新增工具的行为（时间轴反向抽取、`dryRun`、`validateOnly`、新建与 `expectedEtag` 更新冲突、空时间轴报错、HTTP 同源路由）由新增测试 `plugins/plugins/omnimux-clip/src/recipes/extract.test.js` 独立且完整断言；旧断言写死 13 个工具名清单，新工具加入后必然失败，新期望仍校验完整名单且整个 `tools.test.js` 通过。

- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen tool names including clip_templates and recipe tools`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers tools, prompt and clipEditor seam`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen Clip tools and forwards the Cordis execution identity`
