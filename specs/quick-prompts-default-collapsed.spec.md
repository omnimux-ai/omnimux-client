# 常用提示词悬浮预选栏默认取消勾选（默认隐藏）

> 关联工单：#1712（续调默认显隐）

## 假设

1. 将常用提示词 `ui.collapsed` 默认值在宿主存储（`emptyMeta` 与 `readMetaFromDisk` 缺失字段回退）、客户端状态（`INITIAL_SNAPSHOT` 与 `normalizePayload`）以及交互原型（初始与重置状态）统一改为 `true`，可使新会话与未显式开启的默认状态保持「输入框上方悬浮显示置顶项」为未勾选并隐藏悬浮预选栏，避免默认占用输入区上方空间。
2. 若索引文件或接口载荷显式持久化了 `ui: { collapsed: false }`，仍严格保留用户主动开启的偏好，并在停靠插槽顶部（`order: -10`）任务栏与其他状态栏上方显示置顶提示词条。

## 证伪方式

1. 宿主默认值与持久化反证：若新建存储首次 `load()` 返回 `ui.collapsed !== true`、若磁盘 `quick-prompts.json` 缺少 `ui.collapsed` 字段时被回退为 `false`、或若显式写入 `collapsed: false` 后重载未能保持 `false`，即证伪假设 1 或假设 2。
2. 客户端与交互反证：若全新会话首次挂载后仍渲染 `[data-omx-qp-float-row="true"]`、若打开命令浮层时 `[data-omx-qp-float-toggle="true"]` 仍为勾选态（`checked === true`）、或若用户主动勾选后未持久化并在任务栏上方显示置顶条，即证伪假设 1 或假设 2。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/quick-prompts/store.test.js` :: `seeds 4 default prompts as standalone .md files under local knowledge category folders`
  - 原断言：`assert.equal(initial.ui.collapsed, false)`
  - 变更原因：按产品需求将常用提示词「输入框上方悬浮显示置顶项」默认改为未勾选（默认隐藏悬浮预选栏，`ui.collapsed: true`），新初始化存储不应再默认展开悬浮条。
  - 新期望证据：更新为 `assert.equal(initial.ui.collapsed, true)`，并新增缺失 `ui.collapsed` 回退 `true`、显式 `false` 保留与开关往返持久化断言。
- `plugins/plugins/omnimux-assets/src/client/quick-prompts.e2e.test.js` :: `Quick Prompts end-to-end client flow against real store and dispatcher`
  - 原断言：初始加载后未勾选悬浮开关即直接断言 `getChips()` 长度为 4 并点击芯片插入。
  - 变更原因：默认改为不勾选后，首次加载不再渲染 `[data-omx-qp-float-row="true"]`，原有直接点击流程需先打开浮层验证默认未勾选，再主动勾选开启悬浮栏后验证置顶条与点击插入。
  - 新期望证据：新增初始无悬浮条与复选框 `checked === false` 断言，主动勾选开启后复验 `checked === true` 与 4 项置顶芯片插入及后续完整流程，并附 `docs/evidence/quick-prompts-default-collapsed-qa.json`。
