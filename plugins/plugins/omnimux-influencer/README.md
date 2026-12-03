# omnimux-influencer

OmniMux 角色工作台插件（Alpha）：支持虚拟角色外观定制、多视图四宫格生成、动作迁移/物品替换/同款复刻视频创作，以及右侧独立「模型配置」Tab，全链路通过执行中枢（`omnimux`）调用图像、视频与多模态规划模型。

## 当前已实现能力

- **角色设计（Character Design）**：支持 5 档角色类型（`normal` / `quirky` / `extreme` / `cat` / `dog`）、18 类特征选择、互斥与宠物专属校验、随机搭配、可选参考图生成角色定妆照及 16:9 多视图四宫格（经 Hub `imageGenerate`）。
- **动态视频（Motion Video）**：
  - `动作迁移`（Motion Transfer）：角色参考图 + 动作视频，结合 `influencer-motion-reverse` / `influencer-motion-rewrite`（Hub `headlessSkill`）与 40 组视觉/动作风格预设生成视频（经 Hub `videoGenerate`）。
  - `物品替换`（Object Swap）：替换主体视频中的目标人物、服装或物体（经 `influencer-object-swap` + `videoGenerate`）。
  - `复刻同款`（Recreate）：支持三阶段可取消 AI 规划流水线（视频解析 → 参考图重绘 → 合成 `@图 N` 提示词），支持纯文本回退与门禁校验（复刻提交至 `videoGenerate` 时仅传递角色/首帧参考图）。
- **灵感库 / 历史记录 / 模型配置（Explore / History / Models）**：
  - 右侧新增「模型配置」Tab，实时读取 Hub `/omnimux/model-catalog`，按 5 个角色槽位（角色生图与多视图、动态视频、同款复刻重绘、动作/替换规划、复刻分析合成）独立选择模型与渠道分组，支持参数能力显示、下线告警与一键回退默认。
  - 生成角色定妆照（含参考图生成）后自动写入资产库「角色」分类（`assetLibrary` `type: 'character'`），派生 16:9 多视图后自动追加至同一角色资产，并支持幂等**保存到资产库**（含删库后重建兜底）、**存为本地预设**及参考图直接回选复用。

## 双面交付

- **UI Surface**：通过 `window.__omnimuxSidebar.registerExploreItem` 注册至左侧「更多」菜单，并打开 `dsh-better-sidebar` 工作台页签（`omnimux-influencer:workbench`）。
- **HTTP Surface**：挂载于 `/omnimux/influencer/*`（`auth: 'required'` 与本地写源校验），本地状态与媒体落盘于 `$DSH_HOME/omnimux/influencer/`。
- **Agent Tool Surface**：注册 10 个 `influencer_*` 工具，共享领域服务与持久化存储，删除任务强制校验 `confirm: true`。
