# Fix: Model Card Capability Copy & Parameter Active Border Contrast

- Issue: #1685
- Scope: `plugins/plugins/omnimux-viewer/src/media-viewer/`, `plugins/plugins/omnimux/src/catalog/specs/video-models.yaml`

## 假设

1. 视频模型选择卡片的副标题应由当前生效线路（或默认线路）的投影参数域（分辨率、时长与是否支持声音）实时生成，且所有级联文案（含旧目录遗留字段与渠道标签）展示前统一剔除中点分隔符，避免出现「卡片标有声但当前档位无声控」的契约失真。
2. 参数面板中可切换的分段胶囊（清晰度、输出格式、张数、声音等）与选择磁贴/比例卡片的选中态边框统一采用 `--dsw-alias-label-primary`，并将 `.omx-mode-track` 轨道底色退回 `--dsw-alias-bg-layer-1`；同时单值只读项（`.is-active.is-readonly`）保留 `--dsw-alias-border-l3` 柔和灰框，在不破坏不透明浮层契约的前提下形成清晰的可交互层次。

## 证伪方式

1. 构造带过时 `subtitle: "480p–1080p · 4–30s/自动 · 有声"` 且默认线路固定 `720p`、无 `sound` 的视频模型，运行 `parseCatalogToCascade` 与 `formatModelCapabilityDesc`：若结果仍包含 `·` 或 `有声`，或切到支持 `sound` 的第二线路后仍缺失 `有声`，即证伪假设 1。
2. 在真实浏览器深色与浅色双主题下读取 `.omx-mode-pill.is-active`（清晰度、输出格式、张数）与 `.omx-choice-tile.is-active`（质量）的 `borderColor`，以及 `.omx-mode-pill.is-active.is-readonly` 的 `borderColor`：若可切换控件边框不一致，或只读项与可切换项边框相同，即证伪假设 2。

## 回归验证

### 视频模型卡片文案与实际线路失配及中点残留

- 输入范围：带旧中点 `subtitle`/`badge` 的图像与视频目录条目，包含固定 `720p` 无声默认档位、支持 `sound: { supported: true }` 的备选档位、`effectiveOperations` 分组视频条目、纯空白与首尾中点异常文案。
- 性质：展示文案不含 `·`；视频卡片分辨率、时长与 `有声` 标记严格跟随当前/默认线路投影能力，无声控线路不出现 `有声`；渠道标签不含 `·`。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`
- 撤回后失败：内存临时将 `formatModelCapabilityDesc` 撤回为直接返回 `model?.raw?.subtitle`，运行 `node --test --test-name-pattern="模型卡片文案对齐当前线路能力" plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]` 校验旧 `subtitle` 与预期投影结果不一致。
- 恢复后通过：恢复实现后重跑同一测试命令，退出码 0，全部断言通过；同步排查 `video-models.yaml` 中 `seedance-2-0`、`seedance-2-0-fast`、`seedance-2-0-mini`、`seedance-2-5` 四条静态 `subtitle` 并移除过时 `·` 与 `有声`（保留受既有目录单测钉死的 `grok-imagine-video-1-5` 与 `gpt-image-2.5` 原始 YAML 值，由展示层 `sanitizeCascadeCopy` 统一净化）。

### 参数面板分段胶囊与选择磁贴选中态边框对比度不统一

- 输入范围：参数面板深色与浅色主题下的 `.omx-mode-track`、`.omx-mode-pill.is-active`、`.omx-choice-tile.is-active` 以及单值只读 `.omx-mode-pill.is-active.is-readonly` / `.omx-choice-tile.is-active.is-readonly`。
- 性质：可切换选中态边框统一为 `--dsw-alias-label-primary`，`.omx-mode-pill.is-active` 保留 `--dsw-alias-bg-layer-2` 实体底色，`.omx-mode-track` 使用 `--dsw-alias-bg-layer-1` 形成层级，单值只读项保持 `--dsw-alias-border-l3` 区分不可切换状态。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`
- 撤回后失败：内存临时将 `.omx-mode-pill.is-active` 的 `border-color` 撤回为 `var(--dsw-alias-border-l3)`，运行 `node --test --test-name-pattern="参数面板分段胶囊与选择磁贴选中态边框对比度统一" plugins/plugins/omnimux-viewer/src/media-viewer/media-params-convergence.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: The input did not match the regular expression /border-color:\s*var\(--dsw-alias-label-primary\);/`。
- 恢复后通过：恢复实现后重跑同一测试命令，退出码 0，且既有的 `cascade-panel-opaque.e2e.test.js` 与 `media-config-controls.e2e.test.js` 保持全部通过。
