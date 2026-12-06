# 角色工作台定妆照与多视角提示词规则对齐

- **关联 Issue**：#680
- **影响范围**：`plugins/plugins/omnimux-influencer`、`plugins/docs/contracts`

## 根因与修复摘要

1. 修复 `src/client/domain/prompt-builder.js` 按扁平字典读取嵌套 `taxonomy.prompt_map`（`tiers`、`categories`、`animal_categories`）以及仅遍历 5 项 `category_priority` 的缺陷，对齐全部 18 类人类特征顺序（`HUMAN_PROMPT_ORDER`）与 12 类动物特征顺序（`ANIMAL_PROMPT_ORDER`，含 `animal_categories` 覆盖与空选择默认物种兜底）。
2. 对齐角色定妆照（纯白 `#FFFFFF` 背景 `16:9` 左右双视图）、参考图灵感模式（不锁死原脸、遵循补充描述 > 选中特征 > 参考图优先级）与 8 格多视角设定图（上排 5 张全身视角 + 下排 3 张特写肖像并注入父任务角色特征）。
3. 修复 `src/client/domain/taxonomy.js` 与 `src/client/hooks/useBuilder.js` 中硬编码档位/动物类目裁剪的问题，改为直接由 `option.visibleIn` 驱动可见类目与跨档位锁定保留。
4. 修复 `src/runner.js` 中角色定妆照提交画幅误传 `3:4` 的问题（对齐为 `16:9`），并在多视角生成入口传入 `taxonomy` 以装配父任务特征描述；同步修正工具清单与文案中的 `2x2` / `四宫格` 旧表述。

## 回归验证

### 嵌套词表读取与全量类目可见性

- 输入范围：全部 5 个角色档位（`normal`、`freak`、`total`、`cats`、`dogs`）下 `data/taxonomy.json` 中全部 21 个类目及所有 `visibleIn` 可见选项，以及 25 组确定性随机种子（`20261206` 起）生成的合法角色组合。
- 性质：全部可见类目数量（人类 18 类、猫/狗 12 类）与 `option.visibleIn` 一致，每个选中选项的 `prompt_map` 碎片都能稳定进入提示词，不同组合生成严格不同的 `16:9` 定妆照提示词。
- 属性用例：`plugins/plugins/omnimux-influencer/src/domain/prompt-builder.property.test.js`
- 撤回后失败：在隔离工作树使用 `git stash push` 临时撤回核心修复至基线后运行 `node --test plugins/plugins/omnimux-influencer/src/domain/prompt-builder.property.test.js`，`normal` 档位类目检查失败（`tier "normal" must expose 18 visible categories ... 7 !== 18`），随机组合检查失败（`normal seed=1 missing fragment "Trans woman" for gender:trans_woman`）。
- 恢复后通过：通过 `git stash pop` 恢复修复并固定同一测试文件重跑同一命令，全部 4 组 100% 通过（退出码 `0`）。

### 参考图模式与多视角设定图及运行画幅对齐

- 输入范围：无特征参考图、含特征参考图（人类 `total` 与猫咪 `cats`）、多视角派生（人类含特征与动物空选择）以及 `createInfluencerRunner` 执行 `runCharacterSheet` 与 `runMultiView` 任务链。
- 性质：人类/动物参考图均按灵感参考指令生成而不锁定原脸身份，多视角包含 8 个视角面板并携带父任务特征（且不注入 `tierLead` 或多余动物默认值），`runCharacterSheet` 向生图执行器传入 `aspectRatio: '16:9'`。
- 属性用例：`plugins/plugins/omnimux-influencer/src/domain/prompt-builder.property.test.js`
- 撤回后失败：临时撤回核心修复后运行同一命令，参考图校验失败（实得 `'Using the provided reference photo as strict identity anchor...'`，未匹配 `/only as inspiration/`），执行器校验失败（实得 `'3:4' !== '16:9'`）。
- 恢复后通过：恢复修复后重跑同一命令，参考图、8 格多视角与执行器集成用例全部通过（`pass 4 / fail 0`）。

## 旧标准变更

- `plugins/plugins/omnimux-influencer/src/domain/taxonomy-rules.test.js` :: `filters visible categories between human tiers and animal tiers cleanly`
  - 原断言：`assert.deepEqual(catCats, ANIMAL_CATEGORY_IDS)` 与 `assert.equal(normalCats.includes('freak_head'), false)`。
  - 必须改的理由：旧断言对应被裁剪的硬编码 `CATEGORY_TIERS` 矩阵（猫咪仅露 3 类、常规隐藏 `freak_head`），真实 `data/taxonomy.json` 的 `option.visibleIn` 在猫咪/狗狗档包含 12 个类目、在常规档包含 18 个类目（`freak_head` 含 5 个基础脸型选项）。
  - 新期望证据：断言 `cats` 暴露包含 `ANIMAL_CATEGORY_IDS` 与通用人类外貌类目的全部 12 类、`normal` 与 `total` 暴露全部 18 类（且动物互斥 `ethnicity_origin_base` 保持隐藏），`node --test src/domain/taxonomy-rules.test.js` 通过。
- `plugins/plugins/omnimux-influencer/src/domain/taxonomy-rules.test.js` :: `compiles human, animal, reference, and multi-view prompts cleanly`
  - 原断言：校验不存在于 `data/taxonomy.json` 的 `cat_sphynx`、`domestic cat`、`strict identity anchor` 与 `16:9 horizontal 2x2` 旧简写模板。
  - 必须改的理由：提示词构建已全面对齐规范（双足拟人动物描述、参考图非锁定灵感优先级、16:9 八视角设定图），且 `cat_siamese` 才是真实词表选项 ID。
  - 新期望证据：断言宠物定妆照含 `anthropomorphic bipedal cat`、`Siamese breed features` 与 `white coat fur`、参考图含 `only as inspiration` 与 `Female`、多视角含 `five full-body panels` 与 `three large close-up portraits`，且全量 `omnimux-influencer` 单测通过。
