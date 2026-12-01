# 内容与资产域插件 UX 重构规格（PR 2C-1：omnimux-browser + omnimux-products + omnimux-assets + omnimux-inspiration，Ref #432）

## 假设

如果按「复杂留给系统，体验留给用户」与 UI 极简克制规范（禁用中点分隔符、移除未交付功能承诺与冗余成功复读、破坏性操作统一确认、错误显式可重试、核心操作按下去有回应再按能收回），对内容、资产、产品与浏览器插件实施如下重构：

1. **浏览器连接层（`plugins/plugins/omnimux-browser`）**：保持 `/ext/bridge-config` 作为匿名零配置发现端点（不含 `connected` 实时状态），新增需 Host 会话鉴权、严格校验回环、`Sec-Fetch-Site`、`Host` 与同源（同源 GET 省略 `Origin` 头可放行；若携带 `Origin` 头则要求字面严格满足 `Origin === http://${Host}`，空串、大小写不符或跨回环主机均返回 `403`）且零 CORS 头的 `/ext/bridge-status` 端点提供真实 `BridgeServer.hasConnection()` 状态；通用设置页以 `credentials: 'same-origin'` 读取状态并优先展示「浏览器扩展：已连接 / 未连接」，将底层 `ws://` 连接地址收进可展开的「高级连接地址」折叠区，失败时提供「重试」按钮，剪贴板写入降级选中时给出明确的键盘复制指引；配对授权页 `pairingPageHtml()` 支持过期态直接提示（不渲染可点击授权/取消按钮）、`prefers-color-scheme` 亮/暗双主题自适应与 ZH/EN 双语，提交时同时禁用双按钮并严格校验 `res.ok` 与网络异常，绝不伪造「✓ 已授权」或提前关窗。
2. **产品库层（`plugins/plugins/omnimux-products`）**：`StrategyField` 的列表型多行输入改用本地编辑草稿，保留用户输入过程中的回车换行与尾部空格并在失焦时规范化；切入角度/受众分组/竞品在达到 10 项上限时禁用「添加」按钮；受众占比输入补充标签与 `%` 单位后缀；优先级下拉由裸数字 `1..5` 改为语义标签；`UrlImportBar` 支持加载中「取消」，前端中止 `fetch` 并将断开信号沿 `POST /omnimux/products/import-from-link` 透传至 `importProductFromUrl`（协同中止直连网页抓取、无头模型分析、TikTok Shop 回退链路、截图浏览器启动/采集，并等待子进程、临时代理及临时配置目录清理完毕且回滚图片/截图磁盘写入及 `.tmp` 临时文件；对不可取消的 Hub 读取 `omnimux_page_fetch` 则在中止时立即停止等待且不阻塞导入流程，上游 Hub 请求本身不在本 PR 范围内），并取消冗余成功状态文本复读；移除标题 `与` 拼接与 UI 中点分隔符，修正「链接投放」为「链接导入」。
3. **资产库层（`plugins/plugins/omnimux-assets`）**：移除弹出「即将上线」错误的伪「导入资产包」按钮，仅在本地资产页渲染「添加资产」、视图切换与多选操作栏；修复批量删除弹窗缺失键 `confirm.deleteSelected` 与硬编码中文后缀，统一危险确认与数量提示；为 `POST /omnimux/assets/library` 增补服务端可选 `artifact_id` 解析，使 `GenerationsView`「设为资产」可校验并复制真实生成文件而非空资产，同时补齐加载骨架、失败重试、按钮 `aria-label` 与中文归类文案；修复单文件夹资产详情页「返回」需点两次的问题，清理中点分隔符与 `全部来源`/`全部格式` 等拼接筛选名。
4. **灵感与竞品层（`plugins/plugins/omnimux-inspiration`）**：补齐 `sort.views`（「播放量」）词条；错误 Toast 改为警示图标与基于操作结果的显式错误语义，不再误用打钩图标或按文本正则猜错；移除分享状态提示中的内部工单号与灵感卡片、竞品时间线、模板抽屉及预览标题等界面展示处的中点分隔符（附件文件名沿用现有协议）；清理未支持平台误导占位并使导入弹窗重开自动清空旧链接、关闭期间不丢弃已提交入库结果；竞品列表更多菜单禁止在配额耗尽时自动聚焦危险「删除」项；增补 `DELETE .../done` 后端路由并配合前端实现可逆「标为已处理 / 取消已处理」切换（筛选切换或未落库乱序读取不丢失未收敛的乐观覆盖），移除会推挤列表布局的成功横幅与复读 Toast，修正 `AI 拆解` 失败报错文案；视频片段剪辑起止秒数默认带入全片时长且草稿抽屉关闭补充未保存确认。

则用户在使用这 4 个插件时能够获得准确的状态反馈、顺畅可逆的多行与列表操作、无死按钮与误导承诺的简洁界面，且全量单测、构建与工作区门禁保持通过。

## 证伪方式

1. **静态与契约门禁**：在任务工作树执行 `corepack pnpm --dir plugins run build:all`、`bundle-lock.mjs --check`、`workspace-check.mjs --check`、`verify-plugin-builds.mjs`、`verify:dsw-tokens`、`verify:stages`、`verify:stage-scroll`、`verify:slots`、`verify:product-baseline`、`verify:plugin-load`、`verify:model-contracts`、`verify:tools`、`check:boundaries`、`verify-test-standard-declarations.mjs`、`verify-fix-regression-test.mjs`、`auto-qa-gate.mjs`、`gitleaks` 与 `git diff --check` 全部通过。
2. **单测与双向证伪**：四个插件全量单元测试及本次新增 UX 回归测试全部通过；通过双向对照（如列表换行防剥离、配对过期态/失败态拦截、生成物 `artifact_id` 真实文件入库、`DELETE .../done` 可逆切换等）验证回退关键修复后新回归断言明确失败、恢复后全绿。
3. **高保真演示与真机浏览**：通过 `ego-browser` 打开 `ui-demo/ux-overhaul-content-demo.html` 实测亮/暗双主题、1280px 桌面与 390px 窄屏零横向溢出及核心状态切换。

## 范围与保留边界

- 本 PR（PR 2C-1）收口 `omnimux-browser`、`omnimux-products`、`omnimux-assets`、`omnimux-inspiration` 四个内容与资产域插件；剩余 5 个运营与增长插件将在 PR 2C-2 中完成并闭合 `#432`。
- 严格遵循共享包 `dsh-ui-kit` 与 `--dsw-alias-*` / `--dsw-specific-*` 语义 Token 边界，以及宿主扩展 CSP 与回环安全校验规则。
- 因用户体验缺陷修复导致的少量旧断言文本同步变更，均在下方 `## 旧标准变更` 逐条声明。

## 旧标准变更

- `plugins/plugins/omnimux-products/src/client/url-import-bar.test.js` :: `ships the seven url-import keys in both dictionaries`
  - 原断言要求 `zh['add.urlImport.success']` 与 `en['add.urlImport.success']` 维持固定成功文案测试表。
  - 变更理由：遵循 Show Don't Tell 原则，正常填充时下方表单字段已直观填入结果，取消 `add.urlImport.success` 状态条播报（仅保留降级与失败提示）。
- `plugins/plugins/omnimux-products/src/client/url-import-bar.test.js` :: `submits on Enter, shows a loading button and answers inline`
  - 原断言匹配源码必须在普通导入成功时调用 `setMessage(t(data.analysis?.mode === 'heuristic' ? 'add.urlImport.degraded' : 'add.urlImport.success'))`。
  - 变更理由：普通成功不再输出冗余成功状态行，`setMessage` 仅保留降级提示（`heuristic`）与错误提示，常规成功清空状态文本。
- `plugins/plugins/omnimux-assets/src/client/GenerationsIntegration.test.js` :: `contains valid i18n locales for generations in both zh and en`
  - 原断言期望 `zh['generations.source.all'] === '全部来源'` 与 `en['generations.source.all'] === 'All Sources'`。
  - 变更理由：依据平台筛选短命名规范，下拉/胶囊首项统一命名为「全部」与「All」，去除冗余维度词缀。
- `plugins/plugins/omnimux-assets/src/client/AssetGrid.test.js` :: `contains complete i18n locales for card actions in zh and en`
  - 原断言期望 `zh['card.addToConversation'] === '添加到会话'`、`zh['card.addedToConversation'] === '已添加'` 与 `zh['select.addToConversation'] === '批量加入会话'`。
  - 变更理由：贯彻全仓「同一件事，处处一样」交互文案标准，将对话加入动作统一为「加入对话 / 已加入 / 批量加入对话」。
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `opens the row preview from the card and from its body`
  - 原断言匹配 `${asset.name} <U+00B7> ${t('card.view')}` 中的中点分隔符。
  - 变更理由：遵循 UI 规范禁用中点（`U+00B7`）作为分隔符，改为单空格分隔。
- `plugins/plugins/omnimux-assets/src/client/CloudAssetsView.test.js` :: `mirrors the approved aria template onto title so hover shows 名称 · 试听/停止`
  - 原断言匹配 `${asset.name} <U+00B7> ${playing ? t('cloud.action.pause') : t('cloud.action.play')}` 中的中点分隔符。
  - 变更理由：遵循 UI 规范禁用中点（`U+00B7`）作为分隔符，改为单空格分隔。
- `plugins/plugins/omnimux-assets/src/client/AssetListRow.test.js` :: `renders 16:10 thumbnails, semantic fallback icons, cleaned descriptions, and updated column`
  - 原断言期望列表行按钮文本为 `'添加到会话'`。
  - 变更理由：贯彻「同一件事，处处一样」交互文案标准，统一为 `'加入对话'`。
- `plugins/plugins/omnimux-assets/src/client/AssetListRow.test.js` :: `sorts rows, routes Space on folder assets to onOpen, handles overflow menu Copy/Tab, and builds drag payload`
  - 原断言期望列表行点击后状态文本为 `'已添加'`。
  - 变更理由：贯彻「同一件事，处处一样」交互文案标准，统一为 `'已加入'`。
- `plugins/plugins/omnimux-assets/src/client/AssetListRow.test.js` :: `AssetsSelectionBar batch-adds selected assets to conversation and resets cooldown when selection changes`
  - 原断言期望批量操作栏文案为 `'批量加入会话'` 与 `'已加入会话'`。
  - 变更理由：贯彻「同一件事，处处一样」交互文案标准，统一为 `'批量加入对话'` 与 `'已加入对话'`。
- `plugins/plugins/omnimux-assets/src/client/AssetPreviewModal.test.js` :: `contains valid modal localization in zh and en`
  - 原断言期望 `en['modal.addToConversation'] === 'Add to Conversation'`。
  - 变更理由：与卡片、生成物、产品库按钮一致，统一英文文案为 `'Add to Chat'`。
- `plugins/plugins/omnimux-assets/src/client/ProductsIntegration.test.js` :: `switches action row buttons dynamically when sourceTab is product`
  - 原断言要求本地动作栏必须包含 `{t('import.button')}`。
  - 变更理由：遵循「此刻没用的就不出现」原则，移除点击只报「即将上线」错误的伪导入资产包按钮。
- `plugins/plugins/omnimux-inspiration/src/client/share-status.test.js` :: `says which asset the share had to leave out, in the row's own language`
  - 原断言期望 `modal.share.mediaUnavailable.video` 与 `.image` 文案包含内部存储与研发追踪编号（`（上游存储问题与内部工单编号）`）。
  - 变更理由：向用户界面隐藏内部研发工单编号与存储系统术语，改为简洁客观的提示文案「云端视频暂不可访问，本次仅分享封面与文案」（及对应图片/英文文案）。
- `plugins/plugins/omnimux-inspiration/src/client/account-monitor-feed-render.test.js` :: `reports a transport-level deconstruct failure instead of leaking a rejection`
  - 原断言要求 `AI 拆解`（`deconstruct`）请求失败时显示 `zh['rivalAccounts.post.attachFailed']`（「添加到会话失败，请稍后重试」）。
  - 变更理由：原报错错用「添加到会话失败」动作词误导用户；改为专用报错键 `rivalFeed.toast.deconstructFailed`（「拆解失败，请稍后重试」 / 「Breakdown failed. Try again.」）。
- `plugins/plugins/omnimux-inspiration/src/client/account-monitor-feed-render.test.js` :: `renders the works as one native-looking timeline, newest first, with hover actions`
  - 原断言要求时间线相对发布时间元素 `.omnimux-rival-timeline-time` 包含中点字符（`U+00B7`）。
  - 变更理由：遵循 UI 规范禁用中点（`U+00B7`）作为分隔符，保留相对发布时间本身。
- `plugins/plugins/omnimux-inspiration/src/client/rival-post-card.test.js` :: `processed card: pill neutral, media grayscale+0.45 on the media element, text dimmed, card opacity stays 1`
  - 原断言期望 `已互动 09:12` 文案中带有中点分隔符（`已互动` + `U+00B7` + `09:12`）。
  - 变更理由：遵循 UI 规范移除中点分隔符，改为单空格分隔。
- `plugins/plugins/omnimux-inspiration/src/client/rival-post-preview-modal.test.js` :: `plays an embeddable post through the official platform player (#3462)`
  - 原断言期望预览框 `title` 包含中点分隔符（`Higgsfield AI` + `U+00B7` + `推特 (X)`）。
  - 变更理由：遵循 UI 规范移除中点分隔符，改为空格分隔。
- `plugins/plugins/omnimux-inspiration/src/client/rival-cards.e2e.test.js` :: `rebuilds the embed without stacking a second card when theme or language changes`
  - 原断言期望点击「标为已处理」后动作栏仅剩 `['original', 'replicate', 'deconstruct']`。
  - 变更理由：落实「按下去有回应，再按能收回」，已处理卡片由 `markDone` 切换为可逆操作 `unmarkDone`（「取消已处理」）。
- `plugins/plugins/omnimux-inspiration/src/client/rival-pool-health-render.test.js` :: `四态收敛为警告图标：正常无标记，冷却/重导入/停止只露图标与悬停原因`
  - 原断言期望冷却悬停文案匹配以中点分隔冷却提示的格式（`冷却中 <U+00B7> <N> 分钟后恢复`）。
  - 变更理由：遵循 UI 规范禁止中点分隔符，改为中文逗号分隔（`冷却中，{n} 分钟后恢复`）。
- `plugins/plugins/omnimux-inspiration/src/client/replicate-cta-toast.test.js` :: `mirrors non-replicating ctaStatus into the existing viewport toast`
  - 原断言匹配未传显式 `{ tone }` 参数的旧调用 `showToast(t(status))`。
  - 变更理由：Toast 语义分级改为由操作结果显式传入 `{ tone: 'info' | 'error' }`，避免通过文案正则误判报错或正常提示。
