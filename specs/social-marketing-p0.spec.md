# 社交营销内容自动化 P0 轻量化口径对齐

本规格记录 P0 轻量化定位对齐变更（社交营销内容自动化作为主线定位，TikTok 带货作为其中一项核心跨境专题板块），范围包括 `README.md`、`docs/README.zh-CN.md`、默认预设 `omni-agent` 文案，以及 `plugins/presets/omni-agent/preset-shelf.json` 和 `plugins/plugins/omnimux-market/catalog/preset-skills.json` 中 `omni-agent` 与 `tiktok-agent` 货架展示名和描述同步。变更不修改 `presetId`、工具绑定、技能数量或历史别名解析规则。

## 假设

更新 `omni-agent` 与 `tiktok-agent` 的技能货架展示名（`全域社媒营销自动化操盘手` 与 `TikTok 带货专题操盘手`）以及 README 和预设描述文案，能够保持现有预设标识（`omni-agent`、`tiktok-agent`）、历史别名解析（`TikTokAgent`、`tiktok`、`全能社媒操盘手`、`omni`、`omni-social-agent`）、技能数量与 Cordis 预设结构完全兼容不变。

## 证伪方式

若 `skill-picker-logic.test.js`、`preset-skill-lookup.test.js`、`verify-agent-presets.test.mjs`、`verify-test-standard-declarations.mjs` 或 `scripts/prepush-check.mjs` 任一检查失败（例如别名解析断裂、预设元数据缺失、预设构建不幂等，或仍存在未声明的既有测试断言改动），则上述假设被推翻。

可执行验证命令：

- `node plugins/scripts/verify-test-standard-declarations.mjs . origin/main`
- `node --test plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js plugins/scripts/verify-agent-presets.test.mjs plugins/plugins/omnimux-market/src/client/preset-skill-lookup.test.js`
- `node scripts/prepush-check.mjs`

## 旧标准变更

- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `mode === agent resolves tiktok-agent as original skill shelf fallback`
  - 原断言：`assert.equal(agentBinding.name, 'TikTok 运营操盘手')`
  - 变更理由：P0 轻量化定位对齐将 `tiktok-agent` 在技能货架中的展示名调整为 `TikTok 带货专题操盘手`（明确其作为社交营销内容自动化下的核心跨境专题板块），`presetId`、回退绑定行为与技能列表保持不变。
  - 新期望证据：展示名断言更新为 `assert.equal(agentBinding.name, 'TikTok 带货专题操盘手')`，其余 `presetId` 与 `skills.length` 等结构断言保持不变，本地 `node --test plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` 通过。

- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `getPresetSkillBinding resolves tiktok-agent, TikTokAgent and 全能社媒操盘手`
  - 原断言：`assert.equal(binding.name, 'TikTok 运营操盘手')`
  - 变更理由：同步 `plugins/plugins/omnimux-market/catalog/preset-skills.json` 中 `tiktok-agent` 货架展示名为 `TikTok 带货专题操盘手`，历史别名 `TikTokAgent`、`tiktok`、`全能社媒操盘手` 的解析契约保持兼容不变。
  - 新期望证据：展示名断言更新为 `assert.equal(binding.name, 'TikTok 带货专题操盘手')`，全部别名解析断言原样保留，本地 `node --test plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` 通过。

- `plugins/plugins/omnimux-market/src/client/skill-picker-logic.test.js` :: `getPresetSkillBinding resolves omni-agent and omni-social-agent`
  - 原断言：`assert.equal(binding.name, '全域社媒操盘手')`
  - 变更理由：P0 轻量化定位对齐将默认预设 `omni-agent` 的技能货架展示名更新为 `全域社媒营销自动化操盘手`，与 `plugins/presets/omni-agent/preset-shelf.json` 及 `plugins/plugins/omnimux-market/catalog/preset-skills.json` 保持一致（`plugins/presets/omni-agent/preset.yml` 保持 `name: OmniMux` 并同步更新 `description`），`presetId`、`skills.length` 与别名解析不变。
  - 新期望证据：展示名断言更新为 `assert.equal(binding.name, '全域社媒营销自动化操盘手')`，其余结构与别名断言原样保留，本地 `skill-picker-logic.test.js`、`preset-skill-lookup.test.js` 与 `verify-agent-presets.test.mjs` 全部通过。
