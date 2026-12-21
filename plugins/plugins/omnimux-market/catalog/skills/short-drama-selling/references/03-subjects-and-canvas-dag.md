# 阶段 3：四主体库建档与 OmniMux 无限画布四列 DAG 编排

在生成任何分镜图或视频前，必须先锁定稳定主体资产并完成确定性预检，再通过 OmniMux 无限画布工具落地可视化、可单镜重跑的 Swimlane DAG。

## 1. 四主体库（Subject Libraries）先于分镜

不要让每个分镜提示词重复手写人物长相、房间陈设和商品外观。按四个独立数组建档，分镜只引用 ID：

| 主体库 | JSON 字段 | 核心内容 | 跨剧复用策略 |
| --- | --- | --- | --- |
| 角色库 | `subjects.roles[]` | `id`, `name`, `identityAnchor`（固定英文外貌锚点，全剧一字不改）, `roleType`, `wardrobe`, `voiceProfileId`（`unified-dub` 必填）, `assetId` | 优先用 `assets_search` 查找可复用配角；换题材重拍时仅重绘主角，大幅降低抽卡与漂移 |
| 场景库 | `subjects.scenes[]` | `id`, `name`, `anchorDescription`, `lightingTone`, `timeOfDay`, `assetId` | 建立无人空景板作为同一场戏的环境锚点，防止桌椅和光线跨镜跳变 |
| 商品与道具库 | `subjects.productProps[]` | `id`, `name`, `appearanceLock`, `sizeRatioNote`（相对手掌或桌面比例）, `handlingRule`, `mustNotChange` | 独立保存用户实拍原图作为只读质检基准，不与 AI 生成图混放 |
| 证据道具库 | `subjects.proofObjects[]` | `id`, `name`, `evidenceId`, `overturnsMisunderstanding`, `visualDescription` | 明确每件证据物在剧情中推翻了哪个误解，便于审镜对齐 |

### 角色设定板与生片参考图分离原则
- 多视图设定板（正面/侧面/背面/表情）只用于设计建档、资产归档与人工评审。
- 进入单镜视频或首帧生成节点时，优先传入拆出的**洁净单人正面/半身参考图**，避免多格拼图边框和三视图文字污染视频首帧。
- 若使用新建角色图，确认合格后立即调用 `assets_create` 入库，回填 `assetId` 方便后续集数与画布复用。

## 2. 生前预检与画布落地前置条件

将完整的计划写入 `<work_dir>/drama-selling-plan.json` 后，必须先运行零依赖校验脚本：

```bash
node <skill_dir>/scripts/validate_drama_selling_plan.mjs --plan <work_dir>/drama-selling-plan.json
```

退出码非 `0` 时，按返回的 `code`、`path` 与 `fix` 逐项修正并重跑，直到 `ok: true`（退出码 `0`）。

## 3. 无限画布四列 Swimlane DAG 拓扑

使用 `workflow_list` 检查是否已有当前项目画布；无现成画布时调用 `workflow_create` 新建（命名示例：「`<商品名>` 短剧带货」）。全部节点按从左到右四列排布（列间距约 `420px`，行间距约 `240px`），避免连线交叉：

### Column 0（`x: 0`）：策划与分镜控制表（`.htable`）
用 `canvas_write_table_node` 创建两张可交互表格供用户在画布左侧直接审稿和追踪：
1. **主体与证据资产表**（建议列）：
   - `主体 ID` (`text`) / `类型` (`text`: 角色/场景/商品/证据) / `名称` (`text`) / `锚点描述` (`text`) / `对应证据` (`text`) / `参考资产` (`attachment`: `[{assetId, name, kind}]`)
2. **短剧分镜与台词表**（建议列）：
   - `镜号` (`text`) / `幕段` (`text`) / `时长(秒)` (`number`) / `出镜角色` (`text`) / `产品策略` (`text`) / `保真模式` (`text`) / `台词或旁白` (`text`) / `证据 ID` (`text`) / `状态` (`text`)

后续更新表格用 `canvas_write_table_node` 传已有 `node_id` 覆写，读回核对用 `canvas_get_table_node`。

### Column 1（`x: 420`）：四主体锚点节点
- 商品实拍原图：用 `workflow_node_add`（`material_type: "image"`, `source` 指向 `products_read_media` 获取的本地路径或 `assetId`）导入为独立只读基准节点。
- 角色洁净单人参考图、无人场景空景板、可选证据道具图：已入库则导入既有 `assetId`，需新生成则创建 `image` 生成节点并连线确认。

### Column 2（`x: 840`）：分镜首帧图节点（单镜一图，严禁拼图）
- 每个分镜创建一个 `image` 节点（`KF01`, `KF02`, ...），禁止把两个分镜拼成左右分屏对比图或九宫格直接当视频首帧。
- 用 `workflow_connect` 把本镜涉及的角色节点、场景节点（以及 `productMode !== "none"` 且非 `real_overlay_full` 的商品节点）连接到首帧节点。
- 当参考图数量超过目标模型槽位上限时，向用户明确说明并确认裁剪或切换支持多参考的模型，禁止静默丢图。

### Column 3（`x: 1260`）：分镜视频生成节点
- 为需要动态演绎的镜头创建 `video` 节点（`V01`, `V02`, ...），用 `workflow_connect` 将对应首帧节点连至视频节点。
- **降本原则**：纯静态产品大展示镜（`real_overlay_full` / `real_footage`）可直接标记跳过视频模型，交由 Clip 以真实原图或实拍素材做微推拉合成，不浪费积分。
- **线路与报价核验**：修改视频节点参数前，必须先调 `workflow_snapshot`（传 `include_nodes: true` 或指定 `node_id`）读取真实可用模型、分组与报价指纹，再通过 `workflow_node_update` 写入合法参数。

## 4. 报价确认、三镜黄金试生与并发调度

1. **生前报价拦截**：全部节点连线完成后，先调用 `workflow_run(dry_run: true, max_points: <预算>)` 输出预估积分清单与待跑节点数，等用户明确批准后再执行真实生成。
2. **三镜黄金试生（Pilot Gate）**：批准后先挑 3 个代表性节点调用 `workflow_run(node_ids: [hookNodeId, reversalNodeId, revealNodeId])`：
   - 检验人物脸型/服装跨镜是否稳定；
   - 检验商品外观、比例或手部交互是否合理；
   - 检验声音/口型路线效果是否符合预期。
3. **分批并发扩展**：三镜试生验收通过后，再对其余节点按 `max_parallel: 4` 分批执行 `workflow_run`（遇排队或需人工调整时用 `workflow_execution_control` 暂停或取消）。
4. **仅规划降级出口**：若用户明确只要策划脚本，或实时目录当前无可用视频模型，在完成 `.htable` 表格、校验通过的 JSON 与 Column 1 资产准备后如实汇报「已停留在策划与分镜表阶段，未发起视频生成」。
