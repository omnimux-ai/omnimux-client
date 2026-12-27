# Brief 文件模板

第 1 阶段输入解析的结果按此格式写入 `./.character-storyboard-sheet/{project_name}/brief.md`。

```markdown
# 综合设定图 Brief

## 项目信息
- 项目名：{project_name}
- 角色数：{N}
- 镜头数：{shot_count}
- 分镜格布局：{rows} 行 × {cols} 列
- 分镜画面比例：{panel_ratio}
- **视觉风格**：{style_id} {style_name}（如 S2 写实电影感）
- **目标输出**：{单张综合设定图 / 多张设定图 / 独立模块 / prompt-only}
- **目标模型/能力**：{用户指定或运行时发现}
- **生成授权状态**：{已授权 / 未授权 / 不适用}
- **风格叠加词**：{extra_style_modifiers}（若无则留空）

## 角色档案

### {角色名A}
- 参考图：{path}
- 性别/年龄：{gender}, ~{age}岁
- 发型：{hair}
- 面部特征：{face_features}
- 服装：{outfit}
- 体型：{build}
- 情绪基调：{mood}

### {角色名B}
（同上）

## 场景档案
- 环境：{environment}
- 时代背景：{era}
- 光影方案：{lighting}
- 氛围关键词：{mood_keywords}
- 色调：{color_palette}

## 站位与光线基线（多格分镜防漂移）
- 180° 关系轴线与地标：{axis_and_landmarks}
- 主摄影机所处轴侧：{camera_side}
- 主光方向与色温变体：{lighting_scheme_and_temp}（七项可见结果简述）
- 角色初始位置与朝向：
  - {角色A}：{画面三分位 / 前中后景 / 躯干朝向 / 视线目标 / 手持道具}
  - {角色B}：{画面三分位 / 前中后景 / 躯干朝向 / 视线目标 / 手持道具}

## 分镜列表

| 镜号 | 景别 | 核心动作 | 身体与视线朝向 | 手头动作/反应 | 情绪 | 在场人物 |
|------|------|---------|----------------|--------------|------|---------|
| 01   | MS   | ...     | ...            | ...          | ...  | A, B    |
| 02   | CU   | ...     | ...            | ...          | ...  | C       |
...
```
