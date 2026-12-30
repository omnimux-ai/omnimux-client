# 统一内置素材检索入口与双语检索升级（P0）

## 假设

`omni-agent` 在跑创作任务时没有优先利用内置创意模板（402 套）、营销预设（222 款）、本地及随包公共素材（6,375+ 条）与灵感库，根因不是素材缺失，而是五处串联失效：

1. 首轮可见性盲区：`omnimux_creative_templates_search`、`omnimux_creative_template_get`、`omnimux_marketing_presets_search`、`assets_search`、`inspiration_search` 均落在懒加载域内，冷启动首轮对 `omni-agent` 不可见，模型倾向直接手写提示词。
2. 检索算法过于脆弱：四套检索均采用整串 `.includes()` 子串匹配，中文口语化多词组合（如「美妆护肤口红种草视频」「SaaS软件录屏演示」）几乎全量零命中。
3. 字段索引与详情回传缺失：创意模板检索未索引 `promptZh`（395/395 条存在中文提示词，而 386/395 条 `prompt` 为英文）及精选应用的 `descZh`/`descEn`，详情未返回 `promptZh`、`videoVariants` 和 `manifest`；营销预设工具文案仍停留在旧数量 `96/75/20`。
4. 本地遮蔽公共库：`assets_search` 与 `inspiration_search` 在本地命中至少 1 条时默认跳过随包公共素材与云端灵感，且零命中不返回可用分类线索（facets）。
5. 虚拟引用解析缺口：发现页模板引用 `@materials/templates/<id>.tpl` 未纳入 `virtual-ref-parser.js` 识别范围。

## 证伪方式

1. 构造 10 条典型中文电商与短视频创作查询（美妆口红种草、SaaS 录屏演示、防摔硬核测评、女装模特试穿、3D 广告牌视效、黄金前 3 秒钩子、痛点到解决方案脚本、街头采访反转、微距特写质感、咖啡抹茶开箱），在真实随包 402 条创意模板与 222 款营销预设上对比旧单串 `.includes()` 与新 `omnimux_catalog_search` 的命中率与排序结果。
2. 在真实 Cordis 与 DSH `ToolStep` 装配测试中验证 `omnimux_catalog_search` 首轮可见、市场专家可复用且 `omni-agent` 首轮工具数与字符数仍保持 50% 以上缩减。
3. 运行 `verify:tools`、`test-agent-tools.mjs --all --budget`、`verify:host-kit`、`presets:verify`、`verify-decision-research.mjs` 与 `prepush:check`，验证工具契约三方一致、预算未超限、Schema 无禁用关键字且无公开仓越界内容。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture, contract
- 决策边界：跨 `@omnimux/host-kit` 共享检索导出接口、`omnimux` Hub 常驻统一只读工具 `omnimux_catalog_search` 契约、`omnimux-assets` 与 `omnimux-inspiration` 只读检索接缝及 `omni-agent` 首轮提示词契约。

### Open Design (nexu-io/open-design)

- 来源：nexu-io/open-design
- 固定版本：aab2390249f4ec90277dee0da01fb5d39ab9d695
- 证据引用：https://github.com/nexu-io/open-design/blob/aab2390249f4ec90277dee0da01fb5d39ab9d695/packages/agent/src/prompts/system-prompt.ts ; https://github.com/nexu-io/open-design/blob/aab2390249f4ec90277dee0da01fb5d39ab9d695/packages/agent/src/tools/search-plugins.ts ; https://github.com/nexu-io/open-design/blob/aab2390249f4ec90277dee0da01fb5d39ab9d695/packages/agent/src/tools/read-plugin-file.ts
- 证据等级：source-read
- 许可证核验：AGPL-3.0（仅借鉴分层发现架构思想，零代码复制，全部实现原创）
- 借鉴点：常驻轻量发现入口配合强约束首轮检索指令，采用「列表摘要 + 按 ID 读取完整详情」两阶段渐进披露，零命中回传分类线索避免盲猜。
- 不采用及原因：不采用其将全部插件清单按分类平铺进每轮 system prompt 的做法，因 OmniMux 内置条目达 7,000+，静态注入会严重膨胀首轮上下文与破坏提示缓存。
- 反面样本或已知限制：其源码级静态检索仍以简单匹配为主，且依赖前端显式绑定或固定目录；超过数百条后列表平铺会导致 prompt 体积线性膨胀。

### OpenReel Video (Augani/openreel-video)

- 来源：Augani/openreel-video
- 固定版本：ed150e8900a6b75713d4fd57418ea132e1a0a888
- 证据引用：https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/packages/agent/src/lazy-tool-groups.ts
- 证据等级：source-read
- 许可证核验：MIT（仅对标懒加载工具域设计模式，零代码复制，全部实现原创）
- 借鉴点：垂直领域工具按需激活以压低首轮 schema 负担，同时保留最小只读发现入口避免冷启动失明。
- 不采用及原因：不采用仅靠关键词静态硬映射解锁整组写入工具的做法，保持 OmniMux 现有 18 域确定性激活模型，仅新增单个只读常驻统一检索入口。
- 反面样本或已知限制：若只隐藏写/搜工具而不提供跨桶只读发现入口，Agent 在首轮往往跳过工具激活直接手写内容，导致内置资产利用率低下。

### 备选方案与权衡

| 方案 | 核心机制 | 优点 | 缺点与风险 | 结论 |
|---|---|---|---|---|
| 基于现状最小改动（仅升级四套底层检索，不新增常驻入口） | 保留现有懒加载边界，只在各插件内替换检索打分逻辑 | 工具数量零变化，改动面最小 | 首轮仍对 `omni-agent` 不可见，模型依然大概率跳过检索直接手写 | 不采用 |
| 将 `inspiration` 与 `assets` 整域改为首轮常驻 | 把模板、预设、素材与灵感全部工具放入常驻列表 | 无需新增统一入口即可搜到全部工具 | 首轮 schema 骤增 20+ 工具且混入破坏性写操作，挤占上下文预算并扩大误写面 | 不采用 |
| 新增统一轻量常驻只读入口 `omnimux_catalog_search` 并升级四套双语检索（选定） | 共享 `@omnimux/host-kit/catalog-search` 双语引擎，在 Hub 新增单个非托管只读工具并行搜四桶并支持 `detail_id` 直读 | 定义体积 ≤ 1500 字符，同时服务 `omni-agent` 与市场专家，保留 18 域边界完整，解决冷启动失明与中文召回 | 需维护跨插件只读接缝 `searchAssets` / `searchInspirations` 并对云端灵感做 3 秒超时与显式状态隔离 | 选定 |

### 证伪条件与最小验证

- 推翻条件：若在 10 条典型中文电商/短视频测试词中，新统一检索未能使至少 8/10 查询命中相关内置素材并显著优于旧 `.includes()` 基线，或新增工具导致 `omnimux` 上下文体积突破 `budget.mjs` 门禁，或破坏 `omni-agent` 首轮 >50% 体积缩减测试，则本方案不成立。
- 最小实验：运行 `host-kit`、`omnimux`、`omnimux-assets`、`omnimux-inspiration`、`omnimux-market` 自动化单测（含 10 条中文场景前后召回对照）、`verify:tools`、`test-agent-tools.mjs --all --budget`、`presets:verify` 与 `prepush:check`。
- 原创与许可证声明：全部新增源码、测试与文档均为 OmniMux 仓内原创实现，未复制任何第三方仓库代码；外部仓库仅用于架构模式只读对标。

## 旧标准变更

- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers media, text, identity, attachments, and catalog seams in a stable order`
  - 原断言：`official: { mount: false }` 时精确工具列表不含 `omnimux_catalog_search`。
  - 必须改的理由：本次按规格在 Hub 中枢新增 1 个非托管常驻只读统一检索工具 `omnimux_catalog_search`，紧随 `mountTemplatesTools(ctx)` 注册，不依赖外部网关鉴权或门控开关。
  - 新期望证据：精确列表中在 `omnimux_creative_template_get` 后新增 `omnimux_catalog_search`，`apply.test.js` 在隔离 `DSH_HOME` 下 15/15 通过，`verify:tools` 验证 244 个工具三方零漂移。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
  - 原断言：默认注册工具总数为 `58`。
  - 必须改的理由：Hub 默认注册工具因新增 `omnimux_catalog_search` 由 `58` 个增至 `59` 个。
  - 新期望证据：断言更新为 `59` 且包含 `omnimux_catalog_search`，与 `dsh.manifest.json`（59 个）及 `plugin-agent-tools-inventory.md`（244 个，其中 `omnimux` 59 个）严格对齐。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `disables all gated capabilities when gate.enabled is false`
  - 原断言：`gate.enabled: false` 时本地非受控工具总数为 `7`。
  - 必须改的理由：`omnimux_catalog_search` 为纯只读本地与接缝聚合入口（与 `omnimux_creative_templates_search`、`omnimux_marketing_presets_search` 同级），不调用受门控的外部模型供应商，因此在关闭门控时仍保持注册，数量由 `7` 增至 `8`。
  - 新期望证据：断言更新为 `8`，`apply.test.js` 在隔离 `DSH_HOME` 下 15/15 通过。

## 回归验证

### 创意模板默认摘要字段合同

- 输入范围：默认无参调用 `queryCreativeTemplates()` 以及显式传入 `includeZhSummary: true` 的调用。
- 性质：默认调用严格保持既有 9 个摘要字段集合不变，中文提示词仍参与双语检索打分且仅在 `includeZhSummary: true` 时附加 `promptZhSummary` 与 `description`。
- 原回归：`plugins/plugins/omnimux/src/templates/data.test.js`
- 覆盖边界：原用例直接断言 `Object.keys(summary)` 等于既有 9 字段集合，配合 `plugins/plugins/omnimux/src/templates/tools.test.js` 验证默认无额外键且 `includeZhSummary: true` 附带 `promptZhSummary`。历史撤回验证未单独重跑；在合入修复前 CI `Plugin tests (hub)` 中该用例因新增 `promptZhSummary` 与 `description` 明确失败，修复后重跑全部通过。

### 短 ASCII 字符子串检索合同

- 输入范围：公共资产目录 `cloud.search({ q })` 中长度为 1 至 2 字符的显式 ASCII 查询（如 `a`、`in`）与同义词扩展项（如 `cat`、`man`、`ui`）。
- 性质：显式短查询保持子串兼容，而所有同义词扩展项继续强制双端整词边界，避免 `cat` 误撞 `catch`/`catalogue` 或 `ui` 误撞 `build`。
- 原回归：`plugins/plugins/omnimux-assets/src/client/character-filter-catalog.test.js`
- 覆盖边界：原用例直接断言拉丁美洲角色行上 `q: 'in'` 的计数与子串语义一致（54 条），且不匹配全部行；修复前 CI `Plugin tests (rest)` 中返回 `45 !== 54` 失败，修复后重跑全部通过。同义词双端整词边界由 `plugins/packages/host-kit/test/catalog-search.test.mjs` 与独立评审复核覆盖。

### 市场专家工具域非托管白名单对齐

- 输入范围：仓库内所有活跃插件 `dsh.manifest.json#capabilities.tools` 与 `resolveManagedToolDomain` 的分类结果。
- 性质：`omnimux_catalog_search` 作为 Hub 常驻只读核心工具保持非托管，同时在 `omnimux` 与 `omnimux-market` 两侧白名单测试中同步登记，其余托管工具不逃逸。
- 原回归：`plugins/plugins/omnimux-market/src/tests/expert-tool-scope.test.ts`
- 覆盖边界：原用例在编译产物 `lib/tests/expert-tool-scope.test.js` 上扫描全部插件清单；修复前 CI `Plugin tests (market-inspiration)` 报 `omnimux:omnimux_catalog_search` 逃逸失败，修复并同步白名单重建后重跑全部通过。
