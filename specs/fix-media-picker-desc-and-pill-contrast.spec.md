# Fix: Model Card Capability Copy & Parameter Active Border Contrast

- Issue: #1685
- Scope: `plugins/plugins/omnimux-viewer/src/media-viewer/`, `plugins/plugins/omnimux/src/catalog/specs/video-models.yaml`

## 假设

1. 视频模型选择卡片的副标题应由当前生效线路（及当前激活 `operationId` 或默认线路）的投影参数域（分辨率、时长与 `allowAuto` 自动标记、以及 `sound.supported === true`）实时生成，且所有级联文案（含旧目录遗留字段与渠道标签）展示前统一剔除中点并折叠连续斜杠，避免出现「卡片标有声但当前档位无声控」或遗漏 `自动` 的契约失真。
2. 参数面板中可切换的分段胶囊（清晰度、输出格式、张数、声音等）与选择磁贴/比例卡片的选中态边框统一采用 `--dsw-alias-label-primary`，并将 `.omx-mode-track` 轨道底色改为真实宿主对比色 `--dsw-alias-card-fill`（浅色 `#fafafa` / 深色 `#212123`，避免浅色下 `bg-layer-1` 与 `bg-layer-2` 均为 `#ffffff` 的白叠白问题）；同时单值只读项（`.is-active.is-readonly`）保留 `--dsw-alias-border-l3` 柔和灰框，在不破坏不透明浮层契约的前提下形成清晰的可交互层次。

## 证伪方式

1. 构造带过时 `subtitle: "480p–1080p · 4–30s/自动 · 有声"` 且默认线路固定 `720p`、无 `sound` 的视频模型，以及带 `duration.allowAuto: true` 的区间+自动和纯自动 `[-1]` 变体，运行 `parseCatalogToCascade` 与 `formatModelCapabilityDesc`：若结果仍包含 `·` 或无效 `有声`，或丢失 `自动`，或切到支持 `sound` 的线路 / 不同 `operationId` 后不更新，即证伪假设 1。
2. 使用 `DESIGN.md` §3.1 真实宿主 Token 在浏览器深色与浅色双主题下读取 `.omx-params-panel`、`.omx-mode-track`、`.omx-mode-pill.is-active`、`.omx-choice-tile.is-active` 与 `.omx-mode-pill.is-active.is-readonly` 的计算样式：若轨道与面板/激活态同色、可切换控件边框不一致，或只读项与可切换项边框相同，即证伪假设 2。

## 回归验证

### 视频模型卡片文案与实际线路失配、中点残留及 `allowAuto` 丢失

- 输入范围：带旧中点 `subtitle`/`badge` 的图像与视频目录条目，包含固定 `720p` 无声默认档位、支持 `sound.supported === true` 的备选档位、带 `duration.range` + `allowAuto: true` 的区间自动档与纯自动 `options: [{ value: -1 }]` 档位、按 `id` 区分操作能力的 `effectiveOperations` 分组视频条目、`MediaModelCascade` 切换通道场景，以及连续中点/斜杠异常文案。
- 性质：展示文案不含 `·` 且折叠连续斜杠；视频卡片分辨率、时长、`自动`（读取 `duration.allowAuto`）与 `有声` 标记严格跟随当前/默认线路与活动 `operationId` 的投影能力，无声控线路不出现 `有声`；切换线路时级联卡片文案同步更新。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`
- 撤回后失败：内存临时将 `if (dur.allowAuto)` 撤回为 `if (dur.autoSupported)`，运行 `node --test --test-name-pattern="模型卡片文案对齐当前线路能力" plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`，退出码 1，`actual: '480p–1080p / 4–30s / 有声'`，`expected: '480p–1080p / 4–30s 自动 / 有声'`。
- 恢复后通过：恢复实现后重跑同一测试命令，退出码 0，全部断言通过；同步排查 `video-models.yaml` 中 `seedance-2-0`、`seedance-2-0-fast`、`seedance-2-0-mini`、`seedance-2-5` 四条静态 `subtitle` 并移除过时 `·` 与 `有声`（保留受既有目录单测钉死的 `grok-imagine-video-1-5` 与 `gpt-image-2.5` 原始 YAML 值，由展示层 `sanitizeCascadeCopy` 统一净化）。

### 参数面板分段胶囊与选择磁贴选中态边框对比度不统一及浅色轨道白叠白

- 输入范围：参数面板真实宿主深色与浅色 Token 下的 `.omx-mode-track`、`.omx-mode-pill.is-active`、`.omx-choice-tile.is-active`、悬停伪类、单值只读 `.omx-mode-pill.is-active.is-readonly` / `.omx-choice-tile.is-active.is-readonly`，以及含 `.omx-mode-pill` 的 `prefers-reduced-motion` 块。
- 性质：`.omx-mode-track` 使用 `--dsw-alias-card-fill` 与面板及选中态形成面层差；可切换选中态边框统一为 `--dsw-alias-label-primary`，`.omx-mode-pill.is-active` 保留 `--dsw-alias-bg-layer-2` 实体底色；单值只读规则位于激活态之后并保持 `--dsw-alias-border-l3`；悬停规则排除激活态与禁用态；减弱动效块包含 `.omx-choice-tile`。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`
- 撤回后失败：内存临时将 `.omx-mode-track` 的 `background` 撤回为 `var(--dsw-alias-bg-layer-1)`，运行 `node --test --test-name-pattern="参数面板分段胶囊与选择磁贴选中态边框对比度统一" plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`，退出码 1。
- 恢复后通过：恢复实现后重跑同一测试命令，退出码 0，且既有的 `cascade-panel-opaque.e2e.test.js` 与 `media-config-controls.e2e.test.js` 保持全部通过。
