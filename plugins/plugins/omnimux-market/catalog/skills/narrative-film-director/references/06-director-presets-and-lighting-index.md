# 按需速查：12 组导演机制原型、8 套布光与戏型调度反查

仅在阶段 2 选定视听圣经或阶段 4 挑定单镜机位时按需读取。所有原型均为电影工业公开视听手法的机制抽象，参数用于选型台决策，写入提示词的一律是可观察的光学、空间与光影结果。

## 1. 12 组导演机制原型与反例冲突表

选择 `primaryPreset` 后，若借用 `borrowedDimensions[]`，**严禁**选择「反例冲突对」列中的相邻原型（生前校验脚本会自动拦截）：

| ID | 名称 | 核心视听机制 | 最适用戏型 | 反例冲突对（禁同主借或同镜混用） |
| --- | --- | --- | --- | --- |
| `kubrick-geometry` | 几何压迫 | 广角单点透视、匀速推进、建筑几何吞没人物 | 制度寓言、心理惊悚、科幻秩序 | `fincher-clinical` |
| `fincher-clinical` | 临床精密 | 长焦冷峻构图、精密轨道随动、低调均匀冷灰 | 写实犯罪、程序悬疑、冷峻夜戏 | `kubrick-geometry` |
| `spielberg-reaction` | 反应先行 | 先拍观察者的脸再揭奇观、光束调度明确情感落点 | 冒险成长、温情家庭、高情感戏剧 | `nolan-crosscut`, `park-chan-wook-formal` |
| `hitchcock-suspense` | 信息悬念 | 先让观众知晓危险、利用等待与视角错位拉长张力 | 跟踪潜入、日常威胁、密室对峙 | `scorsese-momentum` |
| `nolan-crosscut` | 交叉加压 | 跨时间线或跨空间平行剪辑、大画幅尺度与脉冲节奏 | 灾难营救、双线危机、宏大结构 | `spielberg-reaction` |
| `wong-kar-wai-drift` | 滞留抒情 | 狭小空间前景遮挡、手持原地犹疑、饱和霓虹余晖 | 都市疏离、情感错过、私密记忆 | `scorsese-momentum` |
| `scorsese-momentum` | 欲望推进 | 稳定器长镜紧贴人物推进、声画情绪高抬后骤然静默 | 群像生态、都市野心、道德滑坡 | `hitchcock-suspense`, `wong-kar-wai-drift`, `villeneuve-monolith`, `hou-hsiao-hsien-static` |
| `kurosawa-epic` | 风雨群像 | 长焦横向压缩队列、天气直接作用于身体、等待长于爆发 | 古装冲突、群体博弈、风雪夜战 | `hou-hsiao-hsien-static` |
| `villeneuve-monolith` | 巨物静默 | 极简巨构与雾尘遮蔽、微弱尺度锚点、低频空间压迫 | 硬核科幻、末世废土、神秘仪式 | `scorsese-momentum` |
| `zhang-yimou-color` | 色彩叙事 | 高纯度单色场域主导情绪章节、对称仪式构图与动势丝绸 | 东方史诗、仪式冲突、章节分明剧情 | `hou-hsiao-hsien-static` |
| `hou-hsiao-hsien-static` | 静观留白 | 远距固定机位、门框画中画、让事件自然进出画框不追拍 | 家庭变迁、克制日常、时代观察 | `scorsese-momentum`, `kurosawa-epic`, `zhang-yimou-color` |
| `park-chan-wook-formal` | 形式调度 | 精密构图转场与反常俯仰机位、冷冽美学包裹强冲突 | 复仇悬疑、黑色反转、精密机关 | `spielberg-reaction` |

> 上述反例冲突规则与 `scripts/validate_narrative_film_plan.mjs` 内置冲突表保持严格同步。

## 2. 8 套常用布光结构与光比色温

| 布光方案 ID | 主/辅/轮廓结构 | 光比与反差 | 暗部色偏倾向 | 适用场景 |
| --- | --- | --- | --- | --- |
| `natural-window-soft` | 单侧窗光为主，墙面自然反光补光，无人工轮廓光 | 2:1 至 3:1 | 中性灰绿或冷青 | 日常对话、观察纪录片、克制文戏 |
| `lowkey-practical-night` | 画面内台灯/路灯/门缝作唯一主光，压暗无灯区 | 6:1 至 8:1 | 压实深青蓝黑 | 写实夜戏、犯罪潜入、悬疑审讯 |
| `chiaroscuro-split` | 侧方 90° 硬主光劈脸，极弱辅光留出半张暗脸 | 8:1 以上 | 浓重暖褐黑或墨蓝 | 内心撕裂、反派亮相、黑色反转 |
| `golden-backlight-dust` | 低角度暖金侧逆穿透尘雾，拉出地面长投影 | 4:1 至 5:1 | 冷蓝灰阴影 | 动画混合媒介、黄昏追逐、重逢告别 |
| `overhead-institutional` | 高位冷白荧光灯顶光，少辅光压出眼窝阴影 | 4:1 至 6:1 | 灰绿冷青 | 走廊审问、医院办公、制度压迫 |
| `neon-wet-contrast` | 双色霓虹实景光互为冷暖侧光，湿地面承接反射 | 5:1 至 7:1 | 墨青与洋红暗部 | 赛博夜街、港风新黑色、雨夜情绪戏 |
| `overcast-flat-realism` | 阴天漫射天光顶侧均匀落光，无生硬阴影边缘 | 1.5:1 至 2:1 | 低饱和石板灰 | 纪实外景、现实压抑、无修饰清晨 |
| `epic-storm-silhouette` | 乌云透光背逆压低主体亮度，雨雾轮廓分层 | 5:1 至 8:1 | 冷铁灰蓝 | 荒原对峙、风暴战前、巨物史诗 |

## 3. 8 类核心戏型调度反查

| 戏型 | 推荐镜头家族 | 机位与景别策略 | 推荐布光方案 | 剪辑与声音要点 |
| --- | --- | --- | --- | --- |
| 悬疑对峙 | 标准偏中长焦 | 锁死关系线正反打，逐轮缩紧景别逼近 | `lowkey-practical-night` | 保留沉默停顿，高潮前切入短静默 |
| 密室群像 | 广角建立 + 中焦切镜 | 必先建 `blockingBaseline` 与 3D 导演台站位 | `natural-window-soft` | 靠视线落点交代站位，禁 3 人同挤近景 |
| 犯罪夜戏 | 长焦压缩 + 克制缓推 | 低曝光烤进空景底图，裁掉天空避泛蓝 | `lowkey-practical-night` | 硬切利落，放大门锁与脚步拟音 |
| 史诗冲突 | 广角尺度 + 长焦压队列 | 先立空间罗盘宽景，再切风雨身体局部 | `epic-storm-silhouette` | 等待节奏长于爆发，低频环境声托底 |
| 东方动作 | 中焦跟拍 + 贴地广角 | 写清三锚点与攻防帧链，禁僵硬定格 | `golden-backlight-dust` | 动作顺接不靠碎剪掩盖穿模 |
| 温情日常 | 标准自然视角 | 平视中景留白，克制手持微弱呼吸 | `natural-window-soft` | 允许 J/L 音桥平滑转场，轻配乐退后 |
| 科幻秩序 | 广角单点或长焦孤立 | 人物仅占画面小面积，留足建筑尺度锚 | `overhead-institutional` | 匀速克制推进，强化机械底噪与空间混响 |
| 观察纪实 | 标准人眼焦段 | 6 至 12 秒长镜，固定或微弱手持呼吸 | `overcast-flat-realism` | 现场环境声主导，每镜交代真实空气感 |
