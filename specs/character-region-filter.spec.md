# 角色新增「地区」筛选维度（亚洲 / 欧美 / 非洲 / 拉美 / 中东）

## 关联需求与范围

- 关联 Issue：#1100
- 目标：在云端角色筛选栏新增「地区」筛选维度（位置紧跟「类型」、位于「性别」之前），完整标注 353 位数字人（亚洲 / 欧美 / 非洲 / 拉美 / 中东），70 位非数字人角色（动物拟人 / 奇幻世界 / 流行网梗）不写入 `meta.dims.region`，并保持向后兼容与稳定排序。
- 维度契约：
  - 顺序：`['type', 'region', 'gender', 'age', 'figure', 'name', 'industry', 'scene', 'pose', 'outfit']`
  - 选项与双语映射：`Asia`（`asia` / `1asia` / `亚洲`）、`Europe & America`（`europe_america` / `1europe_america` / `欧美`）、`Africa`（`africa` / `1africa` / `非洲`）、`Latin America`（`latin_america` / `1latin_america` / `拉美`）、`Middle East`（`middle_east` / `1middle_east` / `中东`）
  - 统计口径：353 条 `digital-human` 行（亚洲 102、欧美 94、非洲 44、拉美 67、中东 46）全部标注；`manifest.json` 中 `region.total` 等于角色总数（423），与「全部」清空该维度筛选语义一致。

## 假设

1. 既有 `omnimux-assets` 的 `meta.dims`、查询参数 `dims` 与网关快照投影机制可直接承载第 10 个维度 `region`，无需改动 HTTP 路由契约、客户端状态机或新增持久化存储。
2. 353 位 `type === 'digital-human'` 角色封面缩略图可按真实画面人物特征归入上述 5 个粗分地区且每项计数大于 0；非人类角色不写入 `region`，在 `全部` 时保留展示，选中任一地区时自然被过滤。
3. 网关快照若尚未携带 `region`，客户端 `characterDimensionsOf` 会自动隐藏 `region` 选项空维度；旧客户端读取含 `region` 的新快照时只渲染其已知维度，不会崩溃。

## 证伪方式

1. 静态与目录契约校验：`character-dimensions.test.js` 验证维度顺序、token 与双语词典全量对齐；`character-filter-catalog.test.js` 验证真实 `cloud-catalog` 中 353/353 数字人覆盖、70 条非数字人省略 `region`、`region.total === 423`、五个 token 筛选结果与计数逐一一致，且 `q: '亚洲'` 搜索可命中并受当前维度收窄。
2. 网关投影单测：`gateway-catalog.test.js` 验证新网关快照下 `region` 选项按 `亚洲 / 欧美 / 非洲 / 拉美 / 中东` 固定顺序聚合且 `filter?dims=1asia` 正确过滤，旧快照缺 `region` 时自动隐藏。
3. 端到端与视觉验收：`character-region-filter.e2e.test.js` 分为两项：① 通过 `runStyleDomProbe`（无头 Chromium + 真实 `ASSETS_CSS` + 主题变量夹具）覆盖亮/暗双主题及 390px 窄屏，验证 `地区` 下拉浮层不透底、展示 `全部` 与 5 项真实计数、菜单不越出容器宽度；② 在 JSDOM 中挂载 esbuild 打包的真实 `CloudAssetsView.jsx`（模拟含 `Asia` 的 2 条样本），验证点击 `角色 -> 地区 -> 亚洲` 后请求带 `dims=1asia` 且胶囊呈反白态 `地区: 亚洲`、点击 `重置筛选` 后恢复。
4. 若撤回 `character-dimensions.js`、`gateway-catalog.js` 或 `cloud-catalog.js` 中的任一处 `region` 支持，对应契约测试与 E2E 断言必须失败。

## 免调研声明

本改动属于既有 `omnimux-assets` 角色筛选栏（基准提交 `fc6196f81` 中的 `plugins/plugins/omnimux-assets/src/client/character-dimensions.js` 与 `plugins/plugins/omnimux-assets/scripts/build-cloud-assets-catalog.mjs`）上的 L2-Light 向后兼容增量扩展，沿用既有 `meta.dims` 架构、`1<slug>` 查询 token 与 `dsh-ui-kit` 下拉胶囊交互，不引入新依赖、新组件体系、新路由或破坏性协议变更，故跳过外部开源项目对标调研。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/client/character-dimensions.test.js` :: `keeps 姓名 between 体型 and 行业`
  - 原断言：断言 9 维顺序 `['type', 'gender', 'age', 'figure', 'name', 'industry', 'scene', 'pose', 'outfit']`。
  - 修改理由：按需求在 `type` 与 `gender` 之间新增第 10 维 `region`（地区），同时保留 `name` 位于 `figure` 与 `industry` 之间。
  - 新期望证据：重命名为 `keeps 地区 between 类型 and 性别 and 姓名 between 体型 and 行业` 并断言 10 维完整顺序。
- `plugins/plugins/omnimux-assets/src/client/character-dimensions.test.js` :: `titles all eight dimensions in Chinese and English`
  - 原断言：断言 8 个非 `type` 维度的中英文标题列表。
  - 修改理由：新增 `region` 维度及其 `Asia` / `Europe & America` / `Africa` / `Latin America` / `Middle East` 选项双语标题。
  - 新期望证据：重命名为 `titles all nine non-type dimensions in Chinese and English` 并断言 9 个非 `type` 维度与新增 5 项地区选项的中英文文案。
- `plugins/plugins/omnimux-assets/src/client/character-filter-catalog.test.js` :: `records the eight values on each character row`
  - 原断言：要求全部 423 行 `meta.dims` 键集合固定等于旧 9 维且非空。
  - 修改理由：`region` 仅标注 353 位人类数字人（`type === 'digital-human'`），70 位非人类角色（动物拟人 / 奇幻世界 / 流行网梗）须显式省略 `region` 以免误归属。
  - 新期望证据：断言 353 位数字人含全部 10 维键且非空，70 位非数字人含其余 9 维键且显式 `Object.hasOwn(row.meta.dims, 'region') === false`；运行 `node --test plugins/plugins/omnimux-assets/src/client/character-filter-catalog.test.js` 18/18 通过。
