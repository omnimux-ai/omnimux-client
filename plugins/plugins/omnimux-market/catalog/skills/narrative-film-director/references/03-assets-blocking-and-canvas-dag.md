# 阶段 3：成对资产体系、3D 导演台站位与无限画布编排

本阶段在发起任何视频生成前，先锁定可复用的角色/场景/道具成对资产与多人空间站位，通过预检脚本后落地 OmniMux 无限画布四列 DAG，并完成报价与三镜试生准备。

## 1. 成对资产铁律与不可变状态版本

每个资产均由「稳定文本锚点 + 对应参考图」成对构成，命名建议加语义前缀（`char_` / `loc_` / `prop_` / `staging_`）：

| 资产阵列 | 必填核心字段 | 一致性纪律 |
| --- | --- | --- |
| `assets.characters[]` | `id`, `name`, `identityAnchor`, `actingProfile`, 可选 `baseAssetId`, `stateTag`, `voiceProfileId`, `assetId` | 先用 `assets_search` 查复用；新建定妆图确认后立即调 `assets_create` 入库并回填 `assetId` |
| `assets.locations[]` | `id`, `name`, `anchorDescription`, `lightingState`, 可选 `baseAssetId`, `stateTag`, `assetId` | 产出无人空景底图，锁定四分之三视角空间锚点与真实曝光 |
| `assets.props[]` | `id`, `name`, `appearanceLock`, `scaleRatioNote`, 可选 `baseAssetId`, `stateTag`, `assetId` | 用「相对手掌或桌面比例」写死尺度，单独建档避免被角色图带偏 |

### 三条不可妥协的资产纪律
1. **新状态等于新资产，绝不覆写**：角色受伤、湿身、换装、变老，或同一房间从白天切换至雨夜停电时，**必须新建独立 `id`**，沿用同一个 `baseAssetId` 并赋予唯一 `stateTag`（例如 `baseAssetId: "char_lin"`, `stateTag: "rain-soaked"`）。覆写旧资产会破坏先前全部已生成镜头的参照一致性。
2. **设定板与生片参考分离**：多视角三视图设定板仅用于设计评审与入库归档；连入单镜生图/生视频节点时，优先使用洁净单人正面/半身参考图，避免拼图边框和标注文字污染成片。
3. **把难点提前放进静帧底图，且图片不过两遍模型**：镜头光学性格、夜戏低调压暗与画面中必须清晰可读的文字（招牌/信件/屏幕文字）均应在空景底图和首帧阶段定稿；已经生成合格的底图不要反复丢回生图模型二次全图重绘（容易劣化塑料感），局部状态微调优先只改局部。

## 2. 跨镜站位基线与原生 3D 导演台（`workflow_director`）

### 多人镜站位基线（`blockingBaselines[]`）
只要单镜存在 `>= 2` 名角色同框，其所属场次必须预先建立一份 `blockingBaselines` 记录（单镜正面可见角色常规上限 `3` 人，近景与特写上限 `2` 人，更大群戏拆为正反打或远近层次镜）：
- **`axisLine`**：明确 180° 关系线两端与物理地标（如「餐桌中轴线连接左侧窗与右侧玄关门」）；
- **`cameraSide`**：锁定主摄影机所处的一侧，禁止无交代越轴；
- **`placements[]`**：登记每位在场角色的初始画面位置、朝向与 `lockedByDefault: true`——换镜时凡未明确发生位移的角色全部原样继承，移动角色必须写清起点、终点与耗时。

### 接入 `workflow_director` 3D 导演台
当多人对话、对峙、追逐或打斗需要精准锁死构图与机位时，启用 `directorStage.enabled: true` 并填写 `sceneIds` 与 `fallbackStrategy`：

1. **创建或读取导演节点**：调用 `workflow_director`（`action: "create"` 或 `"read"`）在画布放置 3D 导演台节点；
2. **保存结构化三维站位**：调用 `workflow_director`（`action: "save"`），传入完整符合宿主 Schema 的 `scene`（含 `objects`、`cameras`、`lights`、`shots`、`activeShotId`）与实时 `expected_revision`（每次写前必先 `read` 获取最新版本号，防版本冲突）；
3. **检查浏览器桥接并导出参考**：调用 `workflow_director`（`action: "status"`）：
   - 当返回 `operationsStatus: "available"` 时，可按需执行 `action: "open"` 打开导演台供用户微调，或执行 `action: "export"`（传 `expected_revision` 与 `kind: "image"` 导出构图参考图，或 `kind: "video"` 导出白膜运镜预演），通过 `operation_id` 查询确认完成回执后，将返回的 `outputNodeId` 用 `workflow_connect` 接到下游首帧或视频节点；
   - 当返回 `operationsStatus: "unavailable"` 时，**严禁伪造导出成功**，必须诚实告知当前无导演台浏览器桥接，并按 `fallbackStrategy` 退回结构化站位文字基线与静态构图参考锚点继续推进。

## 3. 生前十项确定性预检

落盘画布生成批次前，将完整制片计划写入 `<workDir>/narrative-film-plan.json` 并运行零依赖校验脚本：

```bash
node <skillDir>/scripts/validate_narrative_film_plan.mjs --plan <workDir>/narrative-film-plan.json
```

退出码非 `0` 时，按每条输出的 `code`、`path` 与 `fix` 逐项修正并重跑，直至 `ok: true`（退出码 `0`）。

## 4. OmniMux 无限画布四列 Swimlane DAG 拓扑

先用 `workflow_list` 查找当前项目画布，没有则调 `workflow_create` 新建（命名如「`<片名>` 剧情影视制片」）。全部节点按从左到右四列排布（列间距约 `420px`，行间距约 `240px`）：

### Column 0（`x: 0`）：双 `.htable` 策划与场记表
通过 `canvas_write_table_node` 落盘两张交互式表格（更新传已有 `node_id`，核对用 `canvas_get_table_node`）：
1. **资产与状态总表**：`资产 ID` / `类型` / `基线 ID` / `状态标签` / `锚点描述` / `光影或比例` / `声线 ID` / `资产库引用`
2. **场次分镜导演表**：`镜号` / `场次` / `幕段` / `时长(秒)` / `景别` / `角度` / `运镜` / `出镜角色` / `台词` / `状态`

### Column 1（`x: 420`）：成对资产锚点与可选 3D 导演台
- 使用 `workflow_node_add`（`material_type: "image"`）导入已入库的角色洁净参考图、无人空景底图与道具图；需新生成则创建生图节点并经用户确认后用 `assets_create` 入库。
- 启用 3D 导演台时，将对应 `workflow_director` 节点及其导出构图节点排布在本列下方，方便下游统一连线。

### Column 2（`x: 840`）：单镜首帧图节点（`KF01`, `KF02`, ...）
- **严格一镜一图**，严禁把多镜拼成宫格或分屏图直接送进视频模型。
- 用 `workflow_connect` 将本镜所需角色状态节点、场景底图、关键道具节点与可选导演台构图参考连入对应首帧节点。
- 连线前核查上游数量是否超过目标模型参考槽位上限；超限时必须向用户说明并确认裁剪策略，禁止静默丢弃参考图。

### Column 3（`x: 1260`）：视频生成节点（`V01`, `V02`, ...）
- 用 `workflow_connect` 将对应首帧节点连至视频节点。
- **修改参数前必查实时目录**：逐节点调用 `workflow_snapshot`（传 `node_id`）或 `omnimux_models_list` 读取真实可用模型、渠道分组与槽位限制，再用 `workflow_node_update` 写入合法参数。

## 5. 报价确认门 3、黄金三镜试生与并发调度

1. **生前报价拦截**：全部节点连线就绪后，先执行 `workflow_run`（`dry_run: true`, `max_points: <预算上限>`），向用户汇报总节点数与预估积分，获明确批准后才执行真实扣费运行。
2. **黄金三镜试生（Pilot Gate）**：首批仅提交 `canvasPlan.pilotShotIds` 中的 3 个代表镜（开场定调镜、核心表演镜、全片支点或打斗镜）调用 `workflow_run`（`node_ids: [...]`），验收人物一致性、光色延续与站位准确性。
3. **分场分批并发**：试生通过后按 `sceneId` 批次、以 `max_parallel`（默认 `4`）推进剩余镜头；需人工介入暂停或取消时调用 `workflow_execution_control`。
4. **优雅降级出口**：若用户只要策划与分镜表，或实时目录当前无可用视频线路，在完成预检通过的 JSON、双 `.htable` 表、资产准备与导演台场景后如实汇报「已停留在策划与画布就绪阶段，未发起视频生成」。
