# 新增原生 UGC 广告逐镜复刻技能与 `clip-recreate` 协同对齐（#551）

- **工单**：[#551](https://github.com/omnimux-ai/omnimux-client/issues/551)
- **影响范围**：`plugins/plugins/omnimux-market`、`plugins/plugins/omnimux-clip`、`plugins/plugins/omnimux`、`plugins/plugins/omnimux-inspiration`、`plugins/scripts`

## 背景与根因

1. `omnimux-video` 晋级至 `preview` 且打通 `@inspiration/` / `@asset/` 虚拟引用后，市场侧尚缺一套将「三轮确认门控 -> 统一母带配音与词级 ASR 对齐 -> 角色三视图与商品锚定 -> 按出镜对口型与无声 B-roll 分模型并发生片 -> 自动视觉抽检重拍 -> Clip 多轨装配与双帧对照」串联为可重复工作流的原生随包技能。
2. 下游 `omnimux-clip/skills/clip-recreate/SKILL.md` 尚未显式对接上游统一母带音色与视觉抽检约束。

## 实施范围

- 新增 `plugins/plugins/omnimux-market/catalog/skills/ugc-ad-replicate/SKILL.md`：仅引用工作区真实已注册工具与合法 `video_process` 子能力，建立 3 轮门控、统一母带 + `omnimux_speech_to_text` 词级对齐、分镜头生片（`minimax-h3-video` 对口型 vs `video_reverse_prompt` + 无声 I2V）、有上限视觉抽检（单镜最多自动重拍 2 次）及 Clip 双帧对照规范。
- 对齐 `plugins/plugins/omnimux-clip/skills/clip-recreate/SKILL.md` 与 `ugc-ad-replicate` 的协同边界与素材生成约束。
- 在 `catalog/index.json` 与 `catalog/skill-recommendations.json` 末尾同序登记 `sk-omx-ugc-ad-replicate`（`isHot: false`, `isNew: false`），并经 `plugins/scripts/generate-featured-skills.mjs` 重生成 `featured-skills.json`。
- 更新既有精选总数（`36 -> 37`）与「探索更多」余量（`26 -> 27`）测试断言，并新增 `plugins/plugins/omnimux-market/tests/e2e/ugc-ad-replicate-skill.spec.js`。

## 旧标准变更

- `plugins/scripts/generate-featured-skills.test.mjs` :: `GEN-04：真实目录生成的快照仍是 36 条精选 / 6 个场景分类，且与磁盘快照逐字节一致`
  - 原断言：`assert.equal(snapshot.skills.length, 36)`，期望官方精选技能快照固定为 36 条。
  - 必须改的理由：#551 将原生随包技能 `sk-omx-ugc-ad-replicate`（`recommended: true`）正式入库市场目录，使官方货架精选技能由 36 增至 37 条（6 个场景分类不变）。
  - 新期望证据：`assert.equal(snapshot.skills.length, 37)` 与 `generate-featured-skills.mjs --check` 通过。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-01：市场目录 36/36 官方货架技能双语齐备（门禁验收证据）`
  - 原断言：`report.checked === 36`、`report.passed === 36` 及 `/36\/36/`。
  - 必须改的理由：#551 新增第 37 款具备完整中英四字段的官方货架技能 `sk-omx-ugc-ad-replicate`，双语门禁覆盖范围增至 37 条。
  - 新期望证据：`report.checked === 37`、`report.passed === 37` 及 `/37\/37/` 在 `verify-skill-bilingual.test.mjs` 与 `verify:skill-bilingual` 中通过。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-03（故障注入）：缺失字段被定位到 id 与字段名，且不通过`
  - 原断言：`assert.equal(report.checked, 36)`。
  - 必须改的理由：故障注入直接读取磁盘真实目录 `readCatalog()`，#551 入库后该范围实有 37 条官方货架技能。
  - 新期望证据：`assert.equal(report.checked, 37)` 与故障定位断言通过。
- `plugins/scripts/verify-skill-bilingual.test.mjs` :: `GATE-06：CLI 端到端——正常目录 exit 0，故障目录 exit 1 且不空转`
  - 原断言：CLI 输出匹配 `/36\/36/` 且 JSON `checked === 36`、`passed === 36`。
  - 必须改的理由：CLI 执行实际扫描工作区目录，新增 `sk-omx-ugc-ad-replicate` 后正常计数为 37/37。
  - 新期望证据：`/37\/37/` 与 `checked === 37`、`passed === 37` 通过。
- `plugins/plugins/omnimux-inspiration/src/explore/skills/skills-tab.test.js` :: `featured-skills-data: 快照文件格式与约束`
  - 原断言：`assert.equal(snapshot.skills.length, 36, ...)`。
  - 必须改的理由：快照 `featured-skills.json` 由目录生成工具刷新为 37 条官方精选技能。
  - 新期望证据：`assert.equal(snapshot.skills.length, 37, ...)` 与快照一致性测试通过。
- `plugins/plugins/omnimux-market/src/client/skill-recommendations.test.js` :: `shipped configuration covers every recommended skill and validates clean`
  - 原断言：`assert.equal(config.featuredSkills.length, 36)`。
  - 必须改的理由：`skill-recommendations.json` 须与 `catalog/index.json` 全部 `recommended: true` 技能 1:1 对应，#551 后为 37 款。
  - 新期望证据：`assert.equal(config.featuredSkills.length, 37)` 与有序一致校验通过。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景 taxonomy：6 个垂直场景，每个都有成员，36 个技能无未映射孤儿`
  - 原断言：`assert.equal(counts.total, 36)`。
  - 必须改的理由：`sk-omx-ugc-ad-replicate` 归属 `scene-replicate` 场景且标记为官方技能，使官方场景计数总数由 36 增至 37。
  - 新期望证据：`assert.equal(counts.total, 37)` 且 0 孤儿校验通过。
- `plugins/plugins/omnimux-market/src/client/skill-scenario.test.js` :: `场景分类栏：全部 + 6 个垂直场景，数量为真实目录计数`
  - 原断言：`assert.equal(categories[0].count, 36)`。
  - 必须改的理由：「全部」分类展示全部官方上架技能真实计数（#551 后为 37）。
  - 新期望证据：`assert.equal(categories[0].count, 37)` 通过。
- `plugins/plugins/omnimux/tests/e2e/debrand-skills-library.e2e.test.mjs` :: `验证全量快照与目录中零品牌残留，author均为Official且tags无原厂词汇`
  - 原断言：`snapshot.skills.length === 36` 与 `activeSkills.length === 36`。
  - 必须改的理由：#551 上架 `sk-omx-ugc-ad-replicate` 后，快照与激活推荐技能总数同升至 37。
  - 新期望证据：`37` 条数量断言及 provenance/脱敏全量遍历校验通过。
- `plugins/plugins/omnimux/tests/e2e/creatify-skills-library-refactor.e2e.test.mjs` :: `默认呈现全部技能，置顶热门精选(3)、新品上市(6)与探索更多(103)分区`
  - 原断言：`assert.equal(exploreCards.length, 26, ...)`（基于 5 热门 + 5 新品 + 26 探索更多 = 36）。
  - 必须改的理由：`sk-omx-ugc-ad-replicate` 设 `isHot: false, isNew: false`，热门精选（5）与新品上市（5）守恒不变，新增第 37 款进入「探索更多」分区使其由 26 增至 27。
  - 新期望证据：`assert.equal(exploreCards.length, 27, ...)` 在 JSDOM E2E 中通过。
- `plugins/plugins/omnimux-market/tests/e2e/market-hot-picks-new-arrivals-5.spec.js` :: `E2E-3 新品上市专区严格限制为 5 个技能且不与热门精选重叠，总数严格守恒 36`
  - 原断言：`items.length === 36` 与 `items.length - hotItems.length - newItems.length === 26`。
  - 必须改的理由：#551 新增第 37 款非热门/非新品官方技能，总数变为 37，探索更多余量变为 27，热门（5）与新品（5）严格不变。
  - 新期望证据：`37` 与 `27` 数量断言在 `omnimux-market test` 中通过。
- `plugins/plugins/omnimux-market/tests/e2e/market-creatify-cards.spec.js` :: `buildWorkshopCategories() 返回 6 个垂直场景分类，默认全部`
  - 原断言：`assert.equal(cats[0].count, 36)`。
  - 必须改的理由：「全部」分类计数按实际目录动态统计，#551 新增后应为 37。
  - 新期望证据：`assert.equal(cats[0].count, 37)` 通过。
- `plugins/plugins/omnimux-market/tests/e2e/sealeap-external-skills.spec.js` :: `广场「全部」视图严格守恒 36 项，零外部技能泄露；单场景官方置顶在先`
  - 原断言：`assert.equal(totalInAll.size, 36)`。
  - 必须改的理由：#551 新增官方技能纳入广场「全部」视图后，总数为 37 且保持零外部技能泄露。
  - 新期望证据：`assert.equal(totalInAll.size, 37)` 且 `scene-research` / `scene-growth` 官方先行计数不变。
