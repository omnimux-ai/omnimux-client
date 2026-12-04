# 隐藏画布节点输出下拉

## 依据

选中单个文本或视频节点时，素材节点组件在卡片下方显示「输出」和能力下拉。下拉写入 `outputCapabilityId`。现有执行、发布和提取路径仍读取或设置该字段。节点两侧连接桩由独立组件渲染，右侧「＋」使用素材类型的下游菜单。

## 验收

- 选中单个文本或视频节点，卡片下方不渲染「输出」下拉。检查深浅主题及窄视口。
- 打开视频节点右侧「＋」菜单，选择下游类型后创建节点和连线。
- 旧项目中的 `outputCapabilityId` 仍可读取、保存和执行；已有视频提取和发布快照用例覆盖。

使用隔离浏览器中的生产画布与模拟工作区验证界面。插件测试覆盖保留的下游连接规则、视频提取分派及发布快照。

## 假设

底部下拉的写入事件与连接桩独立。旧项目里的能力字段由节点图保存，执行器直接读取，无需挂载下拉。

## 证伪方式

把素材节点底部的能力下拉渲染恢复，界面回归应检测到原控件。用生产画布操作右侧连接桩，核对保存后的新增节点、连线和旧能力字段。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/ux-overhaul-workflow.test.mjs` :: `MaterialNode replaces native select, modelVisuals drops Yearly promo, dicts drop stub copy, and middots are eliminated`
  - 原断言要求素材节点渲染共享下拉。现要求该输出下拉无论原生或自定义形式均不渲染，保留同用例的其他断言。
